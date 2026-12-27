#!/usr/bin/env python3
"""Exit codes of the built program next to JHarness 0.0.6's (scripts/build-jharness.sh), a signal in the middle of a run included.

Writes work/results/exit-codes.json. By hand, on Linux."""
import json, os, signal, subprocess, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
js = lambda s: json.dumps({"reply": "```js\n" + s + "\n```"})
done = json.dumps({"reply": "Done."})
CASES = [
    ("a finished turn", [js("1"), done], [], None), ("a script that fails, then an answer", [js("nope()"), done], [], None), ("the recording ends too early", [js("1")], [], None),
    ("a model error", [json.dumps({"error": "overloaded"})], [], None), ("an unknown flag", [done], ["--nope"], None), ("an unknown mode", [done], ["--mode", "yolo"], None), ("an unknown output", [done], ["--output", "xml"], None),
    ("a workspace that doesn't exist", [done], ["--cwd", "/nonexistent"], None), ("bad settings.json", [done], [], "settings"), ("SIGINT during a run", [js("while (true) {}"), done], [], signal.SIGINT), ("SIGTERM during a run", [js("while (true) {}"), done], [], signal.SIGTERM),
]
rows = []
for name, replay, flags, extra in CASES:
    r = {"case": name}
    for prog, path in (("bun", "bin/here/jharness"), ("jharness", "tools/jharness/jharness")):
        with tempfile.TemporaryDirectory() as t:
            os.makedirs(t + "/h/.jharness", mode=0o700); os.makedirs(t + "/w"); open(t + "/r", "w").write("\n".join(replay) + "\n")
            if extra == "settings": open(t + "/h/.jharness/settings.json", "w").write("{nope")
            base = [] if "--cwd" in flags else ["--cwd", t + "/w"]
            p = subprocess.Popen([ROOT + "/" + path, "--home", t + "/h", *base, "--replay", t + "/r", *flags, "-p", "x"], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            if isinstance(extra, signal.Signals): time.sleep(1.5); t0 = time.monotonic(); p.send_signal(extra)
            p.communicate(timeout=60); r[prog] = p.returncode
            if isinstance(extra, signal.Signals): r[prog + "StopMs"] = round((time.monotonic() - t0) * 1000)
    r["same"] = r["bun"] == r["jharness"]; rows.append(r); print(r)
# A host that is killed can't stop its worker: the kernel must (bubblewrap's --die-with-parent).
with tempfile.TemporaryDirectory() as t:
    os.makedirs(t + "/h"); os.makedirs(t + "/w"); open(t + "/r", "w").write(js("while (true) {}") + "\n")
    p = subprocess.Popen([ROOT + "/bin/here/jharness", "--home", t + "/h", "--cwd", t + "/w", "--replay", t + "/r", "-p", "x"])
    time.sleep(1.5)
    def tree(pid): return [c for t in os.listdir(f"/proc/{pid}/task") for k in open(f"/proc/{pid}/task/{t}/children").read().split() for c in [int(k), *tree(int(k))]]
    kids = tree(p.pid); p.kill(); p.wait(); time.sleep(0.5)
    left = [k for k in kids if os.path.exists(f"/proc/{k}")]
    rows.append({"case": "SIGKILL of the host", "processes": len(kids), "left after 0.5 s": len(left), "same": not left}); print(rows[-1])
# A host that hangs can't stop its worker either: the kernel does, 5 s of CPU time after the limit.
p = subprocess.Popen([ROOT + "/bin/here/jsbox", "--cpu", "2", "-"], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, text=True)
p.stdin.write("while (true) {}"); p.stdin.close(); time.sleep(1)
kids = tree(p.pid); p.send_signal(signal.SIGSTOP); t0 = time.monotonic()
def alive(k):
    try: return open(f"/proc/{k}/stat").read().rsplit(")", 1)[1].split()[0] != "Z"
    except OSError: return False # it has just ended
def running(): return [k for k in kids if alive(k)]
while running() and time.monotonic() - t0 < 30: time.sleep(0.05)
rows.append({"case": "a host that hangs (SIGSTOP), CPU limit 2 s", "processes": len(kids), "left": len(running()), "ended after s": round(time.monotonic() - t0, 1), "same": not running()}); print(rows[-1])
p.send_signal(signal.SIGCONT); p.kill(); p.wait()
print(sum(r["same"] for r in rows), "of", len(rows), "cases as in JHarness")
os.makedirs(ROOT + "/work/results", exist_ok=True)
json.dump(rows, open(ROOT + "/work/results/exit-codes.json", "w"), indent=1)
