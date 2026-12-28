#!/usr/bin/env python3
"""Checks that JHarness and all it runs stay within a container's memory, with the built program in Docker containers (spec 247).

  scripts/memory-check.py [--group] [--only TEXT] [--what TEXT] [--rounds N] [--cpus N] [--most MB]

- The limit that JHarness finds is the container's, with a cgroup namespace of its own and without (AC-09).
- Five memory bombs in agent code, in small containers: each ends with a limit's error, the kernel kills nothing, and the next step works (AC-11).
- Builds that take memory without an end: JHarness ends each with a reason that names the container's limit, the kernel kills nothing, and the session goes on
  (AC-12): one process, four at a set pace of 5 MB a millisecond together, files in the sandbox's /tmp, Node.js, one that starts beside an idle one that holds
  more, and several one after another. Four processes as fast as the machine lets them run too: how that ends is printed and decides nothing, as it depends on
  the machine. The rates that it gives are printed first.

Each line has the most that was in use, as the kernel counted it, files included.
--group sets memory.oom.group=1 for each container, as Kubernetes does, so that one kill by the kernel is the end of all; it needs sudo. Needs Docker, ./build.sh,
and the AppArmor profile loaded (scripts/in-container.sh).
"""
import argparse
import json
import os
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
JHARNESS = "/jharness/jharness"  # in the container

HOG = "a = []\nwhile True: a.append(b'x' * (1 << 20))\n"
FOUR = "import os\nfor i in range(3):\n  if os.fork() == 0: break\n"
# At a pace of its own, whatever the machine: what a pause took isn't made up for, or with a part of a processor it would come in bursts.
PACED = """import time
a, t = [], time.perf_counter()
while True:
  a.append(b'x' * (1 << 20))
  t = max(t + 0.0008, time.perf_counter() - 0.0008)
  time.sleep(max(0, t - time.perf_counter()))
"""
BUILDS = {
    "one process": HOG,
    "four at 5 MB/ms": FOUR + PACED,
    "files in /tmp": "f = open('/tmp/big', 'wb', buffering=0)\nwhile True: f.write(b'x' * (1 << 20))\n",
}
# As fast as the machine lets them, which no build does: how that ends is told, with the rate, and decides nothing. The second asks the kernel for whole pieces.
FREE = {
    "four without a pace": FOUR + HOG,
    "four in large pieces": FOUR.replace("import os", "import ctypes, os\nm = ctypes.CDLL(None).mmap") + "while True: m(None, ctypes.c_size_t(16 << 20), 3, 0x8022, -1, ctypes.c_long(0))\n",
}
NODE = "const a = []; for (;;) a.push(Buffer.alloc(1 << 20, 1));"
IDLE = "x = b'x' * (%d << 20)\nprint('idle', flush=True)\nimport time\ntime.sleep(100)\n"
TOOL = {"description": "takes memory", "proxy": "none"}
BOMB = "const a = []; for (;;) a.push(new Array(1e4).fill(a.length));"

START = """set -e; mkdir -p /var/tmp/h/.jharness/tools /var/tmp/w; printf %s "$1" > /var/tmp/replies; cd /var/tmp/w
printf %s "$2" > ../h/.jharness/tools/take.json; printf %s "$3" > ../h/.jharness/tools/node.json; printf %s "$4" > ../h/.jharness/trusted.json; git init -q -b main .
while [ ! -e /var/tmp/go ]; do sleep 0.05; done
code=0; "$0" --home /var/tmp/h --cwd /var/tmp/w --replay /var/tmp/replies --mode auto --output stream-json -p go || code=$?
echo "PEAK $(cat /sys/fs/cgroup/memory.peak 2>/dev/null || cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes)" >&2
echo "KILLS $(cat /sys/fs/cgroup/memory.events /sys/fs/cgroup/memory/memory.oom_control 2>/dev/null | sed -n 's/^oom_kill //p')" >&2; exit "$code"
"""
TRUST = {"projects": {"/var/tmp/w": {"trusted": True, "date": "2026-12-28", "tools": {}}}}

failures, checks, runs = [], 0, 0


def check(name, ok, detail=""):
    global checks
    checks += 1
    if not ok:
        failures.append(name)
        print(f"MISS {name}\n       {str(detail)[-1500:]}")


def op(what):
    return what.replace(" ", "-").replace("/", "")


def js(code):
    return json.dumps({"reply": "```js\n" + code + "\n```"}) + "\n"


def group_of(name):
    """The path of a container's control group, once it runs."""
    for _ in range(200):
        r = subprocess.run(["docker", "inspect", "-f", "{{.State.Pid}}", name], capture_output=True, text=True, check=False)
        if r.returncode == 0 and r.stdout.strip() not in ("", "0"):
            with open(f"/proc/{r.stdout.strip()}/cgroup", encoding="utf-8") as f:
                return f.read().strip().split(":")[-1]
        time.sleep(0.05)
    raise SystemExit(f"memory-check: the container {name} doesn't start")


def session(limit, steps, group, *options):
    """A run with -p in a container of `limit` MB: its exit code, its events by type, the most that was in use, the kernel's kills, and what it said."""
    global runs
    runs += 1
    name = f"jh-memory-check-{os.getpid()}-{runs}"
    tool = {**TOOL, "executable": "python3", "operations": {op(k): {"args": ["-I", "-c", code]} for k, code in {**BUILDS, **FREE}.items()}}
    tool["operations"]["idle"] = {"args": ["-I", "-c", IDLE % (limit * 45 // 100)]}
    node = {**TOOL, "executable": "node", "operations": {"run": {"args": ["-e", NODE]}}}
    argv = [ROOT + "/scripts/in-container.sh", "--name", name, "--memory", f"{limit}m", *options, "sh", "-c", START, JHARNESS, "".join(map(js, steps)) + json.dumps({"reply": "Ended."}) + "\n",
            json.dumps(tool), json.dumps(node), json.dumps(TRUST)]
    p = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        path = group_of(name)
        if group:
            subprocess.run(["sudo", "-n", "tee", f"/sys/fs/cgroup{path}/memory.oom.group"], input="1", text=True, check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["docker", "exec", name, "touch", "/var/tmp/go"], check=True)
        out, err = p.communicate(timeout=240)
    finally:
        p.kill()
        subprocess.run(["docker", "rm", "-f", name], capture_output=True, check=False)
    events = {}
    for line in out.splitlines():
        try:
            e = json.loads(line)
        except ValueError:
            continue
        events.setdefault(e.get("type"), []).append(e)
    said = {k: int(v) for k, _, v in (x.partition(" ") for x in err.splitlines()) if k in ("PEAK", "KILLS") and v.isdigit()}
    return p.returncode, events, said.get("PEAK", 0) >> 20, said.get("KILLS", -1), err


def found():
    for limit in (300, 1024):
        for name, options in (("a cgroup namespace of its own", ()), ("the machine's", ("--cgroupns", "host"))):
            code, events, _, _, err = session(limit, ["1"], False, *options)
            e = (events.get("memory.limit") or [{}])[0]
            heap = min(256, limit - 128) << 20
            check(f"{limit} MB, {name}: found", code == 0 and (e.get("limitBytes"), e.get("heapBytes")) == (limit << 20, heap), (code, e, err))
            check(f"{limit} MB, {name}: said", (f"This container may use {limit} MB of memory." in err.replace("\n", " ")) == (limit < 384), err)
            check(f"{limit} MB, {name}: in place of systemd's session", f"the container's limit of {limit:,} MB holds for all of it together" in err.replace("\n", " "), err)
            print(f"found  {limit:5} MB, {name}: {e.get('limitBytes', 0) >> 20} MB, version {e.get('cgroup')}, agent code gets {e.get('heapBytes', 0) >> 20} MB")


def bombs(group, rounds):
    for limit in (200, 260, 300, 384, 512):
        for _ in range(rounds):
            code, events, peak, kills, err = session(limit, [BOMB] * 5 + ["6 * 7"], group)
            results = events.get("loop.result", [])
            limits = [r.get("limit") for r in results[:5]]
            check(f"agent code, {limit} MB: five ended by a limit", len(limits) == 5 and all(x in ("sandbox.MaxHeapMemory", "container.memory") for x in limits), (code, results, err))
            check(f"agent code, {limit} MB: the kernel killed nothing", kills == 0, (kills, code, err))
            check(f"agent code, {limit} MB: the next step works", code == 0 and results[-1].get("status") == "ok", (code, results[-1:], err))
            print(f"code   {limit:5} MB: {limits.count('sandbox.MaxHeapMemory')} by the heap limit, {limits.count('container.memory')} by the container's; most in use {peak} MB, killed by the kernel {kills}")


def takes(what):
    """The step that runs a build, by its name."""
    return f"JSON.parse(api.tool('take', {{op: '{op(what)}'}})).output"


IDLE_FIRST = ["JSON.parse(api.tool('take', {op: 'idle', background: true, waitFor: 'idle'})).id"]
SESSIONS = {**{what: [takes(what)] for what in BUILDS}, "Node.js": ["JSON.parse(api.tool('node', {op: 'run'})).output"], "beside a larger idle one": [*IDLE_FIRST, takes("one process")],
            "one after another": [BOMB, *map(takes, BUILDS)]}


def rates():
    """How much memory each takes in a millisecond on this machine, by itself."""
    with open("/sys/kernel/mm/transparent_hugepage/enabled", encoding="utf-8") as f:
        print(f"rates  {os.cpu_count()} processors, {os.uname().machine}, huge pages {f.read().split('[')[1].split(']')[0]}")
    for n, (what, code) in enumerate({**BUILDS, **FREE}.items()):
        if "/tmp" in what:
            continue  # that is on the disk, but for JHarness's sandbox
        name = f"jh-memory-check-{os.getpid()}-rate-{n}"
        # It begins once the sampling has.
        p = subprocess.Popen([ROOT + "/scripts/in-container.sh", "--name", name, "--memory", "2048m", "python3", "-I", "-c", "import time\ntime.sleep(1.5)\n" + code],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        at = []
        try:
            with open(f"/sys/fs/cgroup{group_of(name)}/memory.current", encoding="utf-8") as f:
                end = time.monotonic() + 20
                while (not at or at[-1][1] < 1600) and time.monotonic() < end:
                    f.seek(0)
                    at.append((time.perf_counter() * 1000, int(f.read()) >> 20))
                    time.sleep(0.0002)
        except (OSError, ValueError):
            pass  # it was killed, or this machine has version 1
        finally:
            subprocess.run(["docker", "rm", "-f", name], capture_output=True, check=False)
            p.wait()
        some = [x for x in at if x[1] > 300]
        # Over 5 ms at least: the kernel counts in steps.
        fastest = max(((b[1] - a[1]) / (b[0] - a[0]) for i, a in enumerate(some) for b in [next((x for x in some[i:] if x[0] - a[0] >= 5), a)] if b is not a), default=0)
        print(f"rates  {what}: {(some[-1][1] - some[0][1]) / (some[-1][0] - some[0][0]):.1f} MB/ms, at most {fastest:.0f}" if len(some) > 1 else f"rates  {what}: not measured", flush=True)


def builds(group, rounds, only, most, options):
    for limit in [x for x in (512, 1024, 2048) if x <= most]:
        for what, steps in {**SESSIONS, **{w: [takes(w)] for w in FREE}}.items():
            for _ in range(rounds if only in what else 0):
                code, events, peak, kills, err = session(limit, [*steps, "6 * 7"], group, *options)
                stopped = events.get("memory.stopped", [])
                # Agent code may be ended so too, by its first step: it is no process, and has its reason in its own result.
                ended = [e for e in stopped if e["what"] != "agent code"]
                ends = [e for e in events.get("process.completed", []) if f"this container may use {limit:,} MB of memory" in e.get("reason", "")]
                name, want = f"build, {limit} MB, {what}", len(BUILDS) if what == "one after another" else 1
                if what not in FREE:
                    check(f"{name}: ended with the reason", len(ended) >= want and len(ends) >= len(ended), (code, stopped, events.get("process.completed"), err))
                    check(f"{name}: the kernel killed nothing", kills == 0, (kills, code, err))
                    check(f"{name}: the session goes on", code == 0 and (events.get("loop.result") or [{}])[-1].get("status") == "ok", (code, events.get("loop.result"), err))
                print(f"{'free ' if what in FREE else 'build'}  {limit:5} MB, {what}: ended {', '.join(str(e['heldBytes'] >> 20) + ' MB' for e in stopped) or 'nothing'} at "
                      f"{', '.join(str(e['usedBytes'] >> 20) for e in stopped)} MB; most in use {peak} MB, killed by the kernel {kills}, exit code {code}", flush=True)


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--group", action="store_true")
    a.add_argument("--only", default="")
    a.add_argument("--what", default="", help="only the builds whose name has this")
    a.add_argument("--rounds", type=int, default=1)
    a.add_argument("--most", type=int, default=2048, help="the largest container for builds, on a machine with little memory")
    a.add_argument("--cpus", default="", help="how many processors each build's container may use, such as 0.5")
    o = a.parse_args()
    for name, part in {"found": found, "bombs": lambda: bombs(o.group, o.rounds), "rates": rates, "builds": lambda: builds(o.group, o.rounds, o.what, o.most, ("--cpus", o.cpus) if o.cpus else ())}.items():
        if o.only in name:
            part()
    print(f"memory-check: {checks - len(failures)} of {checks} held" + (f"; missed: {'; '.join(failures)}" if failures else "") + ("" if o.group else "; without memory.oom.group=1"))
    # Rates are no checks; anything else that checked nothing named a part that isn't there.
    return 1 if failures or not checks and o.only != "rates" else 0


if __name__ == "__main__":
    sys.exit(main())
