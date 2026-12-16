#!/usr/bin/env python3
"""Checks scripts/reproducible-check.py's jar comparison on small jars (spec 178). Run by the lint job:
`python3 -I scripts/reproducible-check-test.py`. The two real builds run in CI's Maven pins job."""
import importlib.util
import os
import tempfile
import unittest
import zipfile

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "reproducible-check.py")
spec = importlib.util.spec_from_file_location("reproducible_check", SCRIPT)
rc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rc)

FIXED = (1980, 2, 1, 0, 0, 0)


def jar(root, name, files, when=FIXED):
    path = os.path.join(root, "mod", "target", name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with zipfile.ZipFile(path, "w") as z:
        for entry, text in files:
            z.writestr(zipfile.ZipInfo(entry, date_time=when), text)
    return path


class ReproducibleCheckTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.a = os.path.join(self.tmp.name, "a")
        self.b = os.path.join(self.tmp.name, "b")

    def tearDown(self):
        self.tmp.cleanup()

    def files(self):
        return [("META-INF/MANIFEST.MF", "Manifest-Version: 1.0\n"), ("dev/X.class", "x")]

    def test_identical_jars_pass(self):
        jar(self.a, "m.jar", self.files())
        jar(self.b, "m.jar", self.files())
        self.assertEqual(([], 1), rc.compare(self.a, self.b))

    def test_a_changed_entry_is_named(self):
        jar(self.a, "m.jar", self.files())
        jar(self.b, "m.jar", [self.files()[0], ("dev/X.class", "y")])
        problems, _ = rc.compare(self.a, self.b)
        self.assertEqual(["mod/target/m.jar: dev/X.class: content differs"], problems)

    def test_a_timestamp_is_named(self):
        jar(self.a, "m.jar", self.files())
        jar(self.b, "m.jar", self.files(), when=(2026, 12, 14, 8, 0, 0))
        problems, _ = rc.compare(self.a, self.b)
        self.assertIn("mod/target/m.jar: dev/X.class: timestamp differs", problems[1])

    def test_a_different_order_is_named(self):
        jar(self.a, "m.jar", self.files())
        jar(self.b, "m.jar", list(reversed(self.files())))
        problems, _ = rc.compare(self.a, self.b)
        self.assertEqual(["mod/target/m.jar: entries are in a different order"], problems)

    def test_an_entry_or_jar_in_one_build_only_is_named(self):
        jar(self.a, "m.jar", self.files())
        jar(self.b, "m.jar", self.files()[:1])
        jar(self.b, "extra.jar", self.files())
        problems, _ = rc.compare(self.a, self.b)
        self.assertEqual(["mod/target/extra.jar: built only once", "mod/target/m.jar: dev/X.class: only in the first build"],
                         problems)


if __name__ == "__main__":
    unittest.main()
