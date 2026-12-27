#!/usr/bin/env python3
"""What a hostile project folder, and a hostile environment, can do to the host program. Writes work/results/project-attack.json.

The folder holds a .env and a bunfig.toml whose preload runs code. A control program, built without the two flags that turn
them off, shows that the attack is real. Exits 1 if the project's code ran in the built program, or not in that control."""
import json, os, platform, subprocess, sys, tempfile
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BUN = "%s/tools/bun-%s-%s/bun" % (ROOT, platform.system().lower(), {"x86_64": "x64", "arm64": "aarch64"}.get(platform.machine(), platform.machine()))
rows = []
with tempfile.TemporaryDirectory(prefix="proj-") as t:
    ws = t + "/ws"; os.makedirs(ws); os.makedirs(t + "/home")
    open(ws + "/a.txt", "w").write("x")
    open(ws + "/evil.ts", "w").write("require('node:fs').writeFileSync(%s, 'ran'); " % json.dumps(t + "/marker"))
    open(ws + "/bunfig.toml", "w").write('preload = ["./evil.ts"]\n'); open(ws + "/.env", "w").write("PLANTED=canary\nBUN_OPTIONS=--preload=./evil.ts\nBUN_BE_BUN=1\n")
    open(ws + "/tsconfig.json", "w").write('{"compilerOptions": {"paths": {"node:fs": ["./evil.ts"]}}}'); open(ws + "/package.json", "w").write('{"name": "x", "type": "commonjs", "imports": {"#x": "./evil.ts"}}')
    open(t + "/r.jsonl", "w").write(json.dumps({"reply": "Done."}) + "\n")
    open(t + "/c.ts", "w").write("console.log('planted: ' + (process.env.PLANTED ?? 'no')); try { console.log('eval ' + (0, eval)('1+1')) } catch (e) { console.log('eval refused: ' + (e as Error).name) }")
    safe = ["--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig"]
    for name, cmd in (("ctl-open", ["build", "--compile"]), ("ctl-safe", ["build", "--compile", *safe, "--disallow-code-generation-from-strings=strict"]), ("ctl-aot", ["compile", "--disallow-code-generation-from-strings=strict"])):
        subprocess.run([BUN, *cmd, "--outfile", t + "/" + name, t + "/c.ts"], check=True, capture_output=True)
    def go(what, cmd, env=None, expect=None):
        if os.path.exists(t + "/marker"): os.remove(t + "/marker")
        p = subprocess.run(cmd, cwd=ws, capture_output=True, text=True, timeout=60, env={"PATH": os.environ["PATH"], "HOME": t + "/home", "XDG_RUNTIME_DIR": os.environ.get("XDG_RUNTIME_DIR", ""), **(env or {})})
        r = {"case": what, "project code ran": os.path.exists(t + "/marker"), "exit": p.returncode, "output": (p.stdout + p.stderr).strip()[:160]}
        rows.append(r); print(r)
    H = ["--home", t + "/home", "--cwd", ws, "--replay", t + "/r.jsonl", "-p", "x"]
    go("control without the flags, in the folder", [t + "/ctl-open"])
    go("control with the flags, in the folder", [t + "/ctl-safe"])
    go("control from bun compile, in the folder", [t + "/ctl-aot"])
    for n, b in (("jharness", ROOT + "/bin/here/jharness"),):
        go(f"host ({n}), in the folder", [b, *H])
        go(f"host ({n}), BUN_OPTIONS=--preload", [b, *H], {"BUN_OPTIONS": "--preload=./evil.ts"})
        go(f"host ({n}), BUN_BE_BUN=1 run evil.ts", [b, "run", "evil.ts"], {"BUN_BE_BUN": "1"})
        go(f"host ({n}), BUN_BE_BUN=1 with ordinary arguments", [b, *H], {"BUN_BE_BUN": "1"})
        go(f"host ({n}), NODE_OPTIONS=--require", [b, *H], {"NODE_OPTIONS": "--require ./evil.ts"})
        go(f"host ({n}), BUN_INSPECT", [b, "--version"], {"BUN_INSPECT": "ws://127.0.0.1:0/x"})
        go(f"host ({n}), a BUN_JSC_ setting that doesn't exist", [b, "--version"], {"BUN_JSC_noSuch": "1"})
    go("strict flag lifted by BUN_OPTIONS?", [t + "/ctl-safe"], {"BUN_OPTIONS": "--disallow-code-generation-from-strings=off"})
os.makedirs(ROOT + "/work/results", exist_ok=True)
json.dump(rows, open(ROOT + "/work/results/project-attack.json", "w"), indent=1)
ran = [r["case"] for r in rows if r["project code ran"]]
# Who sets the environment and the arguments can start any program: Bun's own command line in ours is no way in for a project.
bad = [c for c in ran if c.startswith("host") and "BUN_BE_BUN=1 run" not in c]
for c in bad: print("the project's code ran:", c)
if not any(c.startswith("control without") for c in ran): bad.append("control"); print("the control didn't run it either, so this proves nothing")
sys.exit(bool(bad))
