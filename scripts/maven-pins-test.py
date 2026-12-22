#!/usr/bin/env python3
"""Checks scripts/maven-pins.py's file handling, merge and messages (spec 178). Run by the lint job:
`python3 -I scripts/maven-pins-test.py`. The Maven side runs in CI's Maven pins job (`check` and `selftest`)."""
import importlib.util
import os
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "maven-pins.py")
spec = importlib.util.spec_from_file_location("maven_pins", SCRIPT)
pins = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pins)

A = "a" * 64
B = "b" * 64
JAR = "org/example/lib/1.0/lib-1.0.jar"
POM = "org/example/lib/1.0/lib-1.0.pom"


class MavenPinsTest(unittest.TestCase):
    def test_write_then_read_keeps_every_pin_sorted(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "checksums.sha256")
            pins.write(path, {POM: B, JAR: A})
            with open(path, encoding="utf-8") as f:
                self.assertEqual(f"{A}  {JAR}\n{B}  {POM}\n", f.read())
            self.assertEqual({JAR: A, POM: B}, pins.read(path))

    def test_a_malformed_or_repeated_line_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "checksums.sha256")
            for text in (f"{A} {JAR}\n", f"{A[:-1]}  {JAR}\n", f"{A}  {JAR}\n{B}  {JAR}\n"):
                with open(path, "w", encoding="utf-8") as f:
                    f.write(text)
                with self.assertRaises(ValueError):
                    pins.read(path)

    def test_merge_adds_new_artifacts(self):
        merged, added, changed = pins.merge({JAR: A}, {JAR: A, POM: B})
        self.assertEqual({JAR: A, POM: B}, merged)
        self.assertEqual([POM], added)
        self.assertEqual([], changed)

    def test_merge_never_writes_over_a_changed_checksum(self):
        merged, _, changed = pins.merge({JAR: A}, {JAR: B, POM: B})
        self.assertEqual({JAR: A}, merged)
        self.assertEqual([(JAR, A, B)], changed)

    def test_merge_keeps_pins_the_run_didnt_use(self):
        merged, _, _ = pins.merge({JAR: A, POM: B}, {})
        self.assertEqual({JAR: A, POM: B}, merged)

    def test_a_missing_pin_names_the_artifact_and_the_refresh_command(self):
        out = ("[ERROR] Non-resolvable import POM: The following artifacts could not be resolved: org.junit:junit-bom:pom:"
               "6.1.3 (present): Missing from summaryFile trusted checksum(s) [SHA-256] for artifact "
               "org.junit:junit-bom:pom:6.1.3 @ line 60, column 19")
        found = pins.problems(out)
        self.assertEqual(1, len(found))
        self.assertIn("org.junit:junit-bom:pom:6.1.3 isn't pinned", found[0])
        self.assertIn("python3 -I scripts/maven-pins.py update", found[0])

    def test_a_changed_artifact_on_maven_3_9_is_named(self):
        out = (f"[ERROR] \tArtifact com.code-intelligence:jazzer-api:jar:0.30.0 trusted checksum mismatch: summaryFile={A}; "
               f"calculated={B}")
        found = pins.problems(out)
        self.assertEqual(1, len(found))
        self.assertIn("com.code-intelligence:jazzer-api:jar:0.30.0 doesn't match its pin", found[0])
        self.assertIn(f"pinned {A}, got {B}", found[0])
        self.assertIn("Don't update the pin", found[0])

    def test_a_changed_artifact_on_maven_3_10_is_named_from_the_line_before(self):
        out = ("[ERROR] dependency: com.code-intelligence:jazzer-api:jar:0.30.0 (test)\n"
               f"[ERROR] \tChecksum validation failed, expected '{A}' (PROVIDED) but is actually '{B}' "
               "(Trusted Checksums Source: summaryFile)")
        found = pins.problems(out)
        self.assertEqual(1, len(found))
        self.assertIn("com.code-intelligence:jazzer-api:jar:0.30.0 doesn't match its pin", found[0])

    def test_a_changed_pom_on_maven_3_10_is_named_from_the_same_line(self):
        out = ("[ERROR] Non-resolvable import POM: The following artifacts could not be resolved: org.junit:junit-bom:pom:"
               f"6.1.3 (present): Checksum validation failed, expected '{A}' (PROVIDED) but is actually '{B}' "
               "(Trusted Checksums Source: summaryFile) @ line 60, column 19")
        found = pins.problems(out)
        self.assertEqual(1, len(found))
        self.assertIn("org.junit:junit-bom:pom:6.1.3 doesn't match its pin", found[0])

    def test_an_unreadable_plugin_pom_on_maven_3_9_points_at_the_refresh(self):
        out = ("[ERROR] Failed to execute goal org.apache.maven.plugins:maven-checkstyle-plugin:3.6.0:check: Plugin ... or "
               "one of its dependencies could not be resolved:\n[ERROR] \tFailed to read artifact descriptor for "
               "org.apache.commons:commons-lang3:jar:3.11\n")
        found = pins.problems(out)
        self.assertEqual(1, len(found))
        self.assertIn("org.apache.commons:commons-lang3:jar:3.11", found[0])
        self.assertIn("python3 -I scripts/maven-pins.py update", found[0])

    def test_an_artifact_in_this_projects_group_is_never_to_be_pinned(self):
        found = pins.problems("Missing from summaryFile trusted checksum(s) [SHA-256] for artifact "
                              "dev.jharness:jharness-events:pom:0.0.4\n")
        self.assertEqual(1, len(found))
        self.assertIn("dev.jharness:jharness-events:pom:0.0.4 isn't pinned, and never is", found[0])
        self.assertIn("scripts/set-version.sh", found[0])
        self.assertNotIn("maven-pins.py update", found[0])

    def test_pins_in_this_projects_group_are_found(self):
        ours = "dev/jharness/jharness-events/0.0.4/jharness-events-0.0.4.pom"
        self.assertEqual([ours], pins.own({JAR: A, ours: B, "dev/jharness-other/x/1/x-1.jar": A}))
        self.assertEqual([], pins.own(pins.read(pins.PINS)))

    def test_several_mavens_can_be_named(self):
        old = os.environ.get("MVN")
        try:
            os.environ["MVN"] = os.pathsep.join(["mvn", "/opt/maven-3.9/bin/mvn"])
            self.assertEqual(["mvn", "/opt/maven-3.9/bin/mvn"], pins.mavens())
            self.assertEqual("mvn", pins.mvn())
        finally:
            if old is None:
                os.environ.pop("MVN", None)
            else:
                os.environ["MVN"] = old

    def test_other_failures_are_not_pin_problems(self):
        self.assertEqual([], pins.problems("[ERROR] Failed to execute goal ... status code: 429, reason phrase: Too Many"))

    def test_a_problem_is_reported_once(self):
        line = "Missing from summaryFile trusted checksum(s) [SHA-256] for artifact org.example:lib:jar:1.0\n"
        self.assertEqual(1, len(pins.problems(line * 3)))


if __name__ == "__main__":
    unittest.main()
