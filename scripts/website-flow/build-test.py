#!/usr/bin/env python3
"""Cases of build.py (spec 266), which makes the data of jharness.dev's page "JHarness message flow": what it refuses, and that a request comes out
of the recording as it went in. Nothing is recorded. Run by the lint job: `python3 -I scripts/website-flow/build-test.py`."""
import hashlib
import importlib.util
import json
import os
import re
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))


def script(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


build, model = script("build"), script("model")


class BuildTest(unittest.TestCase):
    def test_what_is_private_is_found(self):
        with mock.patch.object(build.getpass, "getuser", return_value="annette"), mock.patch.object(build.socket, "gethostname", return_value="kitchen-pc"):
            for text in ("/home/annette/x", "by annette today", "kitchen-pc", "ann@mail.example.org", "sk-ant-api03-abcdef", "ghp_" + "a1" * 10):
                self.assertTrue(build.private(f'{{"a":"{text}"}}'), text)
            self.assertEqual(build.private('{"a":"/home/you/shop, you@example.com, 127.0.0.1"}'), [])

    def test_what_is_private_is_found_wherever_it_begins(self):
        with mock.patch.object(build.getpass, "getuser", return_value="annette"), mock.patch.object(build.socket, "gethostname", return_value="kitchen-pc"):
            for value in ("annette", "kitchen-pc", "/home/annette", "ann@mail.example.org", "sk-ant-api03-abcdef", "ghp_" + "a1" * 10, "203.1.113.77"):
                for before in (" ", "\n", "\t", '"', "\x1b[1m"):
                    text = f"x{before}{value}\ny"
                    for held in (text, json.dumps({"output": text}), json.dumps({"event": json.dumps({"output": text})})):
                        self.assertTrue(build.private(json.dumps({"strings": [held]})), held)

    def test_a_short_user_name_counts_where_a_user_is_meant(self):
        with mock.patch.object(build.getpass, "getuser", return_value="dev"), mock.patch.object(build.socket, "gethostname", return_value="kitchen-pc"):
            self.assertEqual(build.private("npm run dev, /dev/null, jharness.dev"), [])
            for text in ("home-dev-src-shop-3e51860", "dev@10.0.0.1", "~dev/x", "/home/dev"):
                self.assertTrue(build.private(text), text)

    def test_the_folders_are_renamed_everywhere(self):
        table = build.folders("/srv/jh/work/website-flow/runs/main/you")
        own = build.folder_for("/srv/jh/work/website-flow/runs/main/you/shop")
        self.assertRegex(own, "^srv-jh-work-website-flow-runs-main-you-shop-[0-9a-f]{7}$")
        rec = {"/srv/jh/work/website-flow/runs/main/you/shop": ["in /srv/jh/work/website-flow/runs/main/you/shop?", f"sessions/{own}/s.jsonl"]}
        self.assertEqual(build.shorten("/srv/jh/work/website-flow/runs/main/you /srv/jh/work/website-flow/runs/main/you/.m2", table), "/home/you /home/you/.m2")
        self.assertEqual(build.shorten(rec, table), {"/home/you/shop": ["in /home/you/shop?", f"sessions/{build.folder_for('/home/you/shop')}/s.jsonl"]})

    def test_a_session_folder_is_named_as_jharness_names_it(self):
        """What folderFor of src/events/sessionlog.ts gives for the same paths."""
        for path, name in (("/home/you/shop", "home-you-shop-fabd5ef"), ("/Srv/Jh/my shop/", "srv-jh-my-shop-5bd7d59"),
                           ("/" + "long name/" * 20, "long-name-" * 7 + "long-name-07417ec")):
            self.assertEqual(build.folder_for(path), name)

    def test_no_digest_of_a_real_folder_is_left(self):
        you = "/srv/jh/work/website-flow/runs/main/you"
        digest = hashlib.sha256((you + "/shop").encode()).hexdigest()
        self.assertNotIn(digest[:7], json.dumps(build.shorten([build.folder_for(you + "/shop")], build.folders(you))))
        for text in (f"home-you-shop-{digest[:7]}", f"its folder ends with -{digest[:7]}"):
            self.assertTrue(build.private(text, build.folders(you)), text)

    def test_the_servers_addresses_are_replaced(self):
        self.assertEqual(build.shorten(["104.18.19.12", "127.0.0.1:4321 104.18.18.12:443", "JHarness 0.0.9"], []),
                         ["192.0.2.1", "127.0.0.1:4321 192.0.2.1:443", "JHarness 0.0.9"])

    def test_the_page_holds_no_digest_of_this_machines_runs(self):
        with open(os.path.join(build.SITE, "message-flow.json"), encoding="utf-8") as f:
            data = f.read()
        for name in [*build.ABOUT, "pipe"]:
            for end in ("", "/shop"):
                digest = hashlib.sha256((os.path.join(build.WORK, "runs", name, "you") + end).encode()).hexdigest()[:7]
                self.assertFalse(digest in data, digest)
        self.assertEqual(set(re.findall(r"home-you-shop-[0-9a-f]{7}", data)), {build.folder_for("/home/you/shop")})

    def test_a_piece_of_a_folders_name_is_found(self):
        table = build.folders("/srv/jh-266/work/website-flow/runs/main/you")
        for text in ("66-work-website-flow-runs-main-you-shop-906c4f4/s.jsonl", "in /srv/jh-266/wor", "/opt/maven 66/work/website"):
            self.assertTrue(build.private(text, table), text)
        self.assertEqual(build.private("/home/you/shop home-you-shop-906c4f4 /opt/maven/bin/mvn", table), [])

    def test_a_screen_that_begins_inside_a_line_loses_that_end(self):
        visible = script_of_record().visible
        self.assertEqual(visible("66-work-shop/s.jsonl\n\n> hi\n\n", "log: home-2\nlog: /srv/jh-266-work-shop/s.jsonl\n\n> hi\n"), "\n> hi")
        self.assertEqual(visible("a line  \n> hi", "before\na line\n> hi"), "a line\n> hi")

    def test_a_request_that_isnt_what_was_sent_is_refused(self):
        body = {"system": "é", "messages": []}
        rec = {"you": "/x/you", "events": [], "requests": [{"n": 1, "body": body, "length": len(build.compact(body).encode())}]}
        with tempfile.TemporaryDirectory() as work, mock.patch.object(build, "WORK", work):
            os.makedirs(os.path.join(work, "runs", "main"))
            for length, good in ((rec["requests"][0]["length"], True), (rec["requests"][0]["length"] + 1, False)):
                rec["requests"][0]["length"] = length
                with open(os.path.join(work, "runs", "main", "recording.json"), "w", encoding="utf-8") as f:
                    json.dump(rec, f)
                if good:
                    self.assertEqual(build.load("main")["requests"][0]["body"], body)
                else:
                    self.assertRaises(SystemExit, build.load, "main")

    def test_git_settings_are_left_out(self):
        for output in ("global\0user.email\0", "system\0init.defaultbranch\0", "system\0init.defaultbranch\0global\0url.https://git.acme.example/.insteadof\0", "local\0core.bare\0",
                       "worktree\0core.worktree\0", "command\0core.pager\0", "## main\0global\0credential.https://git.acme.example.helper\0"):
            event = {"type": "process.completed", "executable": "git", "output": output}
            other = {"type": "a.kind.to.come", "what": {"said": [output]}}
            with tempfile.TemporaryDirectory() as work, mock.patch.object(build, "WORK", work):
                os.makedirs(os.path.join(work, "runs", "main"))
                with open(os.path.join(work, "runs", "main", "recording.json"), "w", encoding="utf-8") as f:
                    json.dump({"you": "/x/you", "events": [event, other], "requests": []}, f)
                events = build.load("main")["events"]
            self.assertIn("left out", events[0]["output"])
            self.assertIn("left out", events[1]["what"]["said"][0])

    def test_the_page_is_the_recordings(self):
        """build.py --check on the real page, then with one thing changed in it."""
        def read(name):
            with open(os.path.join(build.SITE, name), encoding="utf-8") as f:
                return f.read()

        page, data = read("message-flow.html"), read("message-flow.json")
        self.assertEqual(build.differences(page, json.loads(data)), [])
        for what, old, new in (("bytes", " bytes: the system", "0 bytes: the system"), ("a direction", "JHarness → You", "You → JHarness"), ("an arrow", '<i class="l at0 w1">', '<i class="r at0 w1">'),
                               ("a bar", ' + 64</span>', ' + 65</span>'), ("the funnel", ">4,488</span>", ">9,488</span>"), ("the date", "recorded on 1 ", "recorded on 2 "),
                               ("a button", 'data-id="compact"', 'data-id="compat"')):
            self.assertIn(old, page, what)
            self.assertNotEqual(build.differences(page.replace(old, new, 1), json.loads(data)), [], what)
        shown = build.differences(page.replace(" + 64</span>", " + 65</span>", 1), json.loads(data))
        self.assertIn("requests", shown[0])
        for wrong in ({}, None, {**json.loads(data), "flows": []}):
            self.assertRaises(SystemExit, build.differences, page, wrong)

    def test_texts_are_packed_and_come_back(self):
        s = build.Strings()
        long = "Rules.\n" + "x" * 5000 + "\n# One\na\n# Two\nb\n"
        body = {"model": "m", "system": [{"type": "text", "text": long, "cache_control": {"type": "ephemeral"}}, {"type": "text", "text": "y" * 80}],
                "messages": [{"role": "user", "content": "z" * 80}, {"role": "user", "content": "short"}]}
        packed = s.pack(body)
        self.assertEqual(s.unpack(packed), body)
        self.assertEqual(len(packed["system"][0]["text"]["$j"]), 3)
        self.assertEqual(s.pack(body), packed)

    def test_a_rows_text_is_escaped(self):
        row = build.row(0, {"t": 1500, "a": 0, "b": 2, "h": "<b>", "x": "<img src=x>", "n": "a & b", "p": [], "e": []}, "you", build.LANES)
        self.assertIn("<b>&lt;b&gt;</b>", row)
        self.assertNotIn("<img", row)
        self.assertIn("a &amp; b", row)

    def test_every_scenario_has_its_words(self):
        record = script_of_record()
        self.assertEqual(set(build.ABOUT), set(record.SCENARIOS))

    def test_the_stand_in_answers_the_first_scenario(self):
        ask = {"system": "You are JHarness", "messages": [{"role": "user", "content": "Use a subagent to run the tests of this project and report back."}]}
        self.assertIn("api.spawnAgent(", model.answer(ask))
        task = {"system": "x", "messages": [{"role": "user", "content": "Run the Maven tests of this project"}]}
        self.assertIn('api.tool("maven"', model.answer(task))


def script_of_record():
    """record.py imports the stand-in by its name; -I keeps this folder off the path."""
    with mock.patch.dict("sys.modules", {"model": model}):
        return script("record")


if __name__ == "__main__":
    unittest.main()
