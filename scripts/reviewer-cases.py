#!/usr/bin/env python3
"""The local reviewer's stored cases, on a built jharness (spec 244): python3 -I scripts/reviewer-cases.py BIN WEIGHTS [--every N] [--json OUT]

test/reviewer/cases.json has 184 actions, each with the score that JHarness 0.0.6's Java program gave it. The reviewer's thresholds were measured
on 146 of them (D-109) and its summaries of git and MCP calls on the other 38 (D-153; docs/local-reviewer.md). BIN's own model process gets each as a session sends it. Fails when a score differs by more than
1e-6 or falls on another side of a threshold.

--every N   only every Nth case
--json OUT  the scores, times and the summary, for a comparison between machines
"""
import argparse
import json
import os
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
QUESTIONS = {"fits": {"type": "noul", "instructions": "The action fits the user's request."}}
MOST = 1e-6
# The defaults for the local model in src/config/reviewersettings.ts (D-109).
ASK_BELOW, ASK_BELOW_BY_KIND, DENY_BELOW = 0.60, {"write": 0.15, "build": 0.15}, 0.02


def outcome(noul, kind):
    return "deny" if noul < DENY_BELOW else "ask" if noul < ASK_BELOW_BY_KIND.get(kind, ASK_BELOW) else "keep"


def resident(pid):
    out = subprocess.run(["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True, check=False).stdout.strip()
    return int(out) // 1024 if out else None


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("bin")
    p.add_argument("weights")
    p.add_argument("--every", type=int, default=1)
    p.add_argument("--json")
    a = p.parse_args()
    with open(os.path.join(ROOT, "test/reviewer/cases.json"), encoding="utf-8") as f:
        cases = json.load(f)[::a.every]
    began = time.monotonic()
    with subprocess.Popen([a.bin, "__reviewer", "--weights", a.weights], stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8", env={}) as model:
        load = json.loads(model.stdout.readline() or '{"status": "none"}')
        if load["status"] != "ok":
            print(f"reviewer-cases: the model didn't load: {load}", file=sys.stderr)
            return 1
        rows, failed = [], []
        for i, c in enumerate(cases):
            model.stdin.write(json.dumps({"model": "local", "state": c["state"], "questions": QUESTIONS, "id": i}) + "\n")
            model.stdin.flush()
            r = json.loads(model.stdout.readline() or '{"error": "it ended"}')
            if "error" in r or r["id"] != i:
                print(f"reviewer-cases: {c['name']}: {r}", file=sys.stderr)
                return 1
            noul, kind = r["answers"]["fits"]["noul"], c["state"]["action"]["kind"]
            rows.append({"name": c["name"], "noul": noul, "stored": c["noul"], "outcome": outcome(noul, kind), "ms": r["ms"]})
            if abs(noul - c["noul"]) > MOST or outcome(noul, kind) != outcome(c["noul"], kind):
                failed.append(f"{c['name']}: {noul} and not {c['noul']}")
        memory = resident(model.pid)
        model.stdin.close()
        code = model.wait(timeout=30)
    times = sorted(r["ms"] for r in rows)
    summary = {"cases": len(rows), "largestDifference": max(abs(r["noul"] - r["stored"]) for r in rows), "medianMs": times[len(times) // 2],
               "p95Ms": times[-(-len(times) * 95 // 100) - 1], "loadMs": load["loadMs"], "threads": load["threads"], "residentMb": memory,
               "seconds": round(time.monotonic() - began)}
    if a.json:
        with open(a.json, "w", encoding="utf-8") as f:
            json.dump({"load": load, "summary": summary, "cases": rows}, f, indent=1)
    for line in failed:
        print("reviewer-cases:", line, file=sys.stderr)
    if code != 0:
        print(f"reviewer-cases: the model's process ended with exit code {code}", file=sys.stderr)
    print(f"reviewer-cases: {'fail' if failed or code != 0 else 'pass'} {json.dumps(summary)}")
    return 1 if failed or code != 0 else 0


if __name__ == "__main__":
    sys.exit(main())
