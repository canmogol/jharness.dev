#!/usr/bin/env python3
"""Keeps the model key out of reach of forks and pull requests (spec 214, D-252).

  live-eval-check.py [ROOT]

Checks the workflows under ROOT/.github/workflows (default: this checkout):
  1. Only live-eval.yml names ANTHROPIC_API_KEY, and only once: in the env of one step. live-eval.yml uses no other
     secret at all (no `secrets.`, `secrets[`, `toJSON(secrets)` or `secrets: inherit`) outside that line.
  2. No workflow reads secrets by a built name or all at once (`secrets[`, `toJSON(secrets)`), no job but that one
     names the live-eval environment, in any form, and no job calls a workflow other than a local one in
     .github/workflows, which is checked here too.
  3. live-eval.yml starts only on schedule, workflow_dispatch, or a push to release-* branches: never pull_request,
     pull_request_target, workflow_run or any other event, so code from a fork or a pull request never runs with it.
  4. The job holding the key runs in the live-eval environment and may only read the repository (contents: read,
     actions: read).
  5. That job starts only with a budget reservation made in the same run attempt, so "Re-run failed jobs", which keeps
     the reserve job's old outputs, can't use the key without one.

Secrets, their names and contexts are matched without regard to case, as GitHub reads them.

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
# The condition the key's job must have, and the reserve job's attempt output it compares: a re-run of failed jobs keeps
# the reserve job's old outputs, and would otherwise use the key with no money set aside for it.
RESERVED = "needs.reserve.outputs.start == 'true' && needs.reserve.outputs.attempt == github.run_attempt"
ATTEMPT = "${{ github.run_attempt }}"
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
    hits = [i for i, l in enumerate(lines) if KEY in l.upper()]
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
    return name, span


# Any way a workflow reads secrets by a built name, or all of them (review R2 of PR #352 added the last three).
WIDE = re.compile(r"secrets\s*\[|toJSON\s*\(\s*secrets|\bsecrets\s*\)|secrets\s*\.\s*\*"
                  r"|join\s*\(\s*secrets|\bsecrets\s*,", re.I)
EXPR = re.compile(r"\$\{\{(.*?)(?:\}\}|$)")
# Inside an expression, secrets may only be read as secrets.NAME.
NAMED = re.compile(r"\bsecrets\b(?!\s*\.\s*[A-Za-z_][A-Za-z0-9_-]*\b(?!\s*\*))", re.I)


def code(line):
    """A line without its comment (the workflows put no # inside strings)."""
    return line.split(" #")[0] if not line.lstrip().startswith("#") else ""


def wide(line):
    c = code(line)
    return bool(WIDE.search(c)) or any(NAMED.search(e) for e in EXPR.findall(c))


# ---------------------------------------------------------------- a strict reader of the workflows' YAML (review R2)

class Unreadable(Exception):
    pass


class Scalar:
    """A scalar as written: raw (without its comment) and the line it starts on."""

    def __init__(self, raw, line, block=False):
        self.raw, self.line, self.block = raw, line, block

    def plain(self):
        """The value of a plain or simply quoted scalar, or None for anything else (escapes, block or flow forms)."""
        r = self.raw
        if self.block or not r:
            return None
        if r[0] == "'" and r[-1] == "'" and len(r) >= 2:
            return r[1:-1].replace("''", "'")
        if r[0] == '"' and r[-1] == '"' and len(r) >= 2:
            return None if "\\" in r[1:-1] or '"' in r[1:-1] else r[1:-1]
        if r[0] in "[{&*!|>%@`\"'" or ": " in r or " #" in r:
            return None
        return r


KEY_RE = re.compile(r"""^("[^"\\]*"|'[^']*'|[^\s"'#?\-\[\]{},&*!|>%@`][^:]*?|-[^\s:][^:]*?)\s*:(?:\s+(.*))?$""")
BLOCK = re.compile(r"^[|>][-+0-9]*$")


def strip_comment(s):
    """s without a trailing comment, for quotes that open at a token's start."""
    q = None
    i = 0
    while i < len(s):
        c = s[i]
        if q:
            if q == '"' and c == "\\":
                i += 2
                continue
            if c == q:
                if q == "'" and s[i + 1:i + 2] == "'":
                    i += 2
                    continue
                q = None
        elif c in "\"'" and (i == 0 or s[i - 1] in " [{,:"):
            q = c
        elif c == "#" and (i == 0 or s[i - 1] in " \t"):
            return s[:i].rstrip()
        i += 1
    return s.rstrip()


def closed(v):
    """Whether a scalar's quotes and brackets are closed on what is read so far."""
    t = strip_comment(v)
    if t[:1] in "\"'":
        q = t[0]
        body = t[1:]
        if q == "'":
            body = body.replace("''", "")
        else:
            body = re.sub(r"\\.", "", body)
        return q in body
    if t[:1] in "[{":
        depth = 0
        for c in re.sub(r'"[^"]*"|\'[^\']*\'', "", t):
            depth += c in "[{"
            depth -= c in "]}"
        return depth <= 0
    return True


def read_yaml(text):
    """The workflow as nested dicts, lists and Scalars. Raises Unreadable for anything outside block mappings, block
    lists, one-line or continued scalars, block scalars and flow lists kept as text: anchors, aliases, tags, merge keys,
    complex keys, tabs, several documents and repeated keys."""
    lines = []
    for n, raw in enumerate(text.split("\n"), 1):
        body = raw.rstrip()
        if not body.strip():
            lines.append((n, -1, ""))
            continue
        ind = len(body) - len(body.lstrip(" "))
        if body[ind] == "\t":
            raise Unreadable("line %d: a tab in the indent" % n)
        lines.append((n, ind, body[ind:]))
    if lines and lines[0][2] == "---":
        lines[0] = (lines[0][0], -1, "")
    pos = [0]

    def skip():
        while pos[0] < len(lines) and (lines[pos[0]][1] < 0 or lines[pos[0]][2].startswith("#")):
            pos[0] += 1

    def peek():
        skip()
        return lines[pos[0]] if pos[0] < len(lines) else None

    def scalar_after(v, n, ind):
        """The scalar v that starts on line n of a node at indent ind, with its block or continuation lines."""
        if v[:1] in "&*!" or v.startswith("<<"):
            raise Unreadable("line %d: anchors, aliases and tags aren't read" % n)
        if BLOCK.match(v):
            while pos[0] < len(lines) and (lines[pos[0]][1] < 0 or lines[pos[0]][1] > ind):
                pos[0] += 1
            return Scalar(v, n, block=True)
        parts = [v]
        while True:
            nxt = peek()
            if nxt is None or nxt[1] <= ind:
                break
            parts.append(nxt[2])
            pos[0] += 1
        joined = strip_comment(" ".join(parts))
        if not closed(joined):
            raise Unreadable("line %d: a quote or bracket that doesn't close" % n)
        return Scalar(joined, n)

    def node(ind):
        first = peek()
        if first is None or first[1] < ind:
            return None
        if first[2] == "-" or first[2].startswith("- "):
            return seq(first[1])
        return mapping(first[1])

    def mapping(ind):
        out = {}
        while True:
            cur = peek()
            if cur is None or cur[1] < ind:
                return out
            n, ci, t = cur
            if ci > ind or t == "-" or t.startswith("- "):
                if ci == ind:
                    return out
                raise Unreadable("line %d: indented where no value can start" % n)
            m = KEY_RE.match(t)
            if not m:
                raise Unreadable("line %d: not a key: value line" % n)
            key = m.group(1)
            if key[:1] in "\"'":
                key = key[1:-1]
            if key == "<<":
                raise Unreadable("line %d: merge keys aren't read" % n)
            if key in out:
                raise Unreadable("line %d: %s repeated" % (n, key))
            pos[0] += 1
            v = strip_comment(m.group(2) or "")
            if v:
                out[key] = scalar_after(v, n, ci)
            else:
                nxt = peek()
                if nxt is not None and (nxt[1] > ci or (nxt[1] == ci and (nxt[2] == "-" or nxt[2].startswith("- ")))):
                    out[key] = node(nxt[1])
                else:
                    out[key] = None

    def seq(ind):
        out = []
        while True:
            cur = peek()
            if cur is None or cur[1] < ind:
                return out
            n, ci, t = cur
            if ci > ind:
                raise Unreadable("line %d: indented where no item can start" % n)
            if not (t == "-" or t.startswith("- ")):
                return out
            rest = t[1:].lstrip()
            if not rest:
                pos[0] += 1
                nxt = peek()
                out.append(node(nxt[1]) if nxt is not None and nxt[1] > ci else None)
                continue
            inner = ci + len(t) - len(rest)
            if KEY_RE.match(rest) and not rest.startswith(("'", '"')) or re.match(r"""^("[^"]*"|'[^']*')\s*:(\s|$)""", rest):
                lines[pos[0]] = (n, inner, rest)
                out.append(mapping(inner))
            else:
                pos[0] += 1
                out.append(scalar_after(strip_comment(rest), n, ci))

    doc = node(0)
    if peek() is not None:
        raise Unreadable("line %d: not read" % peek()[0])
    if not isinstance(doc, dict):
        raise Unreadable("not a mapping")
    return doc


def environment_of(value):
    """(name, problem) of a job's environment: name: or its scalar, written plainly, with no expression."""
    s = value
    if isinstance(value, dict):
        if set(value) - {"name", "url"}:
            return None, "an environment mapping with keys other than name and url"
        s = value.get("name")
    if not isinstance(s, Scalar):
        return None, "an environment that isn't a name, or a mapping with one"
    if "${{" in s.raw:
        return None, "an environment named by an expression (${{ }})"
    name = s.plain()
    if name is None or not re.fullmatch(r"[A-Za-z0-9_.\- ]+", name):
        return None, "an environment name that isn't written plainly: " + s.raw
    return name, None


def environments(name, text, problems, folder=None):
    """{job: (environment, line)} of a workflow, or None if it can't be read; problems for unreadable values."""
    try:
        doc = read_yaml(text)
    except Unreadable as e:
        problems.append("%s: can't be read, so its environments can't be checked (%s)" % (name, e))
        return None
    jobs = doc.get("jobs")
    if not isinstance(jobs, dict):
        problems.append("%s: jobs isn't a block mapping" % name)
        return None
    out = {}
    for job, body in jobs.items():
        if not isinstance(body, dict):
            problems.append("%s: job %s isn't a block mapping" % (name, job))
            continue
        if "uses" in body:
            # Review S2 of PR #352: a called workflow can name the environment where this check doesn't look. Only a
            # local one, in this folder, is allowed: it is a workflow file here, so it is checked like the rest.
            target = body["uses"].plain() if isinstance(body["uses"], Scalar) else None
            local = re.fullmatch(r"\./\.github/workflows/([A-Za-z0-9_.-]+\.ya?ml)", target or "")
            if not local or folder is None or not os.path.isfile(os.path.join(folder, local.group(1))):
                v = body["uses"]
                problems.append("%s:%d: job %s calls %s; only a workflow in .github/workflows, which this check reads, may be called"
                                % (name, v.line if isinstance(v, Scalar) else 0, job, v.raw if isinstance(v, Scalar) else "a workflow"))
        # A mapping names each secret it passes, on a line read like any other; `inherit`, however written, passes all.
        if "secrets" in body and not isinstance(body["secrets"], dict):
            problems.append("%s: job %s passes every secret on (secrets: inherit); name each one" % (name, job))
        if "environment" in body:
            env, why = environment_of(body["environment"])
            v = body["environment"]
            line = v.line if isinstance(v, Scalar) else (v.get("name").line if isinstance(v, dict) and isinstance(v.get("name"), Scalar) else 0)
            if why:
                problems.append("%s:%d: job %s has %s" % (name, line, job, why))
            else:
                out[job] = (env, line)
    return out


def check_others(name, lines, problems, folder=None):
    for i, l in enumerate(lines):
        c = code(l)
        if KEY in c.upper():
            problems.append("%s:%d: names %s; only %s may hold it" % (name, i + 1, KEY, FILE))
        if wide(l):
            problems.append("%s:%d: reads secrets by a built name or all at once" % (name, i + 1))
        if "environment" in c and "live-eval" in c.lower():
            problems.append("%s:%d: uses the live-eval environment; only %s's eval job may" % (name, i + 1, FILE))
    envs = environments(name, "\n".join(lines), problems, folder) or {}
    for job, (env, line) in envs.items():
        if env.strip().lower() == "live-eval":
            problems.append("%s:%d: job %s uses the live-eval environment; only %s's eval job may" % (name, line, job, FILE))


def check_reserved(job, text, problems):
    """The key's job starts only with a reservation of its own run attempt. text must be readable by read_yaml()."""
    jobs = read_yaml(text)["jobs"]
    raw = lambda v: v.raw if isinstance(v, Scalar) else None
    if raw(jobs[job].get("if")) != RESERVED:
        problems.append("%s: job %s must start only if: %s (a reservation of the same run attempt)" % (FILE, job, RESERVED))
    if "reserve" not in re.findall(r"[\w-]+", raw(jobs[job].get("needs")) or ""):
        problems.append("%s: job %s must need the reserve job, whose attempt it compares" % (FILE, job))
    reserve = jobs.get("reserve")
    outputs = reserve.get("outputs") if isinstance(reserve, dict) else None
    if not isinstance(outputs, dict) or raw(outputs.get("attempt")) != ATTEMPT:
        problems.append("%s: the reserve job's attempt output must be %s" % (FILE, ATTEMPT))


def check(root):
    problems = []
    folder = os.path.join(root, ".github", "workflows")
    for name in sorted(os.listdir(folder)):
        if not name.endswith((".yml", ".yaml")) or name == FILE:
            continue
        with open(os.path.join(folder, name), encoding="utf-8") as f:
            check_others(name, f.read().split("\n"), problems, folder)
    path = os.path.join(folder, FILE)
    if not os.path.isfile(path):
        problems.append(FILE + ": missing")
        return problems
    with open(path, encoding="utf-8") as f:
        lines = f.read().split("\n")
    for bad in ("pull_request", "workflow_run", "pull_request_target", "issue_comment"):
        if any(re.search(r"\b%s\b" % bad, code(l)) for l in lines):
            problems.append(FILE + ": mentions %s outside a comment" % bad)
    secret_lines = [i for i, l in enumerate(lines) if re.search(r"\bsecrets\b", code(l), re.I)]
    key_lines = [i for i, l in enumerate(lines) if KEY in code(l).upper()]
    for i in secret_lines:
        if i not in key_lines or wide(lines[i]):
            problems.append("%s:%d: uses a secret other than the key's one line" % (FILE, i + 1))
    envs = environments(FILE, "\n".join(lines), problems, folder)
    check_triggers(lines, problems)
    job = check_job(lines, problems)
    if job is not None and envs is not None:
        name, _ = job
        if name in envs:
            check_reserved(name, "\n".join(lines), problems)
        if envs.get(name, ("", 0))[0] != "live-eval":
            problems.append(FILE + ": job %s holds the key outside the live-eval environment" % name)
        for other, (env, line) in sorted(envs.items()):
            if other != name and env.strip().lower() == "live-eval":
                problems.append("%s:%d: job %s names the live-eval environment; only the job that holds the key may" % (FILE, line, other))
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
