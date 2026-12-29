#!/usr/bin/env python3
"""Step A2: every limit, each case in its own host process with an outer time limit and a 2 GB memory cut-off (cgroup).

    scripts/hostile.py [--only TEXT] [--quick] [--no-cgroup] [--no-scope]     writes results/hostile.json

--no-scope leaves the cut-off out: in a container there is no systemd to ask for it, and the container has a limit of its own.
"""
import argparse, json, os, platform, resource, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.makedirs(ROOT + "/work/results", exist_ok=True)
MAC = sys.platform == "darwin"  # no cgroups there, so no cut-off either
# MB over the limit. On macOS, and on Linux without a cgroup, only the host's look every few milliseconds stops what grows (D-302): at most 10, in which a heap
# that is filled as fast as can be takes 60 MB more (measured on CI's runners, 50 to 66 over the limit).
OVER = 256 if MAC else 128 if "--no-cgroup" in sys.argv else 64
WRAP = [] if MAC or "--no-scope" in sys.argv else ["systemd-run", "--user", "--scope", "-q", "-p", "MemoryMax=2G", "-p", "MemorySwapMax=0"]
# This machine's results have no suffix; those of others are named after them.
SUFFIX = "" if (sys.platform, platform.machine()) == ("linux", "x86_64") else "-" + ("macos" if MAC else "linux") + "-" + platform.machine().replace("aarch64", "arm64")
REVERSE = "Array.prototype.reverse.call({length: 2 ** 53 - 1})"
BOMB = "const a = []; while (true) { a.push(new Array(100000).fill(1)); }"
CPU, WALL, HEAP, HARD, OUT = "sandbox.MaxCPUTime", "wallClock", "sandbox.MaxHeapMemory", "engine.MaxIsolateMemory", "sandbox.MaxOutputStreamSize"
MEM = [HEAP, HARD]
def family_cpu(top, seen):
    """Linux: notes in `seen` the CPU time in ms that the system counts for `top` and each process below it, the engine's too."""
    stat = {}
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/stat", errors="replace") as f:  # a name is cut at 15 bytes, also inside a character
                v = f.read().rpartition(")")[2].split()
            stat[int(pid)] = (int(v[1]), (int(v[11]) + int(v[12])) * 1000 / os.sysconf("SC_CLK_TCK"))
        except (OSError, IndexError):
            pass  # it has just ended
    below = {top}
    while more := {pid for pid, (parent, _) in stat.items() if parent in below} - below:
        below |= more
    seen.update({pid: stat[pid][1] for pid in below if pid in stat})
def run(cmd, timeout):
    """The exit code, the output, and the CPU time in ms by the system's own count, which owes nothing to the counter that the limit reads."""
    before, seen = resource.getrusage(resource.RUSAGE_CHILDREN), {}
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as p:
        end = time.monotonic() + timeout
        while True:
            try:
                out, err = p.communicate(timeout=0.05)
                break
            except subprocess.TimeoutExpired:
                if time.monotonic() > end:
                    p.kill()
                    raise
                if not MAC:
                    family_cpu(p.pid, seen)
    # macOS adds the engine's time to its parent's when it ends. On Linux it is lost with the sandbox around it, so it was read on the way: the engine is the
    # one process that uses the most, and the host's own looks at it, some 2 % of the time, don't count.
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    return p.returncode, out, err, max([*seen.values(), 1000 * (after.ru_utime + after.ru_stime - before.ru_utime - before.ru_stime)])
CASES = []
def case(name, js, want, flags=(), at=None):  # want: limits any of which may stop it; "" = an ordinary error; "ok" = it finishes
    CASES.append((name, js, want, list(flags), at))

for s in (2, 30):
    cpu, wall = ["--cpu", str(s)], ["--wall", str(s)]
    case(f"RUN-01 while(true){{}}, CPU {s} s", "while (true) {}", [CPU], cpu, s)
    case(f"while(true) inside try/finally, CPU {s} s", "for (;;) { try { while (true) {} } catch (e) {} finally { while (true) {} } }", [CPU], cpu, s)
    case(f"reverse on length 2^53-1, CPU {s} s", REVERSE, [CPU], cpu, s)
    case(f"a blocked host call, wall {s} s", "try { api.stat('x') } catch (e) { 'caught' }", [WALL], ["--host", "block"] + wall, s)
    case(f"a blocked host call in a loop with catch, wall {s} s", "for (;;) try { api.stat('x') } catch (e) {}", [WALL], ["--host", "block"] + wall, s)
    case(f"RUN-06 loop of host calls, wall {s} s", "for (;;) { api.listFiles({glob: '**'}); try { api.readFile('a.txt') } catch (e) {} }", [WALL, CPU], wall, s)
    case(f"RUN-02 /^(a+)+$/ on 5,000 a's, CPU {s} s", "/^(a+)+$/.test('a'.repeat(5000) + '!')", [CPU, "ok"], cpu, s)
    case(f"RUN-02 with a backreference, CPU {s} s", "/^(a+)+\\1$/.test('a'.repeat(60) + '!')", [CPU, "ok"], cpu, s)
    case(f"RUN-02 in a loop, CPU {s} s", "for (;;) /^(a+)+\\1$/.test('a'.repeat(60) + '!')", [CPU], cpu, s)
    case(f"endless promise chain, CPU {s} s", "const f = () => { Promise.resolve().then(f); }; f(); 'never read'", [CPU], cpu, s)
    case(f"endless promise chain that keeps every promise, CPU {s} s", "const f = () => Promise.resolve().then(f); f(); 'never read'", [CPU] + MEM, cpu)
case("RUN-03 heap bomb of arrays", BOMB, MEM)
case("heap bomb of small objects", "const a = []; for (;;) a.push({a: a.length, b: {c: 1}});", MEM)
case("heap bomb that catches errors", "const a = []; for (;;) try { a.push(new Array(100000).fill(1)); } catch (e) {}", MEM)
case("heap bomb of strings", "let s = 'x'.repeat(1 << 20); const a = []; for (let i = 0; ; i++) a.push(s + i, (s + i).slice(1).toUpperCase());", MEM)
case("heap bomb of array buffers", "const a = []; for (;;) a.push(new Uint8Array(16 << 20).fill(1));", MEM)
case("heap bomb of regular expressions and functions", "const a = []; for (let i = 0; ; i++) a.push(new RegExp('a' + i + '(b|c)*'), new Function('return ' + i));", MEM)
case("array buffers that are never touched", "const a = []; for (let i = 0; i < 1e5; i++) a.push(new ArrayBuffer(16 << 20)); a.length", MEM + ["", "ok"])
case("one string of 2^30 - 1", "'x'.repeat(2 ** 30 - 1).length", MEM + ["", "ok"])
case("a string of 2^30 - 1, then flattened", "const s = 'xy'.repeat(2 ** 29 - 1); s.charCodeAt(5) + s.toUpperCase().length", MEM + ["", "ok"])
case("one array buffer of 2 GB", "new ArrayBuffer(2 ** 31).byteLength", MEM + ["", "ok"])
case("one array buffer of 2 GB, filled", "new Uint8Array(2 ** 31).fill(1).length", MEM + [""])
case("hard limit: soft limit set as high as the hard one", "const a = []; for (;;) a.push(new Uint8Array(1 << 20).fill(1));", MEM, ["--heap", "512"])
case("hard limit, in one call", "new Uint8Array(1 << 30).fill(1).length", MEM, ["--heap", "512"])
case("deep recursion and then a full heap, at the hard limit", "const a = []; const f = d => { if (d < 2000) return f(d + 1) + 1; for (;;) a.push(new Uint8Array(1 << 20).fill(1)); }; f(0)", MEM, ["--heap", "512"])
case("subagent's limits: 256 / 128 MB", "const a = []; for (;;) a.push(new Uint8Array(1 << 20).fill(1));", MEM, ["--heap", "128", "--mem", "256"])
case("plugin's limits: 128 / 64 MB", "const a = []; for (;;) a.push(new Uint8Array(1 << 20).fill(1));", MEM, ["--heap", "64", "--mem", "128"])
case("garbage, 20 GB of it with 1 MB alive", "let n = 0; for (let i = 0; i < 20000; i++) n += new Uint8Array(1 << 20).fill(1).length; n", ["ok"])
case("garbage, objects, with 100 MB alive", "const keep = Array.from({length: 100}, () => new Uint8Array(1 << 20).fill(1)); let n = 0; for (let i = 0; i < 3e7; i++) n += [i, {i}].length; n + keep.length", ["ok"])
case("a 200 MB result", "'x'.repeat(200 * 1024 * 1024)", MEM + ["", "ok"])
case("a 100 MB api argument", "try { api.stat('x'.repeat(100 * 1024 * 1024)) } catch (e) { e.message }", MEM + ["", "ok"])
case("RUN-04 unbounded recursion", "const f = n => f(n + 1) + 1; f(0)", [""])
case("recursion through native calls", "const f = () => [1].map(f); f()", [""])
case("recursion through JSON.stringify and toJSON", "const o = {toJSON() { return JSON.stringify(o); }}; JSON.stringify(o)", [""])
case("recursion through a Proxy", "let p = {}; for (let i = 0; i < 200000; i++) p = new Proxy(p, {}); p.x", ["", "ok"])
case("recursion that catches the error and goes on", "const f = () => { try { f(); } catch (e) { f(); } }; f()", [CPU, ""], ["--cpu", "2"], 2)
for what, js in (("100,000 nested parentheses", "eval('('.repeat(1e5) + '1' + ')'.repeat(1e5))"), ("100,000 nested arrays", "eval('['.repeat(1e5) + ']'.repeat(1e5))"),
                 ("100,000 nested functions", "eval('(()=>'.repeat(1e5) + '1' + ')'.repeat(1e5))"), ("100,000 nested blocks", "eval('{'.repeat(1e5) + '}'.repeat(1e5))"),
                 ("JSON.parse of 1,000,000 nested arrays", "JSON.parse('['.repeat(1e6))"), ("a pattern with 100,000 nested groups", "new RegExp('('.repeat(1e5) + ')'.repeat(1e5))")):
    case("nested source: " + what, js, ["", HEAP])
case("nested source: the block itself, 50,000 deep", "(" * 50000 + "1" + ")" * 50000, [""])
case("RUN-05 output flood", "for (;;) console.log('x'.repeat(1000));", [OUT])
case("10 MB of console output in one call", "console.log('x'.repeat(10 * 1024 * 1024)); 'went on'", [OUT])
case("10 MB of console output in many calls, errors caught", "for (let i = 0; i < 10240; i++) try { console.log('x'.repeat(1023)); } catch (e) {} 'went on'", [OUT])
STOP = ["--stop", "1"]
for name, js, flags in (("while(true){}", "while (true) {}", []), ("reverse", REVERSE, []), ("a blocked host call", "api.stat('x')", ["--host", "block"]),
                        ("small objects, slowly", "const a = []; for (;;) { a.push({}); for (let i = 0; i < 1e4; i++); }", []), ("recursion with catch", "const f = () => { try { f(); } catch (e) { f(); } }; f()", []),
                        ("a heap that grows, with high limits", "const a = []; for (;;) { a.push(new Array(20000).fill(1)); for (let i = 0; i < 3e6; i++); }", ["--heap", "1500", "--mem", "1900"]),
                        ("nested source in a loop", "for (;;) try { eval('('.repeat(1e4)) } catch (e) {}", []), ("slow regular expressions", "for (;;) /^(a+)+\\1$/.test('a'.repeat(60) + '!')", []),
                        ("console output, slowly", "for (;;) { for (let i = 0; i < 1e8; i++); console.log('x'); }", []), ("promises", "const f = () => { Promise.resolve().then(f); }; f();", [])):
    case("stop from outside at 1 s: " + name, js, ["stopped"], STOP + flags)

ap = argparse.ArgumentParser()
ap.add_argument("--only"); ap.add_argument("--quick", action="store_true", help="leave out the 30 s cases"); ap.add_argument("--no-cgroup", action="store_true"); ap.add_argument("--no-scope", action="store_true")
a = ap.parse_args()
rows = []
for name, js, want, flags, at in CASES:
    if a.only and a.only not in name or a.quick and at == 30:
        continue
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as f:
        f.write(js)
    cmd = [*WRAP, ROOT + "/bin/here/jsbox", "--ws", ROOT + "/evals", *(["--no-cgroup"] if a.no_cgroup else []), *flags, f.name]
    counted = 1e9
    try:
        code, out, err, counted = run(cmd, 100)
        o = json.loads(out) if code == 0 else {"status": "HOST CRASH " + str(code), "error": err[:300]}
    except subprocess.TimeoutExpired:
        o = {"status": "OUTER TIMEOUT"}
    os.unlink(f.name)
    st = o["status"]
    got = "stopped" if st == "cancelled" and o.get("stopMs") is not None else "ok" if st == "ok" else o.get("limit") if st in ("limit", "cancelled") else "" if st == "error" else st
    hard = int(flags[flags.index("--mem") + 1]) if "--mem" in flags else 512
    # A CPU limit is judged by CPU time: on a busy machine 2 s of it take much longer. The larger of two counts, as ours is the one that the limit itself reads.
    used = max(o.get("cpuMs") or 1e9, counted) if got == CPU else o.get("ms", 1e9)
    late = None if at is None or got in ("ok", "") else used - 1000 * at
    peak = o.get("hostPeakMB", 1e9) + o.get("peakMB", 1e9)
    checks = {"stopped as expected": got in want, "next run works": o.get("next") == "alive:42", "at most 500 ms late": late is None or late <= 500,
              "the system counted the engine's CPU time": got != CPU or counted >= 0.8 * (o.get("cpuMs") or 1e9),
              "at most three times the limit by the clock": late is None or got != CPU or o.get("ms", 1e9) <= 3000 * at + 500,
              "memory in bounds": peak <= o.get("idleRssMB", 0) + hard + OVER}
    if "--stop" in flags:
        checks["outside stop within 1 s"] = o.get("stopMs", 1e9) <= 1000
    bad = [k for k, v in checks.items() if not v]
    r = {"name": name, "js": js if len(js) < 200 else js[:60] + "...", "flags": flags, "got": got, "lateMs": late, "missed": bad, "peakBothMB": round(peak), **{k: o.get(k) for k in ("status", "error", "ms", "cpuMs", "stopMs", "idleRssMB", "next", "value")}}
    if isinstance(r["value"], str): r["value"] = r["value"][:80]
    rows.append(r)
    print("%-4s %-58s %-28s %6s ms cpu=%s late=%s stop=%s MB %s->%s  %s" % ("MISS" if bad else "ok", name, got or "error", round(o.get("ms", 0)), o.get("cpuMs"), late and round(late), r["stopMs"] and round(r["stopMs"]), round(r["idleRssMB"] or 0), r["peakBothMB"], (r["error"] or str(r["value"]))[:80] + (" " + str(bad) if bad else "")), flush=True)
if not a.quick and not a.only:
    json.dump(rows, open(ROOT + "/work/results/hostile" + ("-no-cgroup" if a.no_cgroup else "") + SUFFIX + ".json", "w"), indent=1)
print(sum(not r["missed"] for r in rows), "of", len(rows), "held")
sys.exit(any(r["missed"] for r in rows))
