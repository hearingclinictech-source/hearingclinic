#!/usr/bin/env python3
"""
Send a JUnit XML file (from `bench run-tests --junit-xml-output`) to QA Studio as one test run.

Counterpart of hearingclinic/tests/reporters/qastudio-reporter.mjs, which does the same for the browser tests:
same API calls, same matching of tests to QA Studio test cases (suite chain + title; unknown tests create a case).
Dependency-free (standard library only).

Credentials come from the environment or .env.qastudio (never from the command line):
    QA_STUDIO_API_URL, QA_STUDIO_API_KEY, QA_STUDIO_PROJECT_ID
Run settings: QA_STUDIO_RUN_NAME, QA_STUDIO_RUN_DESCRIPTION, QA_STUDIO_ENVIRONMENT, QA_STUDIO_MILESTONE
--dry-run reads from QA Studio, writes nothing and dumps what it would send to test-results/qastudio-dry-run-backend.json
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone


def load_env_file(path=".env.qastudio"):
    # parsed, not sourced; commented lines are ignored
    if not os.path.exists(path):
        return
    for line in open(path, encoding="utf-8"):
        m = re.match(r"^(QA_STUDIO_[A-Z_]+)=(.*)$", line.strip())
        if m and not os.environ.get(m.group(1)):
            os.environ[m.group(1)] = m.group(2).strip().strip("\"'")


def classify(source):
    """Type and priority of a new test case, from hearingclinic/tests/classification.json (by test file)"""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "hearingclinic", "tests", "classification.json")
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    key = re.sub(r"\.(spec\.)?(ts|js|mjs|py)$", "", os.path.basename(source))
    return {**data["default"], **data["files"].get(key, {})}


def norm(s):
    return re.sub(r"[^a-z0-9]", "", str(s or "").lower())


class Api:
    def __init__(self, url, key, dry_run):
        self.url, self.key, self.dry_run = url.rstrip("/"), key, dry_run
        self.writes, self.fake = [], 0

    def call(self, method, path, body=None):
        if self.dry_run and method != "GET":
            self.writes.append({"method": method, "path": path, "body": body})
            self.fake += 1
            return {"id": f"dry-{self.fake}", "results": []}
        last = None
        for attempt in range(3):
            if attempt:
                time.sleep(2 ** attempt)
            req = urllib.request.Request(
                self.url + path, method=method,
                data=json.dumps(body).encode() if body is not None else None,
                headers={"Authorization": f"Bearer {self.key}", **({"Content-Type": "application/json"} if body is not None else {})},
            )
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    text = r.read().decode()
                    return json.loads(text) if text else None
            except urllib.error.HTTPError as e:
                last = RuntimeError(f"{method} {path} -> {e.code}: {e.read().decode()[:300]}")
                if e.code < 500:
                    raise last
            except Exception as e:  # network trouble: retry
                last = e
        raise last

    def paged(self, path, limit=100):
        out, page = [], 1
        while True:
            r = self.call("GET", f"{path}?limit={limit}&page={page}")
            out.extend(r["data"])
            if not (r.get("pagination") or {}).get("hasMore"):
                return out
            page += 1


def id_of(r):
    if isinstance(r, dict):
        if r.get("id"):
            return r["id"]
        for v in r.values():
            if isinstance(v, dict) and v.get("id"):
                return v["id"]


class Resolver:
    def __init__(self, api, pid):
        self.api, self.pid = api, pid
        self.created = self.matched = 0

    def load(self):
        cases = self.api.paged(f"/projects/{self.pid}/cases")
        self.suites = {s["id"]: s for s in self.api.call("GET", f"/projects/{self.pid}/suites")}
        self.by_key = {}
        for c in cases:
            self.by_key.setdefault(self.key(self.chain_of(c.get("suiteId")), c["title"]), []).append(c)

    def chain_of(self, suite_id, seen=None):
        seen = seen or set()
        s = self.suites.get(suite_id)
        if not s or suite_id in seen:
            return []
        return self.chain_of(s.get("parentId"), seen | {suite_id}) + [s["name"]]

    @staticmethod
    def key(chain, title):
        return "/".join(norm(c) for c in chain) + "|" + norm(title)

    def suite(self, chain):
        parent = None
        for name in chain:
            found = next((s for s in self.suites.values() if (s.get("parentId") or None) == parent and s["name"] == name), None)
            if not found:
                body = {"name": name[:255], **({"parentId": parent} if parent else {})}
                found = {"id": id_of(self.api.call("POST", f"/projects/{self.pid}/suites", body)), "name": name, "parentId": parent}
                self.suites[found["id"]] = found
            parent = found["id"]
        return parent

    def resolve(self, chain, title, source):
        hit = self.by_key.get(self.key(chain, title))
        if hit:
            self.matched += 1
            return hit[0]["id"]
        case_id = id_of(self.api.call("POST", f"/projects/{self.pid}/cases", {
            "title": title[:500],
            "description": f"Created by report_junit_to_qastudio.py. Source: {source}",
            "suiteId": self.suite(chain), **classify(source), "automationStatus": "AUTOMATED",
        }))
        self.by_key[self.key(chain, title)] = [{"id": case_id}]
        self.created += 1
        return case_id


def read_junit(path):
    """[(chain, title, source, status, seconds, message, details)]"""
    tests = []
    for case in ET.parse(path).getroot().iter("testcase"):
        classname, name = case.get("classname", ""), case.get("name", "")
        parts = classname.split(".")
        cls = parts[-1] if parts and parts[-1][:1].isupper() else None
        module_parts = parts[:-1] if cls else parts
        module = ".".join(module_parts)
        short = re.sub(r"^hearingclinic\.hearingclinic\.|^hearingclinic\.", "", module)
        chain = ["Backend", short] + ([cls] if cls else [])
        status, message, details = "passed", None, None
        for tag, mapped in (("failure", "failed"), ("error", "failed"), ("skipped", "skipped")):
            el = case.find(tag)
            if el is not None:
                status, message, details = mapped, (el.get("message") or tag)[:4000], (el.text or "")[:8000]
                break
        tests.append((chain, name, "/".join(module_parts) + ".py", status, float(case.get("time") or 0), message, details))
    return tests


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("junit_xml")
    ap.add_argument("--dry-run", action="store_true", help="read from QA Studio, write nothing, dump the payloads")
    args = ap.parse_args()

    load_env_file()
    env = os.environ
    missing = [v for v in ("QA_STUDIO_API_URL", "QA_STUDIO_API_KEY", "QA_STUDIO_PROJECT_ID") if not env.get(v)]
    if missing:
        sys.exit(f"Missing {', '.join(missing)} (environment or .env.qastudio)")
    dry = args.dry_run or env.get("QA_STUDIO_DRY_RUN") == "1"
    pid = env["QA_STUDIO_PROJECT_ID"]
    api = Api(env["QA_STUDIO_API_URL"], env["QA_STUDIO_API_KEY"], dry)

    tests = read_junit(args.junit_xml)
    if not tests:
        sys.exit("No test cases found in the JUnit file")

    resolver = Resolver(api, pid)
    resolver.load()

    milestone_id = None
    if env.get("QA_STUDIO_MILESTONE"):
        name = env["QA_STUDIO_MILESTONE"]
        found = next((m for m in api.call("GET", f"/projects/{pid}/milestones") if m["name"] == name), None)
        milestone_id = found["id"] if found else id_of(api.call("POST", f"/projects/{pid}/milestones", {"name": name, "status": "ACTIVE"}))

    started = datetime.now(timezone.utc)
    run = api.call("POST", "/runs", {
        "projectId": pid,
        "name": (env.get("QA_STUDIO_RUN_NAME") or f"{started:%Y-%m-%d} Backend Tests").strip()[:255],
        **({"description": env["QA_STUDIO_RUN_DESCRIPTION"]} if env.get("QA_STUDIO_RUN_DESCRIPTION") else {}),
        **({"environment": env["QA_STUDIO_ENVIRONMENT"]} if env.get("QA_STUDIO_ENVIRONMENT") else {}),
        **({"milestoneId": milestone_id} if milestone_id else {}),
    })
    run_id = id_of(run)

    counts = {"total": 0, "passed": 0, "failed": 0, "skipped": 0}
    batch, clock = [], started
    for chain, title, source, status, seconds, message, details in tests:
        end = clock + timedelta(seconds=seconds)
        payload = {
            "title": title, "status": status, "duration": int(seconds * 1000),
            "startTime": clock.isoformat(), "endTime": end.isoformat(),
            "testCaseId": resolver.resolve(chain, title, source), "retry": 0,
        }
        if message:
            payload["errorMessage"] = payload["error"] = message
            payload["stackTrace"] = details
        clock = end
        counts["total"] += 1
        counts[status] += 1
        batch.append(payload)
    for i in range(0, len(batch), 50):
        res = api.call("POST", "/results", {"testRunId": run_id, "results": batch[i:i + 50]})
        for e in (res or {}).get("errors", []):
            print(f"[QA Studio] result rejected: {e.get('testTitle')}: {e.get('error')}", file=sys.stderr)
    api.call("POST", f"/runs/{run_id}/complete", {"testRunId": run_id, "summary": {**counts, "duration": int((clock - started).total_seconds() * 1000)}})

    print(f"[QA Studio] {'DRY RUN, nothing written' if dry else 'run ' + str(run_id)}: {counts['passed']} passed, {counts['failed']} failed, "
          f"{counts['skipped']} skipped | cases: {resolver.matched} matched, {resolver.created} {'would be ' if dry else ''}created")
    if dry:
        os.makedirs("test-results", exist_ok=True)
        with open("test-results/qastudio-dry-run-backend.json", "w") as f:
            json.dump({"counts": counts, "writes": api.writes}, f, indent=1)
        print("[QA Studio] dump: test-results/qastudio-dry-run-backend.json")
    else:
        base = api.url.removesuffix("/api")
        print(f"[QA Studio] {base}/projects/{pid}/runs/{run_id}")
    return 0 if counts["failed"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
