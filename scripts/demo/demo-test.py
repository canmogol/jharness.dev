#!/usr/bin/env python3
"""Cases for the demo video's scripts (spec 208): the clean setting clean-env.sh builds, check.py's end, size and
secret checks, and make.sh stopping at once without the key or a tool. Records nothing and calls no model. Run by the
lint job: `python3 -I scripts/demo/demo-test.py`."""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
CHECK = os.path.join(HERE, "check.py")
# Built in two parts, so this file never looks like it holds a key.
FAKE_KEY = "sk-" + "ant-api03-" + "x" * 24
KEPT = {"HOME", "USER", "LOGNAME", "PATH", "TERM", "COLORTERM", "LANG", "TMPDIR", "PS1", "HOSTNAME", "SHELL",
        "ANTHROPIC_API_KEY", "JHARNESS", "JAVA_HOME", "PWD", "SHLVL", "_", "OLDPWD"}


def run(cmd, env=None, cwd=None):
    return subprocess.run(cmd, env=env, cwd=cwd, capture_output=True, text=True, check=False)


class CleanEnvTest(unittest.TestCase):
    """AC-03: the setting the takes run in shows no real user, home, machine or setting; the key only in its variable."""

    def env_of(self, root, extra=None):
        env = {"HOME": "/home/someone", "USER": "someone", "LOGNAME": "someone", "HOSTNAME": "box.example.org",
               "PATH": "/usr/bin:/bin", "SSH_AUTH_SOCK": "/home/someone/.ssh/agent", "GH_TOKEN": "secret-token",
               "XDG_CONFIG_HOME": "/home/someone/.config", "PS1": "someone@box:~$ ", "ANTHROPIC_API_KEY": FAKE_KEY,
               "DEMO_ROOT": root}
        env.update(extra or {})
        p = run([os.path.join(HERE, "clean-env.sh"), "env"], env=env)
        self.assertEqual(p.returncode, 0, p.stderr)
        return dict(line.split("=", 1) for line in p.stdout.splitlines() if "=" in line)

    def test_an_exported_bash_function_is_dropped(self):
        with tempfile.TemporaryDirectory() as root:
            p = run([os.path.join(HERE, "clean-env.sh"), "env"],
                    env={"PATH": "/usr/bin:/bin", "HOME": "/home/someone", "DEMO_ROOT": root,
                         "BASH_FUNC_hi%%": "() {  echo /home/someone/secret\n}"})
            self.assertEqual(p.returncode, 0, p.stderr)
            self.assertNotIn("BASH_FUNC", p.stdout)
            self.assertNotIn("/home/someone", p.stdout)

    def test_only_the_clean_variables_are_kept(self):
        with tempfile.TemporaryDirectory() as root:
            got = self.env_of(root)
            self.assertLessEqual(set(got), KEPT, got)
            self.assertEqual(got["HOME"], os.path.join(root, "demo"))
            self.assertEqual(got["USER"], "demo")
            self.assertEqual(got["LOGNAME"], "demo")
            self.assertEqual(got["HOSTNAME"], "demo")
            self.assertEqual(got["PS1"], "$ ")
            self.assertEqual(got["TMPDIR"], os.path.join(root, "tmp"))
            self.assertTrue(os.path.isdir(os.path.join(root, "demo")))

    def test_no_real_name_home_or_machine_leaks(self):
        with tempfile.TemporaryDirectory() as root:
            got = self.env_of(root)
            for name, value in got.items():
                for real in ("someone", "box.example", "secret-token", ".ssh", ".config"):
                    self.assertNotIn(real, value, f"{name}={value}")

    def test_the_key_is_kept_only_in_its_variable(self):
        with tempfile.TemporaryDirectory() as root:
            got = self.env_of(root)
            self.assertEqual(got["ANTHROPIC_API_KEY"], FAKE_KEY)
            self.assertEqual([n for n, v in got.items() if FAKE_KEY in v], ["ANTHROPIC_API_KEY"])

    def test_jharness_runs_with_the_fresh_home(self):
        """The binary ignores HOME, so every start in the clean setting must name the home folder itself."""
        with tempfile.TemporaryDirectory(prefix="demo root ") as root:
            real = os.path.join(root, "real jharness")
            with open(real, "w", encoding="utf-8") as f:
                f.write("#!/bin/sh\nprintf '%s\\n' \"$@\"\n")
            os.chmod(real, 0o755)
            # As the takes start it, and as make.sh's cost line does, with the binary's own path.
            for start in (["sh", "-c", 'exec "$JHARNESS" "$@"', "sh"], [real]):
                p = run([os.path.join(HERE, "clean-env.sh"), *start, "usage", "--json", "a b"],
                        env={"PATH": "/usr/bin:/bin", "HOME": "/home/someone", "DEMO_ROOT": root, "JHARNESS": real})
                self.assertEqual(p.returncode, 0, p.stderr)
                self.assertEqual(p.stdout.splitlines(), ["--home", os.path.join(root, "demo"), "usage", "--json", "a b"])

    def test_the_default_root_is_neutral(self):
        with open(os.path.join(HERE, "clean-env.sh"), encoding="utf-8") as f:
            self.assertIn("root=${DEMO_ROOT:-/tmp/jharness-demo}", f.read())

    def test_the_takes_never_type_or_pass_the_key(self):
        for name in ("tui.tape", "web.mjs", "make.sh", "clean-env.sh"):
            with open(os.path.join(HERE, name), encoding="utf-8") as f:
                text = f.read()
            self.assertNotRegex(text, r"sk-ant-[A-Za-z0-9]")
            if name == "tui.tape":
                typed = [line for line in text.splitlines() if line.startswith("Type")]
                self.assertFalse([t for t in typed if "ANTHROPIC" in t or "KEY" in t.upper()], typed)
            if name == "web.mjs":
                self.assertNotIn("ANTHROPIC_API_KEY", text)


def ev(event_type, **fields):
    return dict({"type": event_type, "agent": "main", "turn": 1}, **fields)


GOOD = [
    ev("session.started"),
    ev("model.completed", text="```js\napi.readFile('cart.js')\n```"),
    ev("permission.asked", api="editFile", kind="write", summary="edit cart.js"),
    ev("permission.decided", api="editFile", allowed=True, reason="approved by the user"),
    ev("file.changed", path="cart.js"),
    ev("process.completed", executable="npm", exitCode=0),
    ev("model.completed", text="Fixed: both tests pass."),
    ev("turn.completed"),
    ev("checkpoint.restored", files=["cart.js"], turns=[1]),
]


class EndCheckTest(unittest.TestCase):
    """AC-04: a take is kept only when its end is right."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.original = os.path.join(self.dir, "original")
        self.project = os.path.join(self.dir, "project")
        for d in (self.original, self.project):
            os.makedirs(os.path.join(d, "test"))
            with open(os.path.join(d, "cart.js"), "w") as f:
                f.write("sum += item.price;\n")
            with open(os.path.join(d, "test", "cart.test.js"), "w") as f:
                f.write("test\n")
        os.makedirs(os.path.join(self.project, ".git"))
        with open(os.path.join(self.project, ".git", "HEAD"), "w") as f:
            f.write("ref: refs/heads/main\n")

    def tearDown(self):
        shutil.rmtree(self.dir)

    def check(self, events, raw_extra=""):
        log = os.path.join(self.dir, "s.jsonl")
        with open(log, "w") as f:
            f.write("".join(json.dumps(e) + "\n" for e in events) + raw_extra)
        return run([sys.executable, "-I", CHECK, "end", log, self.original, self.project])

    def fails(self, events, reason, raw_extra=""):
        p = self.check(events, raw_extra)
        self.assertEqual(p.returncode, 1, p.stdout)
        self.assertIn(reason, p.stdout)

    def test_a_good_take_passes(self):
        p = self.check(GOOD)
        self.assertEqual(p.returncode, 0, p.stdout)

    def test_a_write_file_edit_passes_too(self):
        events = [dict(e, api="writeFile") if e.get("api") == "editFile" else e for e in GOOD]
        self.assertEqual(self.check(events).returncode, 0)

    def test_no_question_fails(self):
        self.fails([e for e in GOOD if e["type"] != "permission.asked"], "no question for the edit")

    def test_a_question_not_answered_yes_fails(self):
        events = [dict(e, allowed=False, reason="denied by the user") if e["type"] == "permission.decided" else e
                  for e in GOOD]
        self.fails(events, "the edit's question wasn't answered yes")

    def test_no_change_fails(self):
        self.fails([e for e in GOOD if e["type"] != "file.changed"], "no file changed")

    def test_a_failing_test_fails(self):
        events = [dict(e, exitCode=1) if e["type"] == "process.completed" else e for e in GOOD]
        self.fails(events, "the test didn't pass after the last edit")

    def test_a_pass_before_the_last_edit_fails(self):
        events = GOOD[:4] + [GOOD[5], GOOD[4]] + GOOD[6:]
        self.fails(events, "the test didn't pass after the last edit")

    def test_no_undo_fails(self):
        self.fails([e for e in GOOD if e["type"] != "checkpoint.restored"], "no undo restored the files")

    def test_a_file_not_back_fails(self):
        with open(os.path.join(self.project, "cart.js"), "w") as f:
            f.write("sum += item.price * item.qty;\n")
        self.fails(GOOD, "cart.js isn't back as it was after the undo")

    def test_a_new_file_left_behind_fails(self):
        with open(os.path.join(self.project, "notes.md"), "w") as f:
            f.write("x\n")
        self.fails(GOOD, "notes.md isn't back as it was after the undo")

    def test_stray_tool_markup_in_a_reply_fails(self):
        events = GOOD[:1] + [ev("model.completed", text='<invoke name="js">\napi.readFile("cart.js")\n</invoke>')] + GOOD[2:]
        self.fails(events, "a reply carries stray tool markup")

    def test_a_key_in_the_log_fails(self):
        self.fails(GOOD, "the session log holds an API key", raw_extra=json.dumps({"type": "x", "v": FAKE_KEY}) + "\n")

    def test_a_missing_log_fails(self):
        p = run([sys.executable, "-I", CHECK, "end", os.path.join(self.dir, "none.jsonl"), self.original, self.project])
        self.assertEqual(p.returncode, 1)
        self.assertIn("no session log", p.stdout)


class SizeCheckTest(unittest.TestCase):
    """AC-05: the videos stay within their limits, and the message says what to lower."""

    def media(self, sizes):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        for name, size in sizes.items():
            with open(os.path.join(d, name), "wb") as f:
                f.write(b"0" * size)
        return d

    def full(self, over=None):
        sizes = {f"demo-{t}.{e}": 1000 for t in ("tui", "web") for e in ("webm", "mp4", "webp")}
        sizes.update(over or {})
        return sizes

    def size(self, d, *takes):
        return run([sys.executable, "-I", CHECK, "size", d, *takes])

    def test_within_the_limits_passes(self):
        self.assertEqual(self.size(self.media(self.full({"demo-tui.webm": 800_000, "demo-tui.mp4": 700_000}))).returncode, 0)

    def test_videos_over_the_limit_fail_naming_the_setting(self):
        p = self.size(self.media(self.full({"demo-web.webm": 800_000, "demo-web.mp4": 700_001})))
        self.assertEqual(p.returncode, 1)
        self.assertIn("demo-web.webm and .mp4 are 1500001 bytes together", p.stdout)
        self.assertIn("DEMO_CRF", p.stdout)

    def test_a_poster_over_the_limit_fails_naming_the_setting(self):
        p = self.size(self.media(self.full({"demo-tui.webp": 60_001})))
        self.assertEqual(p.returncode, 1)
        self.assertIn("DEMO_POSTER_QUALITY", p.stdout)

    def test_a_missing_file_fails(self):
        sizes = self.full()
        del sizes["demo-web.mp4"]
        p = self.size(self.media(sizes))
        self.assertEqual(p.returncode, 1)
        self.assertIn("missing: demo-web.mp4", p.stdout)

    def test_one_take_checks_only_its_files(self):
        sizes = {f"demo-tui.{e}": 1000 for e in ("webm", "mp4", "webp")}
        self.assertEqual(self.size(self.media(sizes), "tui").returncode, 0)
        self.assertEqual(self.size(self.media(sizes)).returncode, 1)

    def test_secret_finds_a_key(self):
        d = self.media({})
        with open(os.path.join(d, "out.log"), "w") as f:
            f.write("key " + FAKE_KEY + "\n")
        p = run([sys.executable, "-I", CHECK, "secret", d])
        self.assertEqual(p.returncode, 1)
        self.assertIn("out.log holds an API key", p.stdout)
        self.assertNotIn(FAKE_KEY, p.stdout)


class MakeStopsTest(unittest.TestCase):
    """AC-01: without the key or a tool, make.sh stops at once, naming what is missing and how to get it."""

    def bin_with(self, names):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        for name in names:
            found = shutil.which(name)
            if found:
                os.symlink(found, os.path.join(d, name))
        fake = os.path.join(d, "jharness")
        with open(fake, "w") as f:
            f.write("#!/bin/sh\nexit 0\n")
        os.chmod(fake, 0o755)
        return d

    def make(self, env):
        return run(["/bin/bash", os.path.join(HERE, "make.sh")], env=env)

    def test_no_key_stops_at_once(self):
        p = self.make({"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": tempfile.gettempdir()})
        self.assertEqual(p.returncode, 1)
        self.assertIn("ANTHROPIC_API_KEY isn't set", p.stderr)
        self.assertNotIn("take tui", p.stdout)

    def test_missing_tools_are_named_with_how_to_get_them(self):
        d = self.bin_with(["dirname", "python3", "uname", "cut", "head", "awk"])
        p = self.make({"PATH": d, "HOME": tempfile.gettempdir(), "ANTHROPIC_API_KEY": FAKE_KEY})
        self.assertEqual(p.returncode, 1)
        for tool in ("ffmpeg", "ttyd", "tmux", "Node"):
            self.assertRegex(p.stderr, r"missing: .*" + re.escape(tool), p.stderr)
        self.assertIn("apt install ffmpeg", p.stderr)
        self.assertNotIn(FAKE_KEY, p.stdout + p.stderr)
        self.assertNotIn("take tui", p.stdout)

    def test_an_unknown_take_stops(self):
        p = run(["/bin/bash", os.path.join(HERE, "make.sh"), "gif"], env={"PATH": os.environ.get("PATH", ""),
                                                                      "HOME": tempfile.gettempdir()})
        self.assertEqual(p.returncode, 1)
        self.assertIn("unknown take gif", p.stderr)


class ToolsTest(unittest.TestCase):
    """AC-06: VHS is pinned by version and SHA-256 for each platform; nothing else is downloaded."""

    def test_vhs_is_pinned_for_each_platform(self):
        for platform in ("Linux_x86_64", "Linux_arm64", "Darwin_arm64"):
            p = run(["bash", "-c", '. "$1"; vhs_sha256 "$2"', "sh", os.path.join(HERE, "tools.sh"), platform])
            self.assertEqual(p.returncode, 0)
            self.assertRegex(p.stdout.strip(), r"^[0-9a-f]{64}$")
        p = run(["bash", "-c", '. "$1"; vhs_sha256 Windows_x86_64', "sh", os.path.join(HERE, "tools.sh")])
        self.assertNotEqual(p.returncode, 0)

    def test_only_vhs_is_downloaded(self):
        for name in ("tools.sh", "make.sh", "clean-env.sh", "web.mjs"):
            with open(os.path.join(HERE, name), encoding="utf-8") as f:
                urls = re.findall(r"https://\S+/releases/download/\S+", f.read())
            self.assertTrue(all("charmbracelet/vhs" in u for u in urls), urls)
        with open(os.path.join(HERE, "tools.sh"), encoding="utf-8") as f:
            text = f.read()
        self.assertIn("VHS_VERSION=2.0.1", text)
        self.assertEqual(text.count("curl -fsSL"), 1)


if __name__ == "__main__":
    unittest.main()
