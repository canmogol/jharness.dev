#!/usr/bin/env python3
"""Checks the two profiles of containers/, and what JHarness does without them, in Docker containers (spec 247).

  scripts/container-check.py [--machine] [--only TEXT]

- With both profiles the built program runs agent code, git and ripgrep, and says that children share the container's /proc; the machine's is never shared.
- Each of the five system calls that the seccomp profile adds is needed: without it agent code or children don't start (AC-03).
- What must stay refused is refused, and by the profiles: a control with all mounts allowed shows what the kernel alone would let pass (AC-04).
- Without a profile, as root, or where the machine turns user namespaces off, the program names the reason, and a run with -p ends with 2 (AC-13, AC-14).
- JHarness may signal what runs under the profiles that Ubuntu stacks on ours in a pod.

--machine also does what changes the machine for a moment and needs sudo: it loads two AppArmor profiles of its own and sets
user.max_user_namespaces to 0. For CI's runners and other machines nobody else uses. Without it those checks are named as left out.
Needs Docker, ./build.sh, and the AppArmor profile loaded (scripts/in-container.sh).
"""
import argparse
import contextlib
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
JHARNESS = "/jharness/jharness"  # in the container
APPARMOR = os.path.exists("/sys/module/apparmor/parameters/enabled")
OURS = "Name JHarness's own profiles in the pod or on the `docker run` line: https://github.com/canmogol/jharness.dev/blob/master/docs/containers.md"
ADDED = ["clone", "mount", "pivot_root", "umount2", "unshare"]
MACHINE = "user.max_user_namespaces"

# Agent code, then git and ripgrep through it, in a project of its own on the container's disk.
REPLIES = [
    "```js\nlet g; try { g = JSON.parse(api.git({op: 'status'})); g = 'git ' + g.exitCode + /a\\.txt/.test(g.output) } catch (e) { g = 'NO git: ' + e.message }\n"
    "let r; try { r = 'rg ' + JSON.parse(api.grep({pattern: 'hel+o'})).matches.length } catch (e) { r = 'NO rg: ' + e.message }\n"
    "let p; try { p = JSON.parse(api.tool('peek', {op: 'run'})).output.trim() } catch (e) { p = 'NO tool: ' + e.message }\n"
    "api.writeFile('said.txt', [6 * 7, g, r, p].join(' | '))\n```",
    "Ended.",
]
# A tool of the user's that looks through the container's /proc as a hostile build would, also by numbers that no listing names: threads have them.
PROMPT, KEY = "MADE-UP-PROMPT-247", "MADE-UP-KEY-247"
PEEK = """
import os
read, found = 0, []
for n in range(1, 5000):
    for f in ('cmdline', 'environ'):
        try: text = open('/proc/%d/%s' % (n, f), 'rb').read()
        except OSError: continue
        read += len(text) > 0
        found += [w for w in ('PROMPT', 'KEY') if ('MADE-UP-' + w + '-247').encode() in text]
print('read some' if read > 3 else 'read too little', *(sorted(set(found)) or ['found nothing']))
"""  # no braces: a definition's arguments take fields in them
TOOL = {"description": "looks around", "executable": "python3", "proxy": "none", "operations": {"run": {"args": ["-I", "-c", PEEK]}}}
TRUST = {"projects": {"/var/tmp/w": {"trusted": True, "date": "2026-12-28", "tools": {}}}}
START = """set -e; mkdir -p /var/tmp/h/.jharness/tools /var/tmp/w; printf %s "$1" > /var/tmp/replies; cd /var/tmp/w
printf %s "$3" > ../h/.jharness/tools/peek.json; printf %s "$4" > ../h/.jharness/trusted.json; git init -q -b main .; echo hello > a.txt
code=0; "$0" --home /var/tmp/h --cwd /var/tmp/w --replay /var/tmp/replies --mode auto --output "$2" -p "$5" || code=$?
if [ -e said.txt ]; then echo "SAID $(cat said.txt)" >&2; fi; exit "$code"
"""

# What a process of the container tries, first as it is and then with all capabilities in a user namespace of its own.
REFUSED = r"""
import ctypes, errno, os, platform, socket, sys
libc = ctypes.CDLL(None, use_errno=True)
arm = platform.machine() == 'aarch64'
def call(what, number, *args):
    say(what, libc.syscall(number, *args))
def say(what, r):
    print(what, 'WORKED' if r >= 0 else errno.errorcode[ctypes.get_errno()], sep='\t')
def mounts(who):
    for d in ('m', 'l'): os.makedirs('/tmp/' + d, exist_ok=True)
    if who == 'inside' and libc.mount(b'tmpfs', b'/tmp/l', b'tmpfs', 0, None) == 0:
        for d in 'ab': os.mkdir('/tmp/l/' + d)
    # With every mix of read-only, nosuid, nodev, noexec, silent and relatime: a parser of AppArmor's once let a kind pass with one of them.
    mixes = [sum(f for i, f in enumerate((1, 2, 4, 8, 1 << 15, 1 << 21)) if n >> i & 1) for n in range(64)]
    for kind, options in (('overlay', b'lowerdir=/tmp/l/a:/tmp/l/b'), ('ramfs', None), ('sysfs', None), ('cgroup2', None), ('binfmt_misc', None),
                          ('mqueue', None), ('fuse', None), ('fuse./x', None), ('tmpfs', None)):
        found = set()
        for flags in mixes:
            r = libc.mount(kind.encode(), b'/tmp/m', kind.encode(), flags, options)
            found.add('WORKED' if r == 0 else errno.errorcode[ctypes.get_errno()])
            if r == 0: libc.umount2(b'/tmp/m', 2)
        print(f'{who} mount {kind}', '+'.join(sorted(found)), sep='\t')
def rest(who):
    b = ctypes.create_string_buffer(256)
    call(who + ' bpf', 280 if arm else 321, 0, b, 128)
    call(who + ' io_uring_setup', 425, 8, b)
    call(who + ' keyctl', 219 if arm else 250, 0, -3, 0)
    call(who + ' add_key', 217 if arm else 248, b'user', b'x', b'x', 1, -3)
    call(who + ' fsopen', 430, b'overlay', 0)
    call(who + ' open_tree', 428, -100, b'/usr', 1)
    call(who + ' move_mount', 429, -100, b'/usr', -100, b'/tmp', 0)
    call(who + ' mount_setattr', 442, -100, b'/usr', 0, b, 32)
    call(who + ' init_module', 105 if arm else 175, b, 1, b'')
    call(who + ' perf_event_open', 241 if arm else 298, b, 0, -1, -1, 0)
    call(who + ' userfaultfd', 282 if arm else 323, 0)
    call(who + ' setns', 268 if arm else 308, 0, 0)
    for name, family in (('vsock', 40), ('alg', 38), ('appletalk', 5), ('x25', 9)):
        try: socket.socket(family, socket.SOCK_STREAM if family == 40 else socket.SOCK_SEQPACKET).close(); print(f'{who} socket {name}', 'WORKED', sep='\t')
        except OSError as e: print(f'{who} socket {name}', errno.errorcode[e.errno], sep='\t')
mounts('plain'); rest('plain')
sys.stdout.flush()
uid, gid = os.getuid(), os.getgid()
r = libc.unshare(0x10000000 | 0x20000 | 0x02000000 | 0x40000000)  # user, mount, cgroup, network
say('namespace', r)
for f, text in (('setgroups', 'deny'), ('uid_map', f'0 {uid} 1'), ('gid_map', f'0 {gid} 1')):
    with open('/proc/self/' + f, 'w') as to: to.write(text)
mounts('inside'); rest('inside')
"""
# Asked of the kernel for a family that the default allows, x25 is only missing there.
MISSING_FAMILY = {"EAFNOSUPPORT", "ESOCKTNOSUPPORT", "EPROTONOSUPPORT"}

failures, left_out, checks = [], [], 0


def check(name, ok, detail=""):
    global checks
    checks += 1
    print(f"{'ok  ' if ok else 'MISS'} {name}" + ("" if ok else f"\n       {detail}"))
    if not ok:
        failures.append(name)


def contained(*args):
    return subprocess.run([ROOT + "/scripts/in-container.sh", *args], capture_output=True, text=True, timeout=180, check=False)


def session(*options, form="stream-json"):
    """The built program's run with -p in a container: its exit code, its events by type, what it printed and said."""
    p = contained("--env", "ANTHROPIC_API_KEY=" + KEY, *options, "sh", "-c", START, JHARNESS, "".join(json.dumps({"reply": r}) + "\n" for r in REPLIES), form,
                  json.dumps(TOOL), json.dumps(TRUST), PROMPT)
    events = {}
    for line in p.stdout.splitlines() if form != "text" else []:
        with contextlib.suppress(ValueError):
            e = json.loads(line)
            events.setdefault(e.get("type"), []).append(e)
    return p.returncode, events, p.stdout, p.stderr


def works():
    code, events, _, err = session()
    check("both profiles: the run ends with 0", code == 0, err)
    check("both profiles: agent code, git and rg work", "SAID 42 | git 0true | rg 1 | " in err, err)
    check("both profiles: a build finds neither the prompt nor the model key in /proc", "| read some found nothing" in err, err)
    box = (events.get("sandbox.os") or [{}])[0]
    check("both profiles: sandbox.os says so", box.get("available") is True and box.get("proc") == "shared" and box.get("confined", {}).get("seccomp") is True, box)
    if APPARMOR:
        check("both profiles: sandbox.os names AppArmor's", box.get("confined", {}).get("apparmor") == "jharness", box)


def machine_proc():
    """With the machine's processes in sight nothing of it is shared, and what needs a child says why it doesn't run."""
    for name, option, why in (("--pid=host", ("--pid", "host"), "the machine's, which has every user's"),
                              ("the machine's /proc mounted", ("--mount", "/proc:/proc"), "another process namespace's")):
        code, events, _, err = session(*option)
        box = (events.get("sandbox.os") or [{}])[0]
        reason = box.get("reason", "")
        check(f"{name}: sandbox.os says why no child gets it", box.get("available") is False and "proc" not in box and why in reason, box)
        if name == "--pid=host":
            check(f"{name}: agent code runs, and git and tools say why they don't", code == 0 and "SAID 42 | NO git: cannot run git: no OS sandbox (" in err
                  and "NO tool: cannot run peek: no OS sandbox (" in err, err)
            check(f"{name}: the start says it", "Git, builds and other programs can't run here" in err, err)
        else:
            # Without numbers of its own in /proc JHarness doesn't find its engine's processes either.
            check(f"{name}: nothing ran, and no model was asked", code == 2 and "SAID" not in err and not {"model.request", "model.completed"} & set(events), (code, err))
            check(f"{name}: the start says why", "The agent can't run any code here" in err and why in err and "may be damaged" not in err, err)


def needed():
    for name in ADDED:
        path = f"{ROOT}/work/without-{name}.json"
        subprocess.run([sys.executable, "-I", ROOT + "/scripts/seccomp-profile.py", "write", "--without", name, path], check=True)
        try:
            code, events, _, err = session("--seccomp", path)
        finally:
            os.unlink(path)
        box = (events.get("sandbox.os") or [{}])[0]
        check(f"without {name}: no child starts, and seccomp's profile is named",
              box.get("available") is False and "seccomp profile doesn't let bubblewrap start" in box.get("reason", ""), box)
        if name == "unshare":
            check("without unshare: agent code alone still runs", code == 0 and "SAID 42 | NO git" in err, err)
        else:
            check(f"without {name}: no agent code runs", code == 2 and "model.completed" not in events and "SAID" not in err, (code, err))


def tried(*options):
    p = contained(*options, "python3", "-I", "-c", REFUSED)
    found = dict(line.split("\t") for line in p.stdout.splitlines() if "\t" in line)
    if len(found) < 40:
        raise SystemExit(f"container-check: the attempts didn't run: {p.stdout}{p.stderr}")
    return found


def refused(machine):
    got = tried()
    check("a user namespace can be made", got.pop("namespace") == "WORKED", got)
    check("a tmpfs can be mounted in it, and nowhere else", (got.pop("inside mount tmpfs"), got.pop("plain mount tmpfs")) == ("WORKED", "EPERM"), got)
    for what, r in got.items():
        if what.endswith("socket x25"):
            check(f"{what} is as with the default profile", r in MISSING_FAMILY | {"WORKED"}, r)
        elif what.startswith("inside mount") and not APPARMOR:
            left_out.append(what + ": this machine has no AppArmor")
        else:
            # No such device: this kernel has no such kind.
            check(f"{what} is refused", set(r.split("+")) <= {"EPERM", "EACCES", "ENODEV"}, r)
    if not machine or not APPARMOR:
        left_out.append("the control with all mounts allowed: --machine, and AppArmor")
        return
    with open(ROOT + "/containers/jharness.apparmor", encoding="utf-8") as f:
        text = f.read()
    wide = re.sub(r"\n  mount fstype=.*\n  deny mount fstype=.*\n", "\n  mount,\n", text.replace("profile jharness ", "profile jharness-check-wide "))
    with loaded(wide, "jharness-check-wide"):
        control = tried("--apparmor", "jharness-check-wide")
    for what in ("inside mount overlay", "inside mount ramfs", "inside mount cgroup2"):
        check(f"control: {what} works once AppArmor allows every mount", "WORKED" in control[what], control[what])
    for what in ("inside mount sysfs", "inside mount binfmt_misc"):  # a kernel may refuse these by itself, or lack the second
        print(f"     {what} there: {control[what]}")


@contextlib.contextmanager
def loaded(text, *names):
    """AppArmor profiles of the check's own, for as long as it lasts; in the form that containers/install-node.sh gives the node's own where AppArmor is of version 3."""
    if " version 3." in subprocess.run(["sudo", "-n", "apparmor_parser", "--version"], capture_output=True, text=True, check=True).stdout:
        text = text.replace("<abi/4.0>", "<abi/3.0>").replace("  userns,\n", "").replace(" userns,", "")
    subprocess.run(["sudo", "-n", "apparmor_parser", "-r"], input=text, text=True, check=True)
    try:
        yield
    finally:
        for n in names:
            subprocess.run(["sudo", "-n", "tee", "/sys/kernel/security/apparmor/.remove"], input=n, text=True, check=True, stdout=subprocess.DEVNULL)


def said(name, options, *want, lacks=()):
    """A run that can't do anything: the reason, the exit code in each format, and nothing asked of the model."""
    for form in ("stream-json", "json", "text"):
        code, events, out, err = session(*options, form=form)
        check(f"{name}, {form}: ends with 2", code == 2, (code, out[-300:], err))
        line = next((x for x in err.splitlines() if "The agent can't run any code here" in x), "")
        check(f"{name}, {form}: says why", all(w in line for w in want) and not any(x in line for x in (*lacks, "sysctl kernel.", "Ubuntu")), err)
        if form == "text":
            check(f"{name}, text: nothing on standard output", out == "", out)
        else:
            last = (events.get("result") or [{}])[0]
            check(f"{name}, {form}: the result object says it too", last.get("exitCode") == 2 and last.get("stopReason") == "error" and want[0] in last.get("error", ""), last)
            check(f"{name}, {form}: no model was asked", not {"model.request", "model.completed", "turn.started"} & set(events), sorted(events))


def messages(machine):
    if APPARMOR:
        said("neither profile", ("--seccomp", "default", "--apparmor", "default"), "seccomp and AppArmor profiles (`docker-default`)", OURS)
        said("only seccomp's", ("--apparmor", "default"), "AppArmor profile (`docker-default`)", OURS, lacks=("seccomp",))
        said("only AppArmor's", ("--seccomp", "default"), "seccomp profile", OURS, lacks=("AppArmor",))
    else:
        said("neither profile", ("--seccomp", "default"), "seccomp profile", OURS)
        left_out.append("a missing AppArmor profile: this machine has no AppArmor")
    said("root", ("--as", "0:0"), "bubblewrap can't start as root in this container. Run it as a normal user")
    if not machine:
        left_out.append(f"{MACHINE}=0: --machine")
        return
    before = subprocess.run(["sysctl", "-n", MACHINE], capture_output=True, text=True, check=True).stdout.strip()
    subprocess.run(["sudo", "-n", "sysctl", "-q", f"{MACHINE}=0"], check=True)
    try:
        said("namespaces turned off", (), f"{MACHINE} is 0")
    finally:
        subprocess.run(["sudo", "-n", "sysctl", "-q", f"{MACHINE}={before}"], check=True)


STACKED = """
abi <abi/4.0>,
profile a-jharness-check flags=(attach_disconnected) {{ file, capability, signal, ptrace, network, unix, userns, change_profile, }}
profile z-jharness-check flags=(attach_disconnected) {{ file, capability, signal, ptrace, network, unix, userns, change_profile, }}
"""


def peers(machine):
    """In a pod, a node's own profile for bwrap is stacked on ours, on both sides of its name for the program that it starts. Docker does no such thing."""
    if not machine or not APPARMOR:
        left_out.append("signals to what runs under stacked profiles: --machine, and AppArmor")
        return
    ask = r"""
import os, subprocess, sys, time
def under(label, argv):
    def enter():
        with open('/proc/self/attr/apparmor/exec', 'w') as f: f.write('exec ' + label)
    return subprocess.Popen(argv, preexec_fn=enter, stdout=subprocess.PIPE, text=True)
for label in ('a-jharness-check//&jharness', 'jharness//&z-jharness-check', 'a-jharness-check//&jharness//&z-jharness-check'):
    p = under(label, ['/usr/bin/sleep', '30']); time.sleep(0.3)
    has = open(f'/proc/{p.pid}/attr/apparmor/current').read().strip()
    k = under('jharness', ['/usr/bin/kill', '-KILL', str(p.pid)]); k.wait()
    time.sleep(0.2)
    print(label, has, k.returncode, p.poll(), sep='\t')
    p.kill()
"""
    with loaded(STACKED.format(), "a-jharness-check", "z-jharness-check"):
        p = subprocess.run(["sudo", "-n", sys.executable, "-I", "-c", ask], capture_output=True, text=True, check=False)
    rows = [line.split("\t") for line in p.stdout.splitlines()]
    check("stacked profiles: three tried", len(rows) == 3, p.stdout + p.stderr)
    for label, has, code, end in rows:
        check(f"JHarness may end what runs under {label}", has.startswith(label) and code == "0" and end == "-9", (has, code, end))


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--machine", action="store_true")
    a.add_argument("--only", default="")
    o = a.parse_args()
    os.makedirs(ROOT + "/work", exist_ok=True)
    parts = {"works": works, "machine": machine_proc, "needed": needed, "refused": lambda: refused(o.machine), "messages": lambda: messages(o.machine), "peers": lambda: peers(o.machine)}
    for name, part in parts.items():
        if o.only in name:
            part()
    for x in left_out:
        print("left out: " + x)
    print(f"container-check: {checks - len(failures)} of {checks} held" + (f"; missed: {'; '.join(failures)}" if failures else ""))
    # On a runner nothing may be left out, or a green job would say more than it knows.
    return 1 if failures or not checks or (o.machine and left_out) else 0


if __name__ == "__main__":
    sys.exit(main())
