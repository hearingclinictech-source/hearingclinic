/**
 * Playwright reporter for QA Studio (https://github.com/QAStudio-Dev). Dependency-free: talks to the REST API with fetch.
 * Used via playwright.qastudio.config.js; the Testomat.io setup in playwright.config.js is left untouched.
 *
 * Behaviour
 *  - one TestRun per Playwright invocation (name/milestone/environment from the options below)
 *  - one result per test = its FINAL attempt (a pass on the first try counts; a failed attempt followed by a pass is
 *    reported as passed with the failed attempts in metadata)
 *  - every test is linked to an existing QA Studio test case; only unknown tests create a case:
 *      1. `@T<id>` in the title  ->  case whose description has `Testomat ID: <id>` and whose `Source:` file matches
 *      2. suite chain (folders + describe titles) + title
 *      3. otherwise the case is created in that suite chain
 *  - `@T…`/`@S…` ids are stripped from titles; fullTitle is never sent (the server would split it into stray suites)
 *  - failures carry message, stack, code snippet, error location, steps, console output and screenshot/video uploads
 *  - the reporter never fails the test run: API problems are logged as warnings
 *
 * Options (config) or environment:
 *   apiUrl      QA_STUDIO_API_URL      e.g. https://<qa-studio host>/api
 *   apiKey      QA_STUDIO_API_KEY
 *   projectId   QA_STUDIO_PROJECT_ID   QA Studio project id (not the key)
 *   runName     QA_STUDIO_RUN_NAME     default "<date> Playwright <project>"
 *   runDescription  QA_STUDIO_RUN_DESCRIPTION
 *   milestone   QA_STUDIO_MILESTONE    milestone name (find-or-create, ACTIVE) = Testomat's run group
 *   environment QA_STUDIO_ENVIRONMENT
 *   dryRun      QA_STUDIO_DRY_RUN=1    read from the API, write nothing, dump the payloads to test-results/qastudio-dry-run.json
 *   consoleOutput  'failed' (default) | 'all' | 'none'
 *   verbose     QA_STUDIO_VERBOSE=1
 *   batchSize   QA_STUDIO_BATCH_SIZE   results per upload, default 1 (live progress in the run); raise it to reduce requests
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Type and priority of a new test case, by test file: tests/classification.json (@smoke tests become SMOKE)
const CLASSIFICATION = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'classification.json'), 'utf8'));
const classify = (file, smoke) => {
  const key = path.basename(String(file ?? '')).replace(/\.(spec\.)?(ts|js|mjs|py)$/, '');
  const c = { ...CLASSIFICATION.default, ...(CLASSIFICATION.files[key] ?? {}) };
  return smoke ? { ...c, type: 'SMOKE' } : c;
};

const ANSI = /\u001b\[[0-9;]*m/g;
const strip = (s) => (s == null ? s : String(s).replace(ANSI, ''));
const clean = (s) => String(s ?? '').replace(/\s*@[ST][0-9a-f]{8}/g, '').trim();
const norm = (s) => clean(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const idOf = (r) => r?.id ?? Object.values(r ?? {}).find((v) => v && typeof v === 'object' && v.id)?.id;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Api {
  constructor(o) {
    this.o = o;
    this.writes = [];
    this.fake = 0;
  }
  async call(method, p, body) {
    if (this.o.dryRun && method !== 'GET') {
      this.writes.push({ method, path: p, body });
      return { id: `dry-${++this.fake}`, processedCount: body?.results?.length ?? 0, results: (body?.results ?? []).map((r) => ({ title: r.title, testResultId: `dry-${++this.fake}` })) };
    }
    let last;
    for (let i = 0; i < 3; i++) {
      if (i) await sleep(1000 * 2 ** i);
      try {
        const r = await fetch(this.o.apiUrl + p, {
          method,
          headers: { Authorization: `Bearer ${this.o.apiKey}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(60000),
        });
        const text = await r.text();
        if (r.ok) return text ? JSON.parse(text) : null;
        last = new Error(`${method} ${p} -> ${r.status}: ${text.slice(0, 300)}`);
        if (r.status < 500) throw last;
      } catch (e) {
        last = e;
        if (/-> 4\d\d/.test(String(e.message))) throw e;
      }
    }
    throw last;
  }
  async paged(p, limit = 100) {
    const out = [];
    for (let page = 1; ; page++) {
      const r = await this.call('GET', `${p}?limit=${limit}&page=${page}`);
      out.push(...r.data);
      if (!r.pagination?.hasMore) return out;
    }
  }
  async upload(testResultId, att) {
    if (this.o.dryRun) return this.writes.push({ method: 'POST', path: '/attachments', body: { testResultId, name: att.name, type: att.type, bytes: att.data.length } });
    const fd = new FormData();
    fd.append('file', new Blob([att.data], { type: att.contentType || 'application/octet-stream' }), att.name);
    fd.append('testResultId', testResultId);
    if (att.type) fd.append('type', att.type);
    const r = await fetch(`${this.o.apiUrl}/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${this.o.apiKey}` }, body: fd, signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error(`attachment ${att.name} -> ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
}

/** Test-case resolver: pure lookup over the cases/suites of the project, creates what is missing. */
export class Resolver {
  constructor(api, pid) {
    this.api = api;
    this.pid = pid;
    this.stats = { matchedById: 0, matchedByTitle: 0, created: 0 };
  }
  async load() {
    const [cases, suites] = await Promise.all([this.api.paged(`/projects/${this.pid}/cases`), this.api.call('GET', `/projects/${this.pid}/suites`)]);
    this.suites = new Map(suites.map((s) => [s.id, s]));
    this.byTid = new Map();
    this.byKey = new Map();
    const chain = (id, seen = new Set()) => {
      const s = this.suites.get(id);
      return s && !seen.has(id) ? [...chain(s.parentId, seen.add(id)), s.name] : [];
    };
    const better = (a, b) => ((b._count?.results ?? 0) - (a._count?.results ?? 0)) || String(b.createdAt).localeCompare(String(a.createdAt));
    for (const c of cases) {
      const tid = /Testomat ID:\s*([0-9a-f]{8})/.exec(c.description ?? '')?.[1];
      const file = /\/blob\/[^/]+\/tests\/([^#\s|]+)/.exec(c.description ?? '')?.[1];
      const rec = { ...c, file };
      if (tid) this.byTid.set(tid, [...(this.byTid.get(tid) ?? []), rec].sort(better));
      const key = this.key(chain(c.suiteId), c.title);
      this.byKey.set(key, [...(this.byKey.get(key) ?? []), rec].sort(better));
    }
  }
  key(chain, title) {
    return `${chain.map(norm).join('/')}|${norm(title)}`;
  }
  async suite(chain) {
    let parentId = null;
    for (const name of chain) {
      let s = [...this.suites.values()].find((x) => (x.parentId ?? null) === parentId && x.name === name);
      if (!s) {
        s = { id: idOf(await this.api.call('POST', `/projects/${this.pid}/suites`, { name: name.slice(0, 255), ...(parentId ? { parentId } : {}) })), name, parentId };
        this.suites.set(s.id, s);
      }
      parentId = s.id;
    }
    return parentId;
  }
  /** t = {tid, file, chain, title}; returns the QA Studio case id */
  async resolve(t) {
    if (t.tid) {
      const hit = (this.byTid.get(t.tid) ?? []).find((c) => !c.file || c.file === t.file); // same @T id copied into another file => not this case
      if (hit) return this.stats.matchedById++, hit.id;
    }
    const hit = this.byKey.get(this.key(t.chain, t.title))?.[0];
    if (hit) return this.stats.matchedByTitle++, hit.id;
    if (t.tid && this.byTid.has(t.tid)) {
      console.warn(`[QA Studio] "${t.title}" carries @T${t.tid}, which belongs to a case recorded for another file: creating a new case. If the test was moved, relink it with sync_qastudio.py (test-migration) instead.`);
    }
    const id = idOf(await this.api.call('POST', `/projects/${this.pid}/cases`, {
      title: t.title.slice(0, 500),
      description: `Created by the QA Studio reporter. Source: ${t.file}`,
      suiteId: await this.suite(t.chain),
      ...(({ type, priority }) => ({ type, priority }))(classify(t.file, t.smoke)), automationStatus: 'AUTOMATED',
    }));
    this.byKey.set(this.key(t.chain, t.title), [{ id }]);
    this.stats.created++;
    return id;
  }
}

const attType = (name = '', ct = '') => (ct.startsWith('image/') || /screenshot/i.test(name) ? 'screenshot' : ct.startsWith('video/') || /video/i.test(name) ? 'video' : /trace/i.test(name) ? 'trace' : 'other');
const CATEGORIES = new Set(['hook', 'test.step', 'pw:api', 'expect', 'fixture', 'other']); // the API rejects any other value
const stepOf = (s) => (s.category === 'fixture' ? null : {
  title: s.title, category: CATEGORIES.has(s.category) ? s.category : 'other', startTime: s.startTime.toISOString(), duration: s.duration,
  status: s.error ? 'failed' : s.duration === -1 ? 'skipped' : 'passed',
  ...(s.error ? { error: strip(s.error.message), stackTrace: strip(s.error.stack) } : {}),
  ...(s.location ? { location: { file: rel(s.location.file), line: s.location.line, column: s.location.column } } : {}),
  ...(s.steps?.length ? { steps: s.steps.map(stepOf).filter(Boolean) } : {}),
});
const joinOut = (o) => strip((o ?? []).map((x) => (typeof x === 'string' ? x : x.toString('utf-8'))).join('').trim()) || undefined;
const rel = (f) => (f ? path.relative(process.cwd(), f) : f); // no absolute local paths in QA Studio
const realTags = (test) => (test.tags ?? []).filter((t) => !/^@[ST][0-9a-f]{8}$/.test(t)); // Playwright turns '@T…' ids in titles into tags

export default class QaStudioReporter {
  constructor(options = {}) {
    const e = process.env;
    const o = { ...options };
    this.o = {
      apiUrl: String(o.apiUrl ?? e.QA_STUDIO_API_URL ?? '').replace(/\/$/, ''),
      apiKey: o.apiKey ?? e.QA_STUDIO_API_KEY,
      projectId: o.projectId ?? e.QA_STUDIO_PROJECT_ID,
      runName: o.runName ?? e.QA_STUDIO_RUN_NAME,
      runDescription: o.runDescription ?? e.QA_STUDIO_RUN_DESCRIPTION,
      milestone: o.milestone ?? e.QA_STUDIO_MILESTONE,
      environment: o.environment ?? e.QA_STUDIO_ENVIRONMENT,
      dryRun: o.dryRun ?? e.QA_STUDIO_DRY_RUN === '1',
      consoleOutput: o.consoleOutput ?? 'failed',
      verbose: o.verbose ?? e.QA_STUDIO_VERBOSE === '1',
      batchSize: o.batchSize ?? (Number(e.QA_STUDIO_BATCH_SIZE) || 1), // 1 = every result is uploaded as soon as its test has finished (live progress)
    };
    const missing = ['apiUrl', 'apiKey', 'projectId'].filter((k) => !this.o[k]);
    this.enabled = missing.length === 0;
    if (!this.enabled) console.warn(`[QA Studio] disabled: missing ${missing.join(', ')} (QA_STUDIO_API_URL / QA_STUDIO_API_KEY / QA_STUDIO_PROJECT_ID). Tests run without upload.`);
    this.api = new Api(this.o);
    this.resolver = new Resolver(this.api, this.o.projectId);
    this.buffer = [];
    this.chain = Promise.resolve();
    this.failedAttempts = new Map();
    this.attempts = new Map();
    this.started = new Map();
    this.counts = { total: 0, passed: 0, failed: 0, skipped: 0 };
    this.uploadErrors = [];
    this.dump = { payloads: [] };
  }
  printsToStdio() {
    return false;
  }
  log(...a) {
    if (this.o.verbose) console.log('[QA Studio]', ...a);
  }
  warn(msg, e) {
    console.warn(`[QA Studio] ${msg}${e ? `: ${e.message ?? e}` : ''}`);
  }

  async onBegin(config, suite) {
    if (!this.enabled) return;
    this.startTime = new Date();
    try {
      await this.resolver.load();
      const projects = [...new Set(suite.allTests().map((t) => t.parent.project()?.name).filter(Boolean))];
      const date = new Date().toISOString().slice(0, 10);
      let milestoneId;
      if (this.o.milestone) {
        const ms = await this.api.call('GET', `/projects/${this.o.projectId}/milestones`);
        milestoneId = (ms.find((m) => m.name === this.o.milestone) ?? {}).id
          ?? idOf(await this.api.call('POST', `/projects/${this.o.projectId}/milestones`, { name: this.o.milestone, status: 'ACTIVE' }));
      }
      const run = await this.api.call('POST', '/runs', {
        projectId: this.o.projectId,
        name: (this.o.runName ?? `${date} Playwright ${projects.join(', ')}`).trim().slice(0, 255),
        ...(this.o.runDescription ? { description: this.o.runDescription } : {}),
        ...(this.o.environment ? { environment: this.o.environment } : {}),
        ...(milestoneId ? { milestoneId } : {}),
      });
      this.runId = idOf(run);
      this.log('run', this.runId);
    } catch (e) {
      this.enabled = false;
      this.warn('could not start a test run; results will NOT be uploaded', e);
    }
  }

  onTestBegin(test, result) {
    this.started.set(`${test.id}`, result.startTime ?? new Date());
  }

  onTestEnd(test, result) {
    if (!this.enabled) return;
    const err = result.error;
    const final = result.status === 'passed' || result.status === 'skipped' || result.status === 'interrupted' || result.retry >= test.retries;
    if (!final) {
      this.failedAttempts.set(test.id, [...(this.failedAttempts.get(test.id) ?? []), { attempt: result.retry, message: strip(err?.message), stack: strip(err?.stack), snippet: strip(err?.snippet), location: err?.location }]);
      return;
    }
    const status = { passed: 'passed', failed: 'failed', timedOut: 'timedout', skipped: 'skipped', interrupted: 'skipped' }[result.status] ?? 'failed';
    const failed = status === 'failed' || status === 'timedout';
    const flaky = this.failedAttempts.get(test.id);
    const tp = test.titlePath().filter(Boolean);
    const project = test.parent.project()?.name;
    if (tp[0] === project) tp.shift();
    const file = tp.shift();
    const title = clean(tp.pop());
    const chain = [...path.dirname(file).split('/').filter((x) => x && x !== '.'), ...tp.map(clean)];
    const t0 = result.startTime ?? this.started.get(`${test.id}`) ?? new Date();
    const wantConsole = this.o.consoleOutput === 'all' || (this.o.consoleOutput === 'failed' && (failed || flaky));
    const payload = {
      title, status, duration: result.duration,
      startTime: t0.toISOString(), endTime: new Date(t0.getTime() + result.duration).toISOString(),
      projectName: project,
      // the API keeps only `tags` and `location` of metadata; everything else is dropped silently
      metadata: { location: { file: rel(test.location.file), line: test.location.line, column: test.location.column }, ...(realTags(test).length ? { tags: realTags(test) } : {}) },
    };
    if (flaky && !err) {
      // passed after a retry: keep the failure of the first failed attempt visible (as Testomat did), on a PASSED result
      const f = flaky[0];
      payload.errorMessage = payload.error = `Passed on attempt ${result.retry + 1} after ${flaky.length} failed attempt(s). First failure: ${f.message ?? ''}`.slice(0, 4000);
      payload.stackTrace = f.stack;
      if (f.snippet) payload.errorSnippet = f.snippet;
      if (f.location) payload.errorLocation = { file: rel(f.location.file), line: f.location.line, column: f.location.column };
    }
    if (err) {
      payload.errorMessage = payload.error = strip(err.message);
      payload.stackTrace = strip(err.stack);
      if (err.snippet) payload.errorSnippet = strip(err.snippet);
      if (err.location) payload.errorLocation = { file: rel(err.location.file), line: err.location.line, column: err.location.column };
    }
    if (failed && result.steps?.length) payload.steps = result.steps.map(stepOf).filter(Boolean);
    if (wantConsole) {
      const stdout = joinOut(result.stdout), stderr = joinOut(result.stderr);
      if (stdout || stderr) payload.consoleOutput = { stdout, stderr };
    }
    const attachments = failed
      ? result.attachments.filter((a) => a.body || a.path).map((a) => {
          try {
            return { name: a.name, contentType: a.contentType, type: attType(a.name, a.contentType), data: a.body ?? fs.readFileSync(a.path) };
          } catch { return null; }
        }).filter((a) => a && ['screenshot', 'video'].includes(a.type))
      : [];
    this.counts.total++;
    this.counts[status === 'passed' ? 'passed' : failed ? 'failed' : 'skipped']++;
    this.failedAttempts.delete(test.id);
    this.buffer.push({ payload, attachments, ref: { tid: /@T([0-9a-f]{8})/.exec(test.title)?.[1], file, chain, title, smoke: (test.tags ?? []).includes('@smoke') } });
    if (this.buffer.length >= this.o.batchSize) this.flush();
  }

  flush() {
    const batch = this.buffer.splice(0);
    if (batch.length) this.chain = this.chain.then(() => this.send(batch)).catch((e) => this.warn('upload failed', e));
  }

  async send(batch) {
    for (const b of batch) {
      b.payload.testCaseId = await this.resolver.resolve(b.ref);
      // one result per (run, case, retry): repeated cases (parametrized tests) get a running retry index
      const n = this.attempts.get(b.payload.testCaseId) ?? 0;
      this.attempts.set(b.payload.testCaseId, n + 1);
      b.payload.retry = n;
    }
    const res = await this.api.call('POST', '/results', { testRunId: this.runId, results: batch.map((b) => b.payload) });
    if (this.o.dryRun) this.dump.payloads.push(...batch.map((b) => ({ ref: b.ref, payload: b.payload })));
    for (const e of res?.errors ?? []) this.warn(`result rejected: ${e.testTitle}`, new Error(e.error));
    const used = new Set();
    for (const b of batch) {
      if (!b.attachments.length) continue;
      const i = (res.results ?? []).findIndex((r, k) => !used.has(k) && r.title === b.payload.title);
      if (i < 0) continue;
      used.add(i);
      for (const att of b.attachments) await this.api.upload(res.results[i].testResultId, att).catch((e) => this.uploadErrors.push(e.message));
    }
  }

  async onEnd() {
    if (!this.enabled) return;
    this.flush();
    await this.chain;
    try {
      await this.api.call('POST', `/runs/${this.runId}/complete`, { testRunId: this.runId, summary: { ...this.counts, duration: Date.now() - this.startTime.getTime() } });
    } catch (e) {
      this.warn('could not complete the run', e);
    }
    const r = this.resolver.stats;
    const url = `${this.o.apiUrl.replace(/\/api$/, '')}/projects/${this.o.projectId}/runs/${this.runId}`;
    console.log(`\n[QA Studio] ${this.o.dryRun ? '(dry run) ' : ''}${this.counts.total} results: ${this.counts.passed} passed, ${this.counts.failed} failed, ${this.counts.skipped} skipped`
      + ` | cases: ${r.matchedById} by @T id, ${r.matchedByTitle} by title, ${r.created} created${this.uploadErrors.length ? ` | ${this.uploadErrors.length} attachment uploads failed` : ''}`);
    if (!this.o.dryRun) console.log(`[QA Studio] run: ${url}\n`);
    for (const m of this.uploadErrors.slice(0, 3)) this.warn(m);
    if (this.o.dryRun) {
      fs.mkdirSync('test-results', { recursive: true });
      fs.writeFileSync('test-results/qastudio-dry-run.json', JSON.stringify({ stats: r, counts: this.counts, writes: this.api.writes, ...this.dump }, null, 1));
      console.log('[QA Studio] dry-run dump: test-results/qastudio-dry-run.json');
    }
  }
}
