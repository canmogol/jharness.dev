#!/usr/bin/env python3
"""The demo video's checks (spec 208, D-237), run by scripts/demo/make.sh; their own cases are in demo-test.py.

  check.py end LOG ORIGINAL PROJECT   a take's end check, from its session log and the project copy
  check.py size MEDIA_DIR [TAKE...]  the size limits of website/media/demo-{tui,web}.* (both takes by default)
  check.py secret PATH...             no API key in the files or folders given

`end` passes when the session log shows the edit's question answered yes, a file changed, the test passing (npm exiting
0) after the last change, then the undo restoring the files; when the project's files are back as ORIGINAL has them;
when no reply carries stray tool markup; and when the log holds no API key. Each failure is printed as a reason.
`size` fails above 1.5 MB for a take's WebM and MP4 together or 60 KB for its poster, naming the setting to lower.
"""
import json
import os
import re
import sys

TAKES = ["tui", "web"]
VIDEO_LIMIT = 1_500_000
POSTER_LIMIT = 60_000
WRITES = {"editFile", "writeFile"}
KEY = re.compile(r"sk-ant-[A-Za-z0-9_-]{8,}")
MARKUP = re.compile(r"</?(invoke|function_calls|parameter|antml:[a-z_]+)\b")


def events(log):
    out = []
    with open(log, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    pass
    return out


def files_of(root):
    found = {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in (".git", ".jharness", "node_modules")]
        for name in filenames:
            p = os.path.join(dirpath, name)
            with open(p, "rb") as f:
                found[os.path.relpath(p, root)] = f.read()
    return found


def end_problems(log, original, project):
    """Why a take's end is wrong, or [] when it is right."""
    out = []
    try:
        with open(log, encoding="utf-8") as f:
            raw = f.read()
    except OSError as e:
        return [f"no session log: {e}"]
    if KEY.search(raw):
        out.append("the session log holds an API key")
    evs = events(log)
    asked = [i for i, e in enumerate(evs) if e.get("type") == "permission.asked" and e.get("api") in WRITES]
    yes = [i for i, e in enumerate(evs) if e.get("type") == "permission.decided" and e.get("api") in WRITES
           and e.get("allowed") is True and e.get("reason") == "approved by the user"]
    if not asked:
        out.append("no question for the edit")
    elif not yes:
        out.append("the edit's question wasn't answered yes")
    changed = [i for i, e in enumerate(evs) if e.get("type") == "file.changed"]
    if not changed:
        out.append("no file changed")
    passed = [i for i, e in enumerate(evs) if e.get("type") == "process.completed" and e.get("executable") == "npm"
              and e.get("exitCode") == 0]
    if changed and not [i for i in passed if i > changed[-1]]:
        out.append("the test didn't pass after the last edit")
    restored = [i for i, e in enumerate(evs) if e.get("type") == "checkpoint.restored" and e.get("files")]
    if not restored:
        out.append("no undo restored the files")
    elif changed and restored[-1] < changed[-1]:
        out.append("a file changed after the undo")
    for e in evs:
        if e.get("type") == "model.completed" and MARKUP.search(e.get("text") or ""):
            out.append("a reply carries stray tool markup")
            break
    want, have = files_of(original), files_of(project)
    for name in sorted(set(want) | set(have)):
        if want.get(name) != have.get(name):
            out.append(f"{name} isn't back as it was after the undo")
    return out


def size_problems(media, takes=None):
    out = []
    for take in takes or TAKES:
        videos = [os.path.join(media, f"demo-{take}.{ext}") for ext in ("webm", "mp4")]
        poster = os.path.join(media, f"demo-{take}.webp")
        missing = [p for p in videos + [poster] if not os.path.isfile(p)]
        if missing:
            out.append("missing: " + ", ".join(os.path.basename(p) for p in missing))
            continue
        total = sum(os.path.getsize(p) for p in videos)
        if total > VIDEO_LIMIT:
            out.append(f"demo-{take}.webm and .mp4 are {total} bytes together, over {VIDEO_LIMIT}: raise DEMO_CRF "
                       "(a higher CRF is smaller) or lower DEMO_FPS")
        size = os.path.getsize(poster)
        if size > POSTER_LIMIT:
            out.append(f"demo-{take}.webp is {size} bytes, over {POSTER_LIMIT}: lower DEMO_POSTER_QUALITY")
    return out


def secret_problems(paths):
    out = []
    for top in paths:
        walk = [(os.path.dirname(top), [], [os.path.basename(top)])] if os.path.isfile(top) else os.walk(top)
        for dirpath, _, filenames in walk:
            for name in filenames:
                p = os.path.join(dirpath, name)
                try:
                    with open(p, "rb") as f:
                        data = f.read()
                except OSError:
                    continue
                if KEY.search(data.decode("latin-1")):
                    out.append(f"{p} holds an API key")
    return out


def main(argv):
    if len(argv) >= 2 and argv[1] == "end" and len(argv) == 5:
        problems = end_problems(argv[2], argv[3], argv[4])
    elif len(argv) >= 3 and argv[1] == "size" and set(argv[3:]) <= set(TAKES):
        problems = size_problems(argv[2], argv[3:])
    elif len(argv) >= 3 and argv[1] == "secret":
        problems = secret_problems(argv[2:])
    else:
        print("usage: check.py end LOG ORIGINAL PROJECT | size MEDIA_DIR [tui|web]... | secret PATH...", file=sys.stderr)
        return 2
    for p in problems:
        print(p)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
