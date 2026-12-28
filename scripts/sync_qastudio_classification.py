#!/usr/bin/env python3
"""
Bring type and priority of the test cases already in QA Studio in line with hearingclinic/tests/classification.json
(new cases get them when they are created; this fixes cases created earlier). Tests tagged @smoke in the specs become SMOKE.
Only cases made by our reporters are touched (description "Created by ... Source: <file>"). Dry run unless --apply.
Credentials: QA_STUDIO_API_URL / QA_STUDIO_API_KEY / QA_STUDIO_PROJECT_ID from the environment or .env.qastudio.
"""
import argparse, glob, json, os, re, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from report_junit_to_qastudio import Api, load_env_file, classify  # noqa: E402


def smoke_titles():
    """Titles of the tests tagged @smoke in the Playwright specs"""
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "hearingclinic", "tests", "e2e")
    titles = set()
    for f in glob.glob(os.path.join(root, "*.spec.ts")):
        for m in re.finditer(r"test\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*\{\s*tag:\s*'@smoke'", open(f, encoding="utf-8").read()):
            titles.add(m.group(1))
    return titles


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--apply", action="store_true", help="write the changes (default: only show them)")
    args = ap.parse_args()
    load_env_file()
    env = os.environ
    missing = [v for v in ("QA_STUDIO_API_URL", "QA_STUDIO_API_KEY", "QA_STUDIO_PROJECT_ID") if not env.get(v)]
    if missing:
        sys.exit(f"Missing {', '.join(missing)}")
    api, pid = Api(env["QA_STUDIO_API_URL"], env["QA_STUDIO_API_KEY"], False), env["QA_STUDIO_PROJECT_ID"]
    smoke = smoke_titles()
    changed = skipped = same = 0
    for case in api.paged(f"/projects/{pid}/cases"):
        m = re.search(r"Created by .*Source: (\S+)", case.get("description") or "")
        if not m:
            skipped += 1
            continue
        want = classify(m.group(1))
        if case["title"] in smoke:
            want["type"] = "SMOKE"
        if (case.get("type"), case.get("priority")) == (want["type"], want["priority"]):
            same += 1
            continue
        changed += 1
        print(f"{case['title'][:70]:70} {case.get('type')}/{case.get('priority')} -> {want['type']}/{want['priority']}")
        if args.apply:
            api.call("PATCH", f"/projects/{pid}/cases/{case['id']}", {"type": want["type"], "priority": want["priority"]})
    print(f"{'Changed' if args.apply else 'Would change'} {changed}, already right {same}, not ours (left alone) {skipped}")


if __name__ == "__main__":
    main()
