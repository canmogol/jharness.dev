#!/usr/bin/env python3
"""Cases of build.py (spec 266), which makes the data of jharness.dev's page "JHarness message flow": what it refuses, and that a request comes out
of the recording as it went in. Nothing is recorded. Run by the lint job: `python3 -I scripts/website-flow/build-test.py`."""
import importlib.util
import json
import os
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

    def test_a_short_user_name_counts_where_a_user_is_meant(self):
        with mock.patch.object(build.getpass, "getuser", return_value="dev"), mock.patch.object(build.socket, "gethostname", return_value="kitchen-pc"):
            self.assertEqual(build.private("npm run dev, /dev/null, jharness.dev"), [])
            for text in ("home-dev-src-shop-3e51860", "dev@10.0.0.1", "~dev/x", "/home/dev"):
                self.assertTrue(build.private(text), text)

    def test_the_folders_are_renamed_everywhere(self):
        table = build.folders("/srv/jh/work/website-flow/runs/main/you")
        rec = {"/srv/jh/work/website-flow/runs/main/you/shop": ["in /srv/jh/work/website-flow/runs/main/you/shop?",
                                                               "sessions/srv-jh-work-website-flow-runs-main-you-shop-3e51860/s.jsonl"]}
        self.assertEqual(build.shorten("/srv/jh/work/website-flow/runs/main/you /srv/jh/work/website-flow/runs/main/you/.m2", table), "/home/you /home/you/.m2")
        self.assertEqual(build.shorten(rec, table), {"/home/you/shop": ["in /home/you/shop?", "sessions/home-you-shop-3e51860/s.jsonl"]})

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
        event = {"type": "process.completed", "executable": "git", "output": "global\0user.email\0"}
        with tempfile.TemporaryDirectory() as work, mock.patch.object(build, "WORK", work):
            os.makedirs(os.path.join(work, "runs", "main"))
            with open(os.path.join(work, "runs", "main", "recording.json"), "w", encoding="utf-8") as f:
                json.dump({"you": "/x/you", "events": [event], "requests": []}, f)
            self.assertIn("left out", build.load("main")["events"][0]["output"])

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
