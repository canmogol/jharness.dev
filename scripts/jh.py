#!/usr/bin/env python3
"""Runs one script in the real JHarness (--replay, a temporary home and workspace) and prints its loop.result event.

    scripts/jh.py FILE.js [--settings JSON] [--bin PATH] [--repeat N]     FILE - is stdin; N blocks in one process
"""
import argparse, glob, json, os, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def run(js, settings=None, binary=None, repeat=1, keep=None, tz=None, timeout=300, mode="auto", files=None):
    binary = binary or os.path.join(ROOT, "tools/jharness/jharness")
    with tempfile.TemporaryDirectory(prefix="jh-") as tmp:
        home, ws = tmp + "/home", tmp + "/ws"
        os.makedirs(home + "/.jharness", mode=0o700); os.makedirs(ws)
        open(ws + "/a.txt", "w").write("hello\n")
        for name, text in (files or {}).items():
            os.makedirs(os.path.dirname(tmp + "/" + name), exist_ok=True)
            open(tmp + "/" + name, "w").write(text)
        if settings:
            json.dump(settings, open(home + "/.jharness/settings.json", "w"))
        blocks = js if isinstance(js, list) else [js] * repeat
        with open(tmp + "/r.jsonl", "w") as f:
            for b in blocks:
                f.write(json.dumps({"reply": "```js\n" + b + "\n```"}) + "\n")
            f.write(json.dumps({"reply": "Done."}) + "\n")
        env = dict(os.environ, NO_COLOR="1", **({"TZ": tz} if tz else {}))
        t = time.monotonic()
        p = subprocess.run([binary, "--home", home, "--cwd", ws, "--mode", mode, "--output", "json", "--replay", tmp + "/r.jsonl", "-p", "run"],
                           capture_output=True, text=True, timeout=timeout, env=env)
        sec = time.monotonic() - t
        ev = [json.loads(l) for q in glob.glob(home + "/.jharness/sessions/**/*.jsonl", recursive=True) for l in open(q)]
        # A script's value isn't in its event: run() callers can wrap it in api.emit({type: "custom.out", v: ...}).
        return {"values": [e.get("v") for e in ev if e["type"] == "custom.out"], "results": [e for e in ev if e["type"] == "loop.result"], "events": ev, "stdout": p.stdout, "stderr": p.stderr, "exit": p.returncode, "seconds": sec}

if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("file"); a.add_argument("--settings"); a.add_argument("--bin"); a.add_argument("--repeat", type=int, default=1); a.add_argument("--tz")
    a.add_argument("--value", action="store_true", help="FILE is an expression or script: print its value")
    a = a.parse_args()
    js = (sys.stdin if a.file == "-" else open(a.file)).read().rstrip("\n")
    if a.value:
        js = "api.emit({type: 'custom.out', v: eval(" + json.dumps(js) + ")})"
    r = run(js, json.loads(a.settings) if a.settings else None, a.bin, a.repeat, tz=a.tz)
    for e in r["results"]:
        print(json.dumps({k: v for k, v in e.items() if k not in ("id", "ts", "session", "agent", "turn", "source", "level", "type")}, ensure_ascii=False))
    for v in r["values"]:
        print(json.dumps(v, ensure_ascii=False))
    if not r["results"]:
        print(r["stdout"], r["stderr"], file=sys.stderr); sys.exit(1)
