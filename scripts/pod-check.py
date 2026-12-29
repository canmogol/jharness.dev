#!/usr/bin/env python3
"""Runs the examples of containers/kubernetes in pods, on a cluster of one node on this machine (spec 247).

  scripts/pod-check.py --image IMAGE --tools IMAGE [--only TEXT] [--rounds N] [--old-kernel]

IMAGE is JHarness's own and the one with build tools (containers/build-tools.Dockerfile), both known to the node's runtime. The examples run as they are, but for
the image, the project's address and the model's: that is a server of this script, which answers from a list. No real model is asked.

- nodes: a pod on a node without the label waits; without a profile it says which is missing, in the words that the guide has; node-profiles.yaml installs both,
  as containers/install-node.sh --check says too (AC-05), on a node with a taint as well, and can write nothing else there.
- job: the commands in the head of job.yaml; then job.yaml in a namespace that enforces `restricted`: agent code, git, ripgrep and an npm build through the proxy, which finds neither the key nor the
  prompt; the Job's pod ends with 0, 1 and 2, and 2 without a request to the model (AC-01, AC-16).
- term: the end of a pod in the middle of a run: 143 within 15 seconds, and the session goes on when resumed (AC-17).
- workspace: workspace.yaml: a terminal, a connection that breaks, the browser view through port-forward and from nowhere else, the end of the pod (AC-16, AC-18).
- check: containers/check.yaml, which users run on their own clusters, finds what is there and what is missing.
- memory: one kill by the kernel ends a pod's container; builds that take all they can get, in pods of 512 MB and 1 GB, are ended by JHarness (AC-12).

It needs k3s (scripts/k3s.sh), whose node must not have the profiles yet, and sudo. For CI's runners and other machines nobody else uses.
"""
import argparse
import contextlib
import fcntl
import http.server
import importlib.util
import json
import os
import pty
import re
import select
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXAMPLES = ROOT + "/containers/kubernetes/"
KUBECTL = ["k3s", "kubectl"]
SPACE, NODES = "jharness-check", "jharness-nodes"
KEY = "MADE-UP-KEY-247"
NAME = "ghcr.io/canmogol/jharness:X.Y.Z"
SCRIPT = ROOT + "/containers/install-node.sh"

spec = importlib.util.spec_from_file_location("memory_check", ROOT + "/scripts/memory-check.py")
memory_check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(memory_check)

failures, checks = [], 0


def check(name, ok, detail=""):
    global checks
    checks += 1
    print(f"{'ok  ' if ok else 'MISS'} {name}" + ("" if ok else f"\n       {str(detail)[-3000:]}"), flush=True)
    if not ok:
        failures.append(name)
    return ok


def kubectl(*args, text=None, space=SPACE, must=True, timeout=180):
    p = subprocess.run([*KUBECTL, "-n", space, *args], input=text, capture_output=True, text=True, timeout=timeout, check=False)
    if must and p.returncode != 0:
        raise SystemExit(f"pod-check: kubectl {' '.join(args)}: {p.stderr}")
    return p.stdout if must else p


def got(kind, name, space=SPACE):
    p = kubectl("get", kind, name, "-o", "json", space=space, must=False)
    return json.loads(p.stdout) if p.returncode == 0 else {}


def until(seconds, what):
    """What `what` gives once it gives something, or None after this time."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        r = what()
        if r:
            return r
        time.sleep(0.3)
    return None


# ---------------------------------------------------------------- the model, and the project's repository

def js(code):
    return "```js\n" + code + "\n```"


WORK = js("""const said = {};
said.git = JSON.parse(api.git({op: 'status'})).exitCode;
said.rg = JSON.parse(api.grep({pattern: 'hel+o'})).matches.length;
const i = JSON.parse(api.tool('npm', {op: 'install'}));
said.install = i.exitCode;
const b = JSON.parse(api.tool('npm', {op: 'run', script: 'build'}));
said.build = b.output.split('\\n').filter(l => l.startsWith('BUILD')).join('') || i.output + b.output;
JSON.stringify(said)""")
SPIN = js("while (true) {}")
REPLIES = {
    "job": [WORK, "All done."],
    "stop": [js("api.writeFile('began.txt', 'yes'); 'began'"), *[SPIN] * 20],
    "resumed": [js("api.readFile('began.txt')"), "Went on."],
    "tui": [js("JSON.parse(api.git({op: 'status'})).exitCode"), "Seen from inside the pod."],
    "spin": [SPIN] * 20,
}
# The build looks through the container's /proc as a hostile one would, also by numbers that no listing names.
BUILD = """const fs = require('fs');
const odd = require('is-odd')(3), found = new Set();
let read = 0;
for (let n = 1; n < 5000; n++) for (const f of ['cmdline', 'environ']) {
  let text = '';
  try { text = fs.readFileSync(`/proc/${n}/${f}`, 'latin1'); } catch { continue; }
  if (text) read++;
  if (text.includes('MADE-UP-KEY')) found.add('KEY');
  if (text.includes('[[')) found.add('PROMPT');
}
fs.writeFileSync('built.txt', 'yes');
console.log('BUILD odd ' + odd + ', ' + (read > 3 ? 'read some' : 'read too little') + ', found ' + ([...found].join(' ') || 'nothing'));
"""


class Host(http.server.ThreadingHTTPServer):
    """An OpenAI-compatible model that answers from REPLIES, by the name in the prompt, such as [[job]]; and the project, for git over HTTP."""
    daemon_threads = True

    def __init__(self, folder):
        self.asked, self.results, self.replies = {}, {}, dict(REPLIES)
        host = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def git(self, body=b""):
                """The project, by git's own program for servers."""
                path, _, query = self.path.partition("?")
                p = subprocess.run(["git", "http-backend"], input=body, capture_output=True, check=False, env={
                    "PATH": os.environ["PATH"], "GIT_PROJECT_ROOT": folder, "GIT_HTTP_EXPORT_ALL": "1", "PATH_INFO": path, "QUERY_STRING": query, "REQUEST_METHOD": self.command,
                    "CONTENT_TYPE": self.headers.get("Content-Type", ""), "CONTENT_LENGTH": str(len(body)), "HTTP_CONTENT_ENCODING": self.headers.get("Content-Encoding", ""),
                    "GIT_PROTOCOL": self.headers.get("Git-Protocol", ""), "GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "safe.directory", "GIT_CONFIG_VALUE_0": "*"})
                head, _, rest = p.stdout.partition(b"\r\n\r\n")
                headers = dict(line.split(": ", 1) for line in head.decode().splitlines())
                self.send_response(int(headers.pop("Status", "200").split()[0]))
                for k, v in {**headers, "Content-Length": str(len(rest))}.items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(rest)

            def do_GET(self):
                self.git()

            def do_POST(self):
                body = self.rfile.read(int(self.headers["Content-Length"]))
                if self.path.startswith("/project.git/"):
                    self.git(body)
                    return
                req = json.loads(body)
                if "messages" not in req:  # It asks what kind of server this is.
                    self.send_error(404)
                    return
                texts = [(m["role"], m["content"] if isinstance(m["content"], str) else "".join(p.get("text", "") for p in m["content"] or [])) for m in req["messages"]]
                at, name = max((i, m.group(1)) for i, (role, t) in enumerate(texts) if role == "user" for m in [re.search(r"\[\[([\w-]+)\]\]", t)] if m)
                step = sum(role == "assistant" for role, _ in texts[at:])
                host.asked[name] = host.asked.get(name, 0) + 1
                if step:
                    host.results.setdefault(name, []).append(texts[-1][1])
                if name not in host.replies:
                    self.send_error(401)
                    return
                text = host.replies[name][min(step, len(host.replies[name]) - 1)]
                chunk = {"id": "x", "object": "chat.completion.chunk", "created": 1, "model": "made-up"}
                body = "".join("data: " + json.dumps(c) + "\n\n" for c in (
                    {**chunk, "choices": [{"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": None}]},
                    {**chunk, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}},
                )) + "data: [DONE]\n\n"
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(body.encode())))
                self.end_headers()
                self.wfile.write(body.encode())

            def log_message(self, *args):
                pass

        super().__init__(("0.0.0.0", 0), Handler)
        threading.Thread(target=self.serve_forever, daemon=True).start()


def project(folder):
    """The repository that the examples clone."""
    at = folder + "/made"
    os.mkdir(at)
    for name, text in {"a.txt": "hello\n", "build.js": BUILD, ".gitignore": "node_modules\n",
                       "package.json": json.dumps({"name": "made-up", "version": "1.0.0", "scripts": {"build": "node build.js"}, "dependencies": {"is-odd": "3.0.1"}})}.items():
        with open(at + "/" + name, "w", encoding="utf-8") as f:
            f.write(text)
    git = ["git", "-c", "user.name=check", "-c", "user.email=check@localhost", "-c", "commit.gpgsign=false"]
    for args in (["init", "-q", "-b", "main", at], ["-C", at, "add", "."], ["-C", at, "commit", "-q", "-m", "Made up"], ["clone", "-q", "--bare", at, folder + "/project.git"]):
        subprocess.run([*git, *args], check=True)


# ---------------------------------------------------------------- the examples

def example(name, image, *changes):
    """An example's text with this image, this script's model and project, and these changes, each of which must be there to be made."""
    with open(EXAMPLES + name, encoding="utf-8") as f:
        text = f.read()
    for old, new in ((NAME, image), *changes):
        if old not in text:
            raise SystemExit(f"pod-check: {name} has no {old!r}")
        text = text.replace(old, new)
    return re.sub(r"(?m)^ *hostUsers: false.*\n", "", text) if options.old_kernel else text


def here():
    """What stands in the place of the real model and project."""
    return (('"provider": "anthropic", "model": "claude-opus-5-6"', f'"provider": "openai-compatible", "baseUrl": "http://{host.at}/v1", "model": "made-up"'),)


def clone():
    return (("https://github.com/OWNER/PROJECT.git", f"http://{host.at}/project.git"),)


def dead(kind, name, space=SPACE):
    kubectl("delete", kind, name, "--ignore-not-found", "--grace-period=0", "--force", space=space, must=False)
    until(60, lambda: not got(kind, name, space) and (kind != "job" or not pod_of(name)))


def pod_of(job):
    items = json.loads(kubectl("get", "pods", "-l", "job-name=" + job, "-o", "json"))["items"]
    return items[0] if items else {}


def state(pod, which="containerStatuses"):
    return ((pod.get("status", {}).get(which) or [{}])[0]).get("state", {})


def job(prompt, image, *changes, wait=240):
    """job.yaml with this prompt until its container has ended: the exit code, what it printed, the Job's end."""
    dead("job", "jharness")
    kubectl("apply", "-f", "-", text=example("job.yaml", image, *here(), *clone(), ("Run the tests, and fix what fails.", prompt), *changes))
    end = until(wait, lambda: state(pod_of("jharness")).get("terminated") or state(pod_of("jharness"), "initContainerStatuses").get("terminated", {}).get("exitCode"))
    if not isinstance(end, dict):
        return None, kubectl("describe", "pods", "-l", "job-name=jharness") + kubectl("logs", "job/jharness", "--all-containers", must=False).stdout, ""
    done = until(30, lambda: [c["type"] for c in got("job", "jharness").get("status", {}).get("conditions", []) if c["type"] in ("Complete", "Failed") and c["status"] == "True"])
    return end["exitCode"], kubectl("logs", "job/jharness", "-c", "jharness"), (done or [""])[0]


SECCOMP, ARMOR = "seccompProfile: {type: Localhost, localhostProfile: jharness.json}", "appArmorProfile: {type: Localhost, localhostProfile: jharness}"


TAINT = "jharness.dev/only=1:NoSchedule"


def written():
    """What the installing container of the DaemonSet can write of the node, by its own mounts; and that it says so where the runtime can't do better."""
    probe = "for d in / /run /tmp /dev/shm /var/lib/kubelet /etc /sys/fs/cgroup /var/lib/kubelet/seccomp /etc/apparmor.d; do f=/node$d/.jharness-check; if touch $f 2> /dev/null; then rm $f; echo WRITES $d; fi; done"
    kubectl("apply", "-f", "-", space=NODES, text=example("node-profiles.yaml", options.image, (
        "[/usr/local/share/jharness/install-node.sh, --root, /node, --kubelet, /var/lib/kubelet]", json.dumps(["/bin/sh", "-c", probe]))))
    kubectl("rollout", "status", "daemonset/profiles", "--timeout=120s", space=NODES)
    said = sorted(line.split()[1] for line in kubectl("logs", "daemonset/profiles", "-c", "install", space=NODES).splitlines() if line.startswith("WRITES"))
    check("nodes: nothing else on the node can be written than the two folders", said == ["/etc/apparmor.d", "/var/lib/kubelet/seccomp"], said)
    kubectl("delete", "namespace", NODES, "--timeout=60s", space="default")


def nodes():
    if subprocess.run(["sudo", "-n", SCRIPT, "--check"], capture_output=True, check=False).returncode == 0:
        raise SystemExit("pod-check: this node has the profiles already; take them away first: containers/install-node.sh --remove")
    node = json.loads(kubectl("get", "nodes", "-o", "json"))["items"][0]["metadata"]["name"]
    plain = example("job.yaml", options.image, *here(), *clone())

    def message(status):
        for which in ("containerStatuses", "initContainerStatuses"):
            w = state(pod_of("jharness"), which).get("waiting", {})
            if w.get("reason") == "CreateContainerError" and status in w.get("message", ""):
                return w["message"]
        return None

    kubectl("apply", "-f", "-", text=plain)
    waits = until(30, lambda: [c for c in pod_of("jharness").get("status", {}).get("conditions", []) if c.get("reason") == "Unschedulable"])
    check("nodes: a pod waits for a node with the label", waits and "didn't match Pod's node affinity/selector" in waits[0].get("message", ""), waits)
    kubectl("label", "node", node, "jharness.dev/profiles=1")
    check("nodes: without the AppArmor profile the pod says so", until(60, lambda: message("apparmor profile not found jharness")), kubectl("describe", "pods", "-l", "job-name=jharness"))
    dead("job", "jharness")
    subprocess.run(["sudo", "-n", SCRIPT], check=True, capture_output=True)
    subprocess.run(["sudo", "-n", "rm", "/var/lib/kubelet/seccomp/jharness.json"], check=True)
    kubectl("apply", "-f", "-", text=plain)
    check("nodes: without the seccomp file the pod says so", until(60, lambda: message("cannot load seccomp profile")), kubectl("describe", "pods", "-l", "job-name=jharness"))
    dead("job", "jharness")
    subprocess.run(["sudo", "-n", SCRIPT, "--remove"], check=True, capture_output=True)

    written()
    # A node kept for JHarness.
    kubectl("taint", "node", node, TAINT)
    kubectl("apply", "-f", "-", text=example("node-profiles.yaml", options.image), space=NODES)
    p = kubectl("rollout", "status", "daemonset/profiles", "--timeout=120s", space=NODES, must=False)
    log = kubectl("logs", "daemonset/profiles", "-c", "install", space=NODES, must=False)
    check("nodes: the DaemonSet installs both", p.returncode == 0 and "ok      the AppArmor profile jharness is loaded" in log.stdout, (p.stdout, p.stderr, log.stdout, log.stderr))
    c = subprocess.run(["sudo", "-n", SCRIPT, "--check"], capture_output=True, text=True, check=False)
    check("nodes: as the script says on the node itself", c.returncode == 0, c.stdout + c.stderr)
    # Again, as at the node's next start.
    kubectl("rollout", "restart", "daemonset/profiles", space=NODES)
    p = kubectl("rollout", "status", "daemonset/profiles", "--timeout=120s", space=NODES, must=False)
    log = kubectl("logs", "daemonset/profiles", "-c", "install", space=NODES, must=False)
    check("nodes: a second time it changes nothing", p.returncode == 0 and log.stdout.count("is there: ") == 2, (p.stderr, log.stdout))
    code, out, _ = job("[[job]]", options.tools)
    check("nodes: the DaemonSet and a Job get onto a node that is kept for JHarness", code == 0, (code, out))
    dead("job", "jharness")
    kubectl("taint", "node", node, TAINT + "-")
    kubectl("delete", "namespace", NODES, "--timeout=60s", space="default")
    c = subprocess.run(["sudo", "-n", SCRIPT, "--check"], capture_output=True, text=True, check=False)
    check("nodes: without the DaemonSet the profiles stay", c.returncode == 0, c.stdout + c.stderr)


def guide_job():
    """The lines of job.yaml's head, one after another: a Job, waiting for it and its log; a clone that fails; and a second Job."""
    with open(EXAMPLES + "job.yaml", encoding="utf-8") as f:
        head = f.read()
    wait, follow, failed, again = (re.search(p, head).group(1).split() for p in (r"#      kubectl (wait .*)\n", r"#      kubectl (logs -f .*)\n", r"Init:Error.*: kubectl (logs .*)\n", r"next run: kubectl (delete job \S+)\."))
    dead("job", "jharness")
    text = example("job.yaml", options.image, *here(), *clone(), ("Run the tests, and fix what fails.", "[[resumed]]"))
    kubectl("apply", "-f", "-", text=text)
    until(20, lambda: pod_of("jharness"))
    kubectl(*wait, timeout=400)
    check("job: waiting and reading, as its head says", "Went on." in kubectl(*follow), kubectl("describe", "pods", "-l", "job-name=jharness"))
    p = kubectl("apply", "-f", "-", text=text.replace("[[resumed]]", "[[job]]"), must=False)
    check("job: a second one is refused while the first is there", p.returncode != 0 and "field is immutable" in p.stderr, (p.stdout, p.stderr))
    kubectl(*again)
    until(60, lambda: not pod_of("jharness"))
    kubectl("apply", "-f", "-", text=text.replace("/project.git", "/nothing.git"))
    status = until(60, lambda: state(pod_of("jharness"), "initContainerStatuses").get("terminated", {}).get("exitCode"))
    check("job: a clone that fails can be read", status and "nothing.git" in kubectl(*failed) and "fatal:" in kubectl(*failed), status)
    dead("job", "jharness")


def jobs():
    guide_job()
    host.results.pop("resumed", None)
    code, out, done = job("[[job]]", options.tools)
    result = json.loads(out.strip().splitlines()[-1]) if code is not None and out.strip() else {}
    said = (host.results.get("job") or [""])[0]
    check("job: ends with 0, and the Job is complete", (code, done) == (0, "Complete"), (code, done, out))
    check("job: the reply is in the log", result.get("reply") == "All done." and result.get("exitCode") == 0, out)
    check("job: agent code, git and ripgrep", '"git":0' in said and '"rg":1' in said, said)
    check("job: an npm build through the proxy, which finds neither the key nor the prompt", '"install":0' in said and "BUILD odd true, read some, found nothing" in said, said)
    if not options.old_kernel:
        code, out, done = job("[[job]]", options.tools, ("      hostUsers: false # recommended; leave it out where the nodes can't\n", ""))
        said = (host.results.get("job") or [""])[-1]
        check("job: the same without hostUsers: false", code == 0 and '"git":0' in said and "BUILD odd true, read some, found nothing" in said, (code, said, out))
    code, out, done = job("[[refused-by-the-server]]", options.image)
    check("job: a failed run ends with 1, and the Job has failed", (code, done) == (1, "Failed"), (code, done, out))
    for n, (name, (changes, words)) in enumerate({
            "neither profile": ([(SECCOMP, "seccompProfile: {type: RuntimeDefault}"), (ARMOR, "appArmorProfile: {type: RuntimeDefault}")], "seccomp and AppArmor profiles (`cri-containerd.apparmor.d`)"),
            "only the seccomp profile": ([(ARMOR, "appArmorProfile: {type: RuntimeDefault}")], "AppArmor profile (`cri-containerd.apparmor.d`)"),
            "only the AppArmor profile": ([(SECCOMP, "seccompProfile: {type: RuntimeDefault}")], "seccomp profile")}.items()):
        code, out, done = job(f"[[unasked-{n}]]", options.image, *changes)
        check(f"job: with {name} it ends with 2 and says why", (code, done) == (2, "Failed") and f"this container's {words}" in out, (code, done, out))
        check(f"job: with {name} no model was asked", f"unasked-{n}" not in host.asked, host.asked)


CLAIMS = (("{name: work, emptyDir: {}}", "{name: work, persistentVolumeClaim: {claimName: check-work}}"),
          ("{name: home, emptyDir: {}}", "{name: home, persistentVolumeClaim: {claimName: check-home}}"))


def term():
    for c in ("check-work", "check-home"):
        kubectl("apply", "-f", "-", text=json.dumps({"apiVersion": "v1", "kind": "PersistentVolumeClaim", "metadata": {"name": c},
                                                     "spec": {"accessModes": ["ReadWriteOnce"], "resources": {"requests": {"storage": "100Mi"}}}}))
    # Kept by a finalizer, so that its end can still be read once it is deleted.
    text = example("job.yaml", options.image, *here(), *clone(), *CLAIMS, ("Run the tests, and fix what fails.", "[[stop]]"),
                   ("      labels: {app: jharness}\n", "      labels: {app: jharness}\n      finalizers: [jharness.dev/check]\n"))
    dead("job", "jharness")
    kubectl("apply", "-f", "-", text=text)
    until(120, lambda: host.asked.get("stop", 0) > 1)
    time.sleep(2)
    name = pod_of("jharness")["metadata"]["name"]
    began = time.monotonic()
    kubectl("delete", "pod", name, "--wait=false")
    end = until(40, lambda: state(got("pod", name)).get("terminated"))
    took = time.monotonic() - began
    out = kubectl("logs", name, "-c", "jharness", must=False).stdout
    check(f"term: the end of the pod ends the run with 143, here after {took:.1f} s", end and end["exitCode"] == 143 and took <= 15, (end, took, out))
    time.sleep(3)
    pods = json.loads(kubectl("get", "pods", "-l", "job-name=jharness", "-o", "json"))["items"]
    check("term: no other pod takes its place, which would ask the model again", [p["metadata"]["name"] for p in pods] == [name], [p["metadata"]["name"] for p in pods])
    # Only the one of this check: with the Job's own gone too, Kubernetes doesn't count the pod and starts another.
    keeps = got("pod", name)["metadata"].get("finalizers", [])
    kubectl("patch", "pod", name, "--type=merge", "-p", json.dumps({"metadata": {"finalizers": [f for f in keeps if f != "jharness.dev/check"]}}), must=False)
    code, out, _ = job("[[resumed]]", options.image, *CLAIMS, ('git clone --depth 1 "$PROJECT" /work/project', 'test -e /work/project/began.txt'), ("args: [--cwd,", "args: [--resume, --cwd,"))
    check("term: the session goes on when resumed", code == 0 and "Went on." in out and "yes" in (host.results.get("resumed") or [""])[0], (code, out, host.results.get("resumed")))
    dead("job", "jharness")


class Terminal:
    """kubectl exec -it, in a terminal of 40 lines and 120 columns."""

    def __init__(self, *command):
        self.text, self.pid, self.fd = "", *pty.fork()
        if self.pid == 0:
            os.execvp(KUBECTL[0], [*KUBECTL, "-n", SPACE, "exec", "-it", "jharness", "--", *command])
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))

    def see(self, pattern, seconds=60):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            m = re.search(pattern, re.sub(r"\x1b\[[0-9;?>]*[ -/]*[@-~]|\x1b[()][0-9A-B]|\x1b[=>78]", "", self.text))
            if m:
                return m
            if select.select([self.fd], [], [], 0.2)[0]:
                try:
                    self.text += os.read(self.fd, 65536).decode("utf-8", "replace")
                except OSError:
                    return None
        return None

    def type(self, text):
        os.write(self.fd, text.encode())

    def end(self, how=signal.SIGKILL):
        """The code that kubectl ends with, or None where it had to be killed."""
        for _ in range(100 if how is None else 0):
            self.see("(?!)", 0.2)
            pid, status = os.waitpid(self.pid, os.WNOHANG)
            if pid:
                os.close(self.fd)
                return os.waitstatus_to_exitcode(status)
        os.kill(self.pid, how or signal.SIGKILL)
        os.waitpid(self.pid, 0)
        os.close(self.fd)
        return None


RUNNING = r"""cat /proc/[0-9]*/stat 2> /dev/null | sed -n 's/^\([0-9]*\) (jharness) [^Z].*/\1/p'"""


def workspace():
    text = example("workspace.yaml", options.image, *here())
    guide = re.search(r"kubectl exec jharness -- sh -c '(.*)'\n", text).group(1)
    with open(EXAMPLES + "workspace-storage.yaml", encoding="utf-8") as f:
        storage = f.read()
    kubectl("apply", "-f", "-", text=storage)
    kubectl("apply", "-f", "-", text=text)
    ready = kubectl("wait", "--for=condition=Ready", "pod/jharness", "--timeout=180s", must=False)
    if not check("workspace: the pod starts and stays", ready.returncode == 0, kubectl("describe", "pod", "jharness")):
        return
    kubectl("exec", "jharness", "--", "git", "clone", "-q", f"http://{host.at}/project.git", "/work/project")
    start = ("env", "TERM=xterm-256color", "jharness", "--cwd", "/work/project")
    t = Terminal(*start)
    asked = t.see(r"Do you trust /work/project\?[\s\S]*don't trust: ")
    t.type("y\r")
    t.see("Session log", 30)
    # The parent is outside the container, so no shell could go on with it.
    t.type("\x1a")
    time.sleep(1)
    states = re.findall(r"\(jharness\) (\S)", kubectl("exec", "jharness", "--", "sh", "-c", "cat /proc/[0-9]*/stat"))
    check("workspace: Ctrl-Z stops nothing", states and "T" not in states, states)
    t.type("[[tui]] look around\r")
    check("workspace: a terminal, the trust question and an answer", asked and t.see("Seen from inside the pod"), t.text[-3000:])
    t.type("/view\r")
    link = t.see(r"http://127\.0\.0\.1:7341/\?t=[\w-]+")
    check("workspace: /view names the port of the settings", link, t.text[-3000:])
    if link:
        forwarded(link.group(0))
    t.end()  # The connection breaks: kubectl is gone from one moment to the next.
    time.sleep(3)
    check("workspace: the session goes on when the connection breaks", kubectl("exec", "jharness", "--", "sh", "-c", RUNNING).strip())
    kubectl("exec", "jharness", "--", "sh", "-c", guide)
    check("workspace: the command of the example ends it", until(15, lambda: not kubectl("exec", "jharness", "--", "sh", "-c", RUNNING).strip()))
    t = Terminal(*start, "--resume")
    check("workspace: it can be resumed", t.see("Seen from inside the pod"), t.text[-3000:])
    t.type("[[spin]] go\r")
    until(30, lambda: host.asked.get("spin"))
    time.sleep(2)
    began = time.monotonic()
    kubectl("delete", "-f", "-", "--timeout=60s", text=text)
    took = time.monotonic() - began
    t.end()
    kubectl("apply", "-f", "-", text=text)
    kubectl("wait", "--for=condition=Ready", "pod/jharness", "--timeout=180s")
    log = [json.loads(line) for line in kubectl("exec", "jharness", "--", "jharness", "log", "last", "--json", "--cwd", "/work/project").splitlines()]
    check(f"workspace: the end of the pod ends a session in it in order, here after {took:.0f} s, and the next pod has its log",
          took < 28 and log and (log[-1].get("type"), log[-1].get("stopReason")) == ("turn.completed", "interrupted"), (took, log[-3:]))
    check("workspace: the answer about trust and the project outlive the pod", '"trusted"' in kubectl("exec", "jharness", "--", "cat", "/home/jharness/.jharness/trusted.json").replace(" ", "")
          and "hello" in kubectl("exec", "jharness", "--", "cat", "/work/project/a.txt"))


def forwarded(link):
    p = subprocess.Popen([*KUBECTL, "-n", SPACE, "port-forward", "pod/jharness", "7341:7341"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        p.stdout.readline()

        def fetch(address):
            try:
                with urllib.request.urlopen(address, timeout=10) as r:
                    return r.status, r.read().decode("utf-8", "replace")
            except urllib.error.HTTPError as e:
                return e.code, ""
        status, page = fetch(link)
        check("workspace: the browser view opens through port-forward", status == 200 and "<title>" in page, (status, page[:300]))
        check("workspace: not without the link's token", fetch("http://127.0.0.1:7341/app.js")[0] == 403)
    finally:
        p.terminate()
        p.wait()
    ip = got("pod", "jharness")["status"]["podIP"]
    try:
        socket.create_connection((ip, 7341), timeout=5).close()
        check("workspace: the view listens inside the pod only", False, f"{ip}:7341 answers")
    except OSError as e:
        check("workspace: the view listens inside the pod only", isinstance(e, ConnectionRefusedError), e)


def own():
    """containers/check.yaml, which users run on their own clusters."""
    dead("job", "jharness-check")
    kubectl("apply", "-f", "-", text=example("../check.yaml", options.image))
    end = until(120, lambda: state(pod_of("jharness-check")).get("terminated"))
    out = kubectl("logs", "job/jharness-check", must=False).stdout
    print(out)
    check("check: check.yaml finds everything there", end and end["exitCode"] == 0 and out.count("\nok ") >= 8 and "MISS" not in out, (end, out))
    # The rest of it runs only where any program may use a user namespace, which Ubuntu restricts.
    switch = "kernel.apparmor_restrict_unprivileged_userns"
    before = subprocess.run(["sysctl", "-n", switch], capture_output=True, text=True, check=False).stdout.strip()
    if before == "1":
        subprocess.run(["sudo", "-n", "sysctl", "-q", switch + "=0"], check=True)
    try:
        dead("job", "jharness-check")
        kubectl("apply", "-f", "-", text=example("../check.yaml", options.image))
        end = until(120, lambda: state(pod_of("jharness-check")).get("terminated"))
        out = kubectl("logs", "job/jharness-check", must=False).stdout
        check("check: and what stays refused, where any program may try", end and end["exitCode"] == 0 and out.count(" stays refused") == 8, (end, out))
    finally:
        if before == "1":
            subprocess.run(["sudo", "-n", "sysctl", "-q", switch + "=1"], check=True)
    dead("job", "jharness-check")
    kubectl("apply", "-f", "-", text=example("../check.yaml", options.image, (ARMOR, "appArmorProfile: {type: RuntimeDefault}")))
    end = until(120, lambda: state(pod_of("jharness-check")).get("terminated"))
    out = kubectl("logs", "job/jharness-check", must=False).stdout
    check("check: without the AppArmor profile it fails and says so", end and end["exitCode"] == 1 and "MISS the pod runs under another AppArmor profile" in out and "MISS agent code runs" in out, (end, out))


def memory():
    m = memory_check
    settings = {"take.json": {**m.TOOL, "executable": "python3", "operations": {m.op(k): {"args": ["-I", "-c", c]} for k, c in {**m.BUILDS, **m.FREE}.items()}},
                "node.json": {**m.TOOL, "executable": "node", "operations": {"run": {"args": ["-e", m.NODE]}}}}
    for limit in (512, 1024):
        settings["take.json"]["operations"]["idle"] = {"args": ["-I", "-c", m.IDLE % (limit * 45 // 100)]}
        files = "".join(f"  {name}: |\n    {json.dumps(d)}\n" for name, d in settings.items())
        for what, steps in {**m.SESSIONS, **{w: [m.takes(w)] for w in m.FREE}}.items():
            for n in range(options.rounds):
                run = f"memory-{limit}-{m.op(what)}-{n}".replace(".", "")
                host.replies[run] = [*map(js, [*steps, "6 * 7"]), "Ended."]
                code, out, _ = job(f"[[{run}]]", options.tools, ("--output, json", "--output, stream-json"), ("memory: 2Gi", f"memory: {limit}Mi"),
                                   ('cp /settings/* "$HOME/.jharness/"', 'cp /settings/* "$HOME/.jharness/"; mkdir "$HOME/.jharness/tools"; cp /settings/take.json /settings/node.json "$HOME/.jharness/tools/"; '
                                    'cat /sys/fs/cgroup/memory.oom.group'),
                                   ("  # A project that isn't trusted", files + "  # A project that isn't trusted"))
                group = [x for x in kubectl("logs", "job/jharness", "-c", "prepare", must=False).stdout.splitlines() if x.isdigit()]  # beside git's words
                events = {}
                for line in out.splitlines():
                    with contextlib.suppress(ValueError):
                        e = json.loads(line)
                        events.setdefault(e.get("type"), []).append(e)
                stopped = events.get("memory.stopped", [])
                ended = [e for e in stopped if e["what"] != "agent code"]
                ends = [e for e in events.get("process.completed", []) if f"this container may use {limit:,} MB of memory" in e.get("reason", "")]
                last = (events.get("loop.result") or [{}])[-1].get("status")
                held = code == 0 and len(ended) >= (len(m.BUILDS) if what == "one after another" else 1) and len(ends) >= len(ended) and last == "ok"
                if what in m.FREE:  # It depends on the machine, and decides nothing.
                    print(f"free {limit} MB, {what}: {'held' if held else 'the kernel ended the container' if code == 137 else (code, last)}", flush=True)
                else:
                    check(f"memory: {limit} MB, {what}: JHarness ends it at {', '.join(str(e['usedBytes'] >> 20) for e in stopped)} MB, and goes on", held, (code, stopped, events.get("process.completed"), out[-1500:]))
        check(f"memory: {limit} MB: one kill would end the whole container", group == ["1"], group)


def main():
    global options, host
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--image", required=True)
    a.add_argument("--tools", required=True)
    a.add_argument("--only", default="")
    a.add_argument("--old-kernel", action="store_true", help="leave hostUsers: false out of all examples, as the guide says for kernels before 6.3")
    a.add_argument("--rounds", type=int, default=1, help="of each build in the part memory")
    options = a.parse_args()
    parts = {"nodes": nodes, "job": jobs, "term": term, "workspace": workspace, "check": own, "memory": memory}
    if not any(options.only in name for name in parts):
        a.error("no part has that name")
    address = json.loads(kubectl("get", "nodes", "-o", "json"))["items"][0]["status"]["addresses"]
    with tempfile.TemporaryDirectory() as folder:
        project(folder)
        host = Host(folder)
        host.at = next(x["address"] for x in address if x["type"] == "InternalIP") + f":{host.server_address[1]}"
        kubectl("delete", "namespace", SPACE, "--ignore-not-found", "--timeout=120s", space="default")
        kubectl("apply", "-f", "-", text=json.dumps({"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": SPACE, "labels": {
            "pod-security.kubernetes.io/enforce": "restricted", "pod-security.kubernetes.io/enforce-version": "latest"}}}), space="default")
        kubectl("create", "secret", "generic", "jharness", f"--from-literal=anthropic={KEY}")
        try:
            for name, part in parts.items():
                if options.only in name:
                    part()
        finally:
            kubectl("delete", "namespace", SPACE, "--timeout=120s", space="default", must=False)
    print(f"pod-check: {checks - len(failures)} of {checks} held" + (f"; missed: {'; '.join(failures)}" if failures else ""))
    return 1 if failures or not checks else 0


if __name__ == "__main__":
    sys.exit(main())
