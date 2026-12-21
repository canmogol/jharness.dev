#!/usr/bin/env python3
"""Keeps the model key out of reach of forks and pull requests (spec 214, D-252).

  live-eval-check.py [ROOT]

Checks the workflows under ROOT/.github/workflows (default: this checkout):
  1. Only live-eval.yml names ANTHROPIC_API_KEY, and only once: in the env of one step. live-eval.yml uses no other
     secret at all (no `secrets.`, `secrets[`, `toJSON(secrets)` or `secrets: inherit`) outside that line.
  2. No workflow reads secrets by a built name or all at once (`secrets[`, `toJSON(secrets)`), and no job but that one
     names the live-eval environment.
  3. live-eval.yml starts only on schedule, workflow_dispatch, or a push to release-* branches: never pull_request,
     pull_request_target, workflow_run or any other event, so code from a fork or a pull request never runs with it.
  4. The job holding the key runs in the live-eval environment and may only read the repository (contents: read,
     actions: read).

This guards against honest mistakes. The control that holds against a hostile edit is the environment's branch rule
(only master and release-* may use live-eval), which a pull request can't change. Reads the small subset of YAML the
workflows use (block mappings and lists, one key per line), and fails on what it can't read rather than guess. Exits 1
with one line per problem.
"""
import os
import re
import sys

KEY = "ANTHROPIC_API_KEY"
FILE = "live-eval.yml"
TRIGGERS = {"schedule", "workflow_dispatch", "push"}


def blocks(lines, start, indent):
    """(key, value, line index) of each mapping entry at exactly this indent, from start until the block ends."""
    i = start
    while i < len(lines):
        raw = lines[i]
        if not raw.strip() or raw.lstrip().startswith("#"):
            i += 1
            continue
        ind = len(raw) - len(raw.lstrip(" "))
        if ind < indent:
            return
        if ind == indent:
            m = re.match(r"^\s*([A-Za-z0-9_.\-\"']+):(?:\s+(.*))?$", raw)
            if m:
                yield m.group(1).strip("\"'"), (m.group(2) or "").split(" #")[0].strip(), i
        i += 1


def child_indent(lines, i):
    """The indent of the first content line after line i, or -1."""
    for raw in lines[i + 1:]:
        if raw.strip() and not raw.lstrip().startswith("#"):
            return len(raw) - len(raw.lstrip(" "))
    return -1


def block_end(lines, i):
    """The index after the block that line i opens."""
    ind = len(lines[i]) - len(lines[i].lstrip(" "))
    j = i + 1
    while j < len(lines):
        raw = lines[j]
        if raw.strip() and not raw.lstrip().startswith("#") and len(raw) - len(raw.lstrip(" ")) <= ind:
            break
        j += 1
    return j


def check_triggers(lines, problems):
    top = {k: (v, i) for k, v, i in blocks(lines, 0, 0)}
    on = top.get("on") or top.get("true")
    if on is None:
        problems.append(FILE + ": no top-level on:")
        return
    value, i = on
    if value:
        problems.append(FILE + ": on: must be a block of triggers, not " + value)
        return
    ind = child_indent(lines, i)
    for k, v, j in blocks(lines, i + 1, ind):
        if k not in TRIGGERS:
            problems.append(FILE + ": the trigger %s may run code that isn't the repository's own; only %s" % (k, ", ".join(sorted(TRIGGERS))))
        if k == "push":
            cind = child_indent(lines, j)
            keys = {kk: (vv, jj) for kk, vv, jj in blocks(lines, j + 1, cind)} if cind > len(lines[j]) - len(lines[j].lstrip(" ")) else {}
            if set(keys) != {"branches"}:
                problems.append(FILE + ": push must list only branches")
                continue
            bv, bj = keys["branches"]
            branches = re.findall(r"[\"']?([^\"',\[\]\s]+)[\"']?", bv) if bv else [
                l.strip()[1:].strip().strip("\"'") for l in lines[bj + 1:block_end(lines, bj)] if l.strip().startswith("-")]
            if not branches or any(not b.startswith("release-") for b in branches):
                problems.append(FILE + ": push may only be on release-* branches, not " + ", ".join(branches or ["none"]))


def check_job(lines, problems):
    hits = [i for i, l in enumerate(lines) if KEY in l]
    if len(hits) != 1:
        problems.append(FILE + ": names %s %d times; it must be once, in one step's env" % (KEY, len(hits)))
        return
    h = hits[0]
    if not re.match(r"^\s*%s:\s*\$\{\{\s*secrets\.%s\s*\}\}\s*$" % (KEY, KEY), lines[h]):
        problems.append(FILE + ": %s must be set as %s: ${{ secrets.%s }}" % (KEY, KEY, KEY))
    top = {k: (v, i) for k, v, i in blocks(lines, 0, 0)}
    if "jobs" not in top:
        problems.append(FILE + ": no jobs")
        return
    _, ji = top["jobs"]
    jind = child_indent(lines, ji)
    job = None
    for k, v, i in blocks(lines, ji + 1, jind):
        if i < h < block_end(lines, i):
            job = (k, i)
    if job is None:
        problems.append(FILE + ": %s is outside every job" % KEY)
        return
    name, i = job
    span = (i, block_end(lines, i))
    kind = child_indent(lines, i)
    keys = {k: (v, j) for k, v, j in blocks(lines, i + 1, kind)}
    env = keys.get("environment", ("", 0))[0].strip("\"'")
    if env != "live-eval":
        problems.append(FILE + ": job %s holds the key outside the live-eval environment" % name)
    if "permissions" not in keys:
        problems.append(FILE + ": job %s holds the key without its own permissions" % name)
    else:
        pv, pj = keys["permissions"]
        if pv:
            problems.append(FILE + ": job %s's permissions must be listed one by one, not %s" % (name, pv))
        else:
            perms = {k: v for k, v, _ in blocks(lines, pj + 1, child_indent(lines, pj))}
            extra = {k: v for k, v in perms.items() if not (k in ("contents", "actions") and v == "read")}
            if extra or perms.get("contents") != "read":
                problems.append(FILE + ": job %s may only read (contents: read, actions: read), not %s" % (
                    name, ", ".join("%s: %s" % kv for kv in sorted(extra.items())) or "without contents: read"))
    # The key belongs to one step: the env block it sits in must be a step's, not the job's.
    steps = keys.get("steps")
    if steps is None or not (steps[1] < h):
        problems.append(FILE + ": %s must be in a step's env, not the job's" % KEY)
    return span


ENV_LINE = re.compile(r"^\s*environment:\s*[\"']?live-eval[\"']?\s*(#.*)?$")
# Any way a workflow reads secrets by a built name, or all of them.
WIDE = re.compile(r"secrets\s*\[|toJSON\s*\(\s*secrets|secrets\s*:\s*inherit|\bsecrets\s*\)")


def code(line):
    """A line without its comment (the workflows put no # inside strings)."""
    return line.split(" #")[0] if not line.lstrip().startswith("#") else ""


def check_others(name, lines, problems):
    for i, l in enumerate(lines):
        c = code(l)
        if KEY in c:
            problems.append("%s:%d: names %s; only %s may hold it" % (name, i + 1, KEY, FILE))
        if WIDE.search(c):
            problems.append("%s:%d: reads secrets by a built name or all at once" % (name, i + 1))
        if ENV_LINE.match(c) or ("environment" in c and "live-eval" in c):
            problems.append("%s:%d: uses the live-eval environment; only %s's eval job may" % (name, i + 1, FILE))


def check(root):
    problems = []
    folder = os.path.join(root, ".github", "workflows")
    for name in sorted(os.listdir(folder)):
        if not name.endswith((".yml", ".yaml")) or name == FILE:
            continue
        with open(os.path.join(folder, name), encoding="utf-8") as f:
            check_others(name, f.read().split("\n"), problems)
    path = os.path.join(folder, FILE)
    if not os.path.isfile(path):
        problems.append(FILE + ": missing")
        return problems
    with open(path, encoding="utf-8") as f:
        lines = f.read().split("\n")
    for bad in ("pull_request", "workflow_run", "pull_request_target", "issue_comment"):
        if any(re.search(r"\b%s\b" % bad, code(l)) for l in lines):
            problems.append(FILE + ": mentions %s outside a comment" % bad)
    secret_lines = [i for i, l in enumerate(lines) if re.search(r"\bsecrets\b", code(l))]
    key_lines = [i for i, l in enumerate(lines) if KEY in code(l)]
    for i in secret_lines:
        if i not in key_lines or WIDE.search(code(lines[i])):
            problems.append("%s:%d: uses a secret other than the key's one line" % (FILE, i + 1))
    envs = [i for i, l in enumerate(lines) if "environment" in code(l) and "live-eval" in code(l)]
    check_triggers(lines, problems)
    job = check_job(lines, problems)
    if job is not None:
        start, end = job
        for i in envs:
            if not (start < i < end) or not ENV_LINE.match(code(lines[i])):
                problems.append("%s:%d: names the live-eval environment outside the job that holds the key" % (FILE, i + 1))
    return problems


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    root = argv[0] if argv else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    problems = check(root)
    for p in problems:
        print("live-eval-check: " + p)
    if not problems:
        print("live-eval-check: ok")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
