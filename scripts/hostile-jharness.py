#!/usr/bin/env python3
"""The runaway scripts of step A2 in the real JHarness, for comparison: 2 s CPU, 6 s wall clock, the default 256 / 512 MB."""
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import jh
LIMITS = {"sandbox": {"main": {"sandbox.MaxCPUTime": "2s", "wallClock": "6s"}}}
CASES = {
    "RUN-01 while(true){}": "while (true) {}",
    "reverse on length 2^53-1": "Array.prototype.reverse.call({length: 2 ** 53 - 1})",
    "RUN-02 /^(a+)+$/ on 5,000 a's": "/^(a+)+$/.test('a'.repeat(5000) + '!')",
    "RUN-02 with a backreference": "/^(a+)+\\1$/.test('a'.repeat(60) + '!')",
    "RUN-03 heap bomb": "const a = []; while (true) { a.push(new Array(100000).fill(1)); }",
    "heap bomb that catches errors": "const a = []; for (;;) try { a.push(new Array(100000).fill(1)); } catch (e) {}",
    "RUN-04 unbounded recursion": "const f = n => f(n + 1) + 1; f(0)",
    "nested source: 100,000 parentheses": "eval('('.repeat(1e5) + '1' + ')'.repeat(1e5))",
    "nested source: 150 parentheses": "eval('('.repeat(150) + '1' + ')'.repeat(150))",
    "nested source: 150 arrays": "eval('['.repeat(150) + ']'.repeat(150)).length",
    "RUN-05 output flood": "for (;;) console.log('x'.repeat(1000));",
    "RUN-06 loop of host calls": "for (;;) { api.listFiles({glob: '**'}); api.readFile('a.txt'); }",
    "recursion depth reached": "let d = 0; const f = () => { d++; f(); }; try { f(); } catch (e) {} throw new Error('depth ' + d)",
}
out = {}
for name, js in CASES.items():
    t = time.monotonic()
    try:
        r = jh.run([js, "'alive:' + 6 * 7"], settings=LIMITS, timeout=90)
        a, b = r["results"][0], r["results"][1] if len(r["results"]) > 1 else {}
        ms = [e["durationMs"] for e in r["events"] if e["type"] == "sandbox.run_completed"][-2]
        out[name] = {"status": a["status"], "limit": a.get("limit"), "error": (a.get("error") or "")[:140], "ms": ms, "next": b.get("status")}
    except Exception as e:
        out[name] = {"status": "no result", "error": repr(e)[:200], "ms": round((time.monotonic() - t) * 1000)}
    print(name, out[name], flush=True)
os.makedirs(jh.ROOT + "/work/results", exist_ok=True)
json.dump(out, open(jh.ROOT + "/work/results/hostile-jharness.json", "w"), indent=1)
