#!/usr/bin/env python3
"""Checks scripts/release-build-check.py's cases without Maven, and set-version.sh and release-version.sh on a copy of
the poms (spec 178, spec 062). Run by the lint job: `python3 -I scripts/release-build-check-test.py`. The Maven side
runs in CI's Maven pins job."""
import glob
import importlib.util
import os
import re
import shutil
import subprocess
import tempfile
import unittest

SCRIPTS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(SCRIPTS)
SPEC = importlib.util.spec_from_file_location("release_build_check", os.path.join(SCRIPTS, "release-build-check.py"))
rb = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(rb)

JARS = {f"org/example/lib/{v}/lib-{v}.jar": "a" * 64 for v in ("1.0", "1.1")}
OTHERS = {"org/example/lib/1.0/lib-1.0.pom": "b" * 64, "org/example/lib-two/1.0/lib-two-1.0.jar": "c" * 64}
MISSING_LINE = "Missing from summaryFile trusted checksum(s) [SHA-256] for artifact org.example:lib:jar:1.0\n"


class CasesTest(unittest.TestCase):
    def test_both_versions_come_from_either(self):
        self.assertEqual(("0.0.4", "0.0.4-SNAPSHOT"), rb.versions("0.0.4"))
        self.assertEqual(("0.0.4", "0.0.4-SNAPSHOT"), rb.versions("0.0.4-SNAPSHOT"))

    def test_an_artifacts_jar_pins_are_dropped_or_changed_and_no_others(self):
        self.assertEqual(OTHERS, rb.without({**JARS, **OTHERS}, "org.example:lib"))
        self.assertEqual({**dict.fromkeys(JARS, rb.WRONG), **OTHERS}, rb.wrong({**JARS, **OTHERS}, "org.example:lib"))

    def test_an_artifact_with_no_pinned_jar_is_an_error(self):
        with self.assertRaises(rb.CheckError):
            rb.without(OTHERS, "org.example:lib")

    def test_the_repository_pins_the_artifacts_the_cases_change(self):
        pinned = rb.pins.read(rb.pins.PINS)
        for artifact in (rb.LIBRARY, rb.PLUGIN):
            self.assertTrue(rb.jars(pinned, artifact))

    def test_the_outside_artifact_is_planted_and_used(self):
        with tempfile.TemporaryDirectory() as d:
            planted = rb.plant(d, "0.0.4")
            self.assertEqual({f"dev/jharness/jharness-outside/0.0.4/jharness-outside-0.0.4.{k}" for k in ("pom", "jar")},
                             set(planted))
            self.assertTrue(all(os.path.isfile(os.path.join(d, p)) for p in planted))
        with open(os.path.join(ROOT, rb.SMALL_POM), encoding="utf-8") as f:
            self.assertIn("<artifactId>jharness-outside</artifactId><version>0.0.4</version>",
                          rb.with_dependency(f.read(), "0.0.4"))

    def test_every_repository_of_the_ci_settings_becomes_local(self):
        with open(os.path.join(ROOT, ".github", "maven-settings.xml"), encoding="utf-8") as f:
            text = rb.local_settings(f.read(), 81)
        self.assertEqual({"<url>http://127.0.0.1:81/maven2/</url>"}, set(re.findall(r"<url>.*?</url>", text)))
        with self.assertRaises(rb.CheckError):
            rb.local_settings("<settings/>", 81)


class JudgeTest(unittest.TestCase):
    def test_a_failure_that_names_the_artifact_is_right(self):
        self.assertIn("isn't pinned", rb.judge("c", 1, MISSING_LINE, "org.example:lib", rb.MISSING))

    def test_a_build_that_passes_is_wrong(self):
        with self.assertRaisesRegex(rb.CheckError, "the build passed"):
            rb.judge("c", 0, MISSING_LINE, "org.example:lib", rb.MISSING)

    def test_a_failure_for_another_reason_is_wrong(self):
        for out in ("[ERROR] COMPILATION ERROR", MISSING_LINE.replace("lib", "other")):
            with self.assertRaisesRegex(rb.CheckError, "but not saying"):
                rb.judge("c", 1, out, "org.example:lib", rb.MISSING)
        with self.assertRaisesRegex(rb.CheckError, "but not saying"):
            rb.judge("c", 1, MISSING_LINE, "org.example:lib", rb.CHANGED)


class VersionScriptsTest(unittest.TestCase):
    """set-version.sh and release-version.sh on a copy of the poms, set to 0.7.0-SNAPSHOT."""

    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root)
        for pom in [os.path.join(ROOT, "pom.xml"), *glob.glob(os.path.join(ROOT, "jharness-*", "pom.xml"))]:
            to = os.path.join(self.root, os.path.relpath(pom, ROOT))
            os.makedirs(os.path.dirname(to), exist_ok=True)
            shutil.copy(pom, to)
        os.makedirs(os.path.join(self.root, "scripts"))
        for name in ("set-version.sh", "release-version.sh"):
            shutil.copy(os.path.join(SCRIPTS, name), os.path.join(self.root, "scripts"))
        self.ok("set-version.sh", "0.7.0-SNAPSHOT")

    def run_script(self, name, arg):
        return subprocess.run([os.path.join(self.root, "scripts", name), arg], capture_output=True, text=True, check=False)

    def ok(self, name, arg):
        p = self.run_script(name, arg)
        self.assertEqual(0, p.returncode, p.stderr)
        return p.stdout.strip()

    def refused(self, name, arg, says):
        p = self.run_script(name, arg)
        self.assertEqual(1, p.returncode, p.stdout)
        self.assertIn(says, p.stderr)

    def poms(self):
        found = {}
        for pom in [os.path.join(self.root, "pom.xml"), *glob.glob(os.path.join(self.root, "jharness-*", "pom.xml"))]:
            with open(pom, encoding="utf-8") as f:
                found[os.path.relpath(pom, self.root)] = f.read()
        return found

    def edit(self, pom, old, new):
        path = os.path.join(self.root, pom)
        with open(path, encoding="utf-8") as f:
            text = f.read()
        self.assertIn(old, text)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text.replace(old, new))

    def test_a_release_keeps_snapshot_modules(self):
        self.assertEqual("0.7.0-SNAPSHOT -> 0.8.1", self.ok("set-version.sh", "0.8.1"))
        self.assertEqual("0.8.1", self.ok("release-version.sh", "--current"))
        poms = self.poms()
        self.assertGreater(len(poms), 10)
        for name, text in poms.items():
            self.assertEqual(1, text.count("<version>0.8.1-SNAPSHOT</version>"), name)
            self.assertNotIn("<version>0.8.1</version>", text, name)
        self.assertEqual(1, poms["pom.xml"].count("<jharness.version>0.8.1</jharness.version>"))

    def test_there_and_back_changes_nothing_else(self):
        before = self.poms()
        for version in ("0.7.0", "0.8.0-SNAPSHOT", "0.7.0-SNAPSHOT"):
            self.ok("set-version.sh", version)
        self.assertEqual(before, self.poms())

    def test_a_module_with_another_maven_version_is_refused(self):
        self.edit("jharness-cli/pom.xml", "<version>0.7.0-SNAPSHOT</version>", "<version>0.7.0</version>")
        for name, arg in (("release-version.sh", "--current"), ("set-version.sh", "0.8.0")):
            self.refused(name, arg, "jharness-cli/pom.xml has the Maven version '0.7.0', not 0.7.0-SNAPSHOT")

    def test_a_root_pom_with_no_version_or_two_is_refused(self):
        line = "<jharness.version>0.7.0-SNAPSHOT</jharness.version>"
        self.edit("pom.xml", line, line + "\n    " + line)
        self.refused("release-version.sh", "--current", "doesn't have one <jharness.version>")
        self.edit("pom.xml", line, "")
        self.refused("release-version.sh", "--current", "doesn't have one <jharness.version>")

    def test_a_tag_needs_its_release_version_and_notes(self):
        self.refused("release-version.sh", "v0.7.0", "doesn't match the pom's version 0.7.0-SNAPSHOT")
        self.ok("set-version.sh", "0.7.0")
        self.refused("release-version.sh", "v0.7.0", "the release notes, is missing")
        os.makedirs(os.path.join(self.root, "docs", "releases"))
        with open(os.path.join(self.root, "docs", "releases", "v0.7.0.md"), "w", encoding="utf-8") as f:
            f.write("Notes\n")
        self.assertEqual("0.7.0", self.ok("release-version.sh", "v0.7.0"))
        self.refused("release-version.sh", "v0.7.0-SNAPSHOT", "isn't vX.Y.Z")


if __name__ == "__main__":
    unittest.main()
