#!/usr/bin/env python3
"""Checks scripts/third-party-notices.py's parsing, license checks and output (spec 199). Run by the lint job:
`python3 -I scripts/third-party-notices-test.py`. The Maven side runs in CI's Maven pins job (`check`)."""
import contextlib
import importlib.util
import io
import json
import os
import tempfile
import unittest
import zipfile

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "third-party-notices.py")
spec = importlib.util.spec_from_file_location("third_party_notices", SCRIPT)
tpn = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tpn)

POM = """<?xml version="1.0"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <groupId>{g}</groupId><artifactId>{a}</artifactId><version>{v}</version>
  {parent}{licenses}{org}
</project>
"""
APACHE = ("The Apache License, Version 2.0", "https://www.apache.org/licenses/LICENSE-2.0.txt")
ALLOWED = {"Apache-2.0": {"name": "Apache License 2.0", "text": "third-party-licenses/Apache-2.0.txt"},
           "MIT": {"name": "MIT License", "text": "third-party-licenses/MIT.txt"},
           "GFTC": {"name": "GraalVM Free Terms and Conditions", "text": "third-party-licenses/GFTC.txt"}}
NAMES = {"the apache license, version 2.0": "Apache-2.0", "mit license": "MIT",
         "the bsd license": {"https://opensource.org/licenses/BSD-3-Clause": "BSD-3-Clause"}}


def write_pom(repo, g, a, v, licenses=(), org="", parent=None):
    lic = "".join(f"<license><name>{n}</name><url>{u}</url></license>" for n, u in licenses)
    text = POM.format(
        g=g, a=a, v=v,
        parent=(f"<parent><groupId>{parent[0]}</groupId><artifactId>{parent[1]}</artifactId>"
                f"<version>{parent[2]}</version></parent>") if parent else "",
        licenses=f"<licenses>{lic}</licenses>" if licenses else "",
        org=f"<organization><name>{org}</name></organization>" if org else "")
    path = tpn.pom_path(repo, g, a, v)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return path


def write_jar(repo, g, a, v, entries):
    path = tpn.pom_path(repo, g, a, v)[:-4] + ".jar"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with zipfile.ZipFile(path, "w") as z:
        for name, text in entries.items():
            z.writestr(name, text)
    return path


def listing(*coords):
    lines = ["The following files have been resolved:"]
    for g, a, kind, v, scope, path in coords:
        lines.append(f"   {g}:{a}:{kind}:{v}:{scope}:{path} -- module x")
    return "\n".join(lines) + "\n"


class ParseTest(unittest.TestCase):
    def test_reads_artifacts_and_skips_own_modules_and_poms(self):
        text = listing(("org.example", "lib", "jar", "1.0", "compile", "/r/lib-1.0.jar"),
                       ("dev.jharness", "jharness-events", "jar", "0.1.0-SNAPSHOT", "compile", "/r/e.jar"),
                       ("org.graalvm.polyglot", "js-isolate-linux-amd64", "pom", "25", "runtime", "/r/x.pom"))
        text += "   org.example:native:jar:linux-x86_64:2.0:runtime:/r/native.jar\n   none\n"
        self.assertEqual([("org.example", "lib", "jar", "1.0", "/r/lib-1.0.jar"),
                          ("org.example", "native", "jar", "2.0", "/r/native.jar")], tpn.parse_list(text))

    def test_collect_names_the_targets_a_library_is_in(self):
        lib = ("org.example", "lib", "jar", "1.0", "compile", "/r/lib.jar")
        iso = ("org.example", "iso-linux-amd64", "jar", "1.0", "runtime", "/r/iso.jar")
        lists = [("jharness", "linux-amd64", listing(lib, iso)), ("jharness", "linux-aarch64", listing(lib)),
                 ("jharness", "macos-aarch64", listing(lib)), ("jharness-model-helper", None, listing(lib))]
        deps = tpn.collect(lists)
        self.assertEqual("jharness, jharness-model-helper", tpn.binaries_text(deps[("org.example", "lib", "1.0")]["in"]))
        self.assertEqual("jharness (linux-amd64)",
                         tpn.binaries_text(deps[("org.example", "iso-linux-amd64", "1.0")]["in"]))


    def test_an_optional_dependency_is_listed(self):
        # The dependency plugin's own shape for an optional runtime dependency.
        text = ("The following files have been resolved:\n"
                "   com.fasterxml.jackson.core:jackson-annotations:jar:2.23:compile:"
                "/r/jackson-annotations-2.23.jar (optional) -- module com.fasterxml.jackson.annotation\n")
        self.assertEqual([("com.fasterxml.jackson.core", "jackson-annotations", "jar", "2.23",
                           "/r/jackson-annotations-2.23.jar")], tpn.parse_list(text))

    def test_a_resolved_line_that_does_not_parse_fails(self):
        text = listing(("org.example", "lib", "jar", "1.0", "compile", "/r/lib.jar"))
        text += "   org.example:odd:jar:1.0:compile:/r/odd.jar [something new]\n"
        with self.assertRaisesRegex(tpn.NoticeError, "odd"):
            tpn.parse_list(text)

    def test_lines_outside_a_resolved_block_are_ignored(self):
        text = "\n[INFO] something\n" + listing(("org.example", "lib", "jar", "1.0", "compile", "/r/lib.jar"))
        text += "\n   not part of a block\n"
        self.assertEqual([("org.example", "lib", "jar", "1.0", "/r/lib.jar")], tpn.parse_list(text))


class LicenseTest(unittest.TestCase):
    def test_a_known_license_maps_to_its_id(self):
        self.assertEqual([("Apache-2.0", APACHE[1])], tpn.classify([APACHE], ALLOWED, NAMES, "g:a"))

    def test_an_unmapped_license_fails(self):
        with self.assertRaisesRegex(tpn.NoticeError, "isn't mapped"):
            tpn.classify([("GNU General Public License v2", "https://gnu.org")], ALLOWED, NAMES, "g:a")

    def test_a_mapped_license_outside_the_allowlist_fails(self):
        names = dict(NAMES, gpl="GPL-2.0-only")
        with self.assertRaisesRegex(tpn.NoticeError, "isn't in the allowlist"):
            tpn.classify([("GPL", "")], ALLOWED, names, "g:a")

    def test_an_ambiguous_name_is_told_apart_by_its_url(self):
        allowed = {**ALLOWED, "BSD-3-Clause": {"name": "BSD", "text": "t"}}
        bsd = ("The BSD License", "https://opensource.org/licenses/BSD-3-Clause")
        self.assertEqual([("BSD-3-Clause", bsd[1])], tpn.classify([bsd], allowed, NAMES, "g:a"))
        with self.assertRaisesRegex(tpn.NoticeError, "isn't mapped"):
            tpn.classify([("The BSD License", "https://opensource.org/licenses/BSD-4-Clause")], allowed, NAMES, "g:a")

    def test_native_image_license_outside_the_allowlist_fails(self):
        allowed = {k: v for k, v in ALLOWED.items() if k != "GFTC"}
        with self.assertRaisesRegex(tpn.NoticeError, "Native Image"):
            tpn.build({}, allowed, NAMES, tpn.repo_of)

    def test_no_license_at_all_fails(self):
        with self.assertRaisesRegex(tpn.NoticeError, "names no license"):
            tpn.classify([], ALLOWED, NAMES, "g:a")

    def test_every_license_and_text_in_the_allowlist_is_there(self):
        allowed, names = tpn.load_allowlist()
        for spdx, entry in allowed.items():
            self.assertTrue(os.path.isfile(os.path.join(tpn.ROOT, entry["text"])), spdx)
        for value in names.values():
            for spdx in (value.values() if isinstance(value, dict) else [value]):
                self.assertIn(spdx, allowed)


class PomTest(unittest.TestCase):
    def test_licenses_and_holder_come_from_the_parent_when_missing(self):
        with tempfile.TemporaryDirectory() as repo:
            write_pom(repo, "org.example", "parent", "1", licenses=[APACHE], org="Example Org")
            write_pom(repo, "org.example", "lib", "1.0", parent=("org.example", "parent", "1"))
            self.assertEqual(([APACHE], "Example Org"), tpn.pom_info(repo, "org.example", "lib", "1.0"))

    def test_a_missing_pom_fails(self):
        with tempfile.TemporaryDirectory() as repo, self.assertRaisesRegex(tpn.NoticeError, "no POM"):
            tpn.pom_info(repo, "org.example", "gone", "1")

    def test_repo_of_finds_the_repository_above_a_jar(self):
        self.assertEqual("/m2", tpn.repo_of("/m2/org/example/lib/1.0/lib-1.0.jar", "org.example"))


class OutputTest(unittest.TestCase):
    def test_copyright_lines_skip_license_template_text(self):
        files = {"META-INF/LICENSE": "Copyright [yyyy] [name of copyright owner]\n copyright notice that is\n"
                                     "(c) You must retain\nCopyright (c) 2020 Someone\n",
                 "META-INF/NOTICE": "Copyright 2007-, Tatu\nCopyright (c) 2020 Someone\n",
                 "META-INF/licenses/bundled.txt": "Copyright (c) 1999 Bundled\n"}
        self.assertEqual(["Copyright (c) 2020 Someone", "Copyright 2007-, Tatu"], tpn.copyrights(files))

    def test_fence_is_longer_than_any_in_the_text(self):
        self.assertEqual("~~~~", tpn.fence("plain"))
        self.assertEqual("~~~~~~", tpn.fence("a ~~~~~ b"))

    def test_splice_replaces_only_the_generated_part(self):
        text = f"head\n{tpn.BEGIN}\nold\n{tpn.END}\ntail\n"
        self.assertEqual(f"head\n{tpn.BEGIN}new{tpn.END}\ntail\n", tpn.splice(text, f"{tpn.BEGIN}new{tpn.END}"))
        with self.assertRaises(tpn.NoticeError):
            tpn.splice("no markers", "x")

    def test_build_lists_licenses_carries_notices_and_copies_license_files(self):
        with tempfile.TemporaryDirectory() as repo:
            write_pom(repo, "org.example", "lib", "1.0", licenses=[APACHE])
            jar = write_jar(repo, "org.example", "lib", "1.0", {
                "META-INF/NOTICE": "Example Lib\nCopyright 2024 Example\n",
                "META-INF/LICENSE": "Apache text\n",
                "META-INF/licenses/bundled.txt": "MIT, Copyright (c) 1999 Bundled\n",
                "org/example/Lib.class": "x"})
            deps = tpn.collect([("jharness", t, listing(("org.example", "lib", "jar", "1.0", "compile", jar)))
                                for t, _ in tpn.TARGETS])
            md, files = tpn.build(deps, ALLOWED, NAMES, tpn.repo_of)
            self.assertIn("| `org.example:lib` | 1.0 | jharness | [Apache-2.0](https://www.apache.org/licenses/"
                          "LICENSE-2.0.txt) | Copyright 2024 Example |", md)
            self.assertIn("~~~~text\nExample Lib\nCopyright 2024 Example\n~~~~", md)
            self.assertEqual({"third-party-licenses/org.example/lib/LICENSE": "Apache text\n",
                              "third-party-licenses/org.example/lib/licenses_bundled.txt":
                                  "MIT, Copyright (c) 1999 Bundled\n"}, files)
            self.assertTrue(md.startswith(tpn.BEGIN) and md.endswith(tpn.END))

    def test_a_new_library_changes_the_output(self):
        with tempfile.TemporaryDirectory() as repo:
            write_pom(repo, "org.example", "lib", "1.0", licenses=[APACHE], org="Example")
            write_pom(repo, "org.example", "new", "2.0", licenses=[("MIT License", "")], org="New")
            lib = ("org.example", "lib", "jar", "1.0", "compile", tpn.pom_path(repo, "org.example", "lib", "1.0"))
            new = ("org.example", "new", "jar", "2.0", "compile", tpn.pom_path(repo, "org.example", "new", "2.0"))
            before, _ = tpn.build(tpn.collect([("jharness-model-helper", None, listing(lib))]), ALLOWED, NAMES,
                                  tpn.repo_of)
            after, _ = tpn.build(tpn.collect([("jharness-model-helper", None, listing(lib, new))]), ALLOWED, NAMES,
                                 tpn.repo_of)
            self.assertNotEqual(before, after)
            self.assertIn("| `org.example:new` | 2.0 | jharness-model-helper | MIT | New (named in the POM) |", after)

    def test_license_file_names_that_collide_fail(self):
        with tempfile.TemporaryDirectory() as repo:
            write_pom(repo, "org.example", "lib", "1.0", licenses=[APACHE])
            jar = write_jar(repo, "org.example", "lib", "1.0", {
                "META-INF/licenses/a.txt": "one\n", "META-INF/licenses_a.txt": "two\n"})
            deps = tpn.collect([("jharness-model-helper", None,
                                 listing(("org.example", "lib", "jar", "1.0", "compile", jar)))])
            with self.assertRaisesRegex(tpn.NoticeError, "licenses_a.txt"):
                tpn.build(deps, ALLOWED, NAMES, tpn.repo_of)

    def test_license_file_names_that_differ_only_in_case_fail(self):
        # macOS's file system would keep one of them.
        with tempfile.TemporaryDirectory() as repo:
            write_pom(repo, "org.example", "lib", "1.0", licenses=[APACHE])
            jar = write_jar(repo, "org.example", "lib", "1.0", {
                "META-INF/licenses/A.txt": "one\n", "META-INF/licenses/a.txt": "two\n"})
            deps = tpn.collect([("jharness-model-helper", None,
                                 listing(("org.example", "lib", "jar", "1.0", "compile", jar)))])
            with self.assertRaisesRegex(tpn.NoticeError, "licenses_a.txt"):
                tpn.build(deps, ALLOWED, NAMES, tpn.repo_of)

    def test_the_checked_in_file_has_the_generated_part(self):
        with open(tpn.NOTICES, encoding="utf-8") as f:
            text = f.read()
        self.assertEqual(1, text.count(tpn.BEGIN))
        self.assertEqual(1, text.count(tpn.END))
        self.assertIn("## Color themes", text)

    def test_the_allowlist_file_is_valid_json_with_both_parts(self):
        with open(tpn.ALLOWLIST, encoding="utf-8") as f:
            data = json.load(f)
        self.assertEqual({"allowed", "names"}, set(data) - {"comment"})


MAIN_FILES = {"third-party-licenses/org.example/lib/LICENSE": "lib license\n",
              "third-party-licenses/org.example/lib/licenses_b.txt": "bundled\n"}


class MainTest(unittest.TestCase):
    """`check` and `update` against a stand-in checkout and a fixed build result."""
    GENERATED = tpn.BEGIN + "\nlibraries\n" + tpn.END
    FILES = MAIN_FILES

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.write("THIRD-PARTY-NOTICES.md", "# Notices\n\n" + self.GENERATED + "\n\n## Color themes\n")
        self.write("third-party-licenses/MIT.txt", "MIT text\n")
        for rel, text in self.FILES.items():
            self.write(rel, text)

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, rel, text):
        full = os.path.join(self.root, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8") as f:
            f.write(text)

    def read(self, rel):
        with open(os.path.join(self.root, rel), encoding="utf-8") as f:
            return f.read()

    def run_main(self, command, files=None):
        result = (self.GENERATED, dict(self.FILES if files is None else files), 1)
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = tpn.main(["third-party-notices.py", command], root=self.root, gen=lambda _mvn, _off: result)
        return code, err.getvalue()

    def test_check_passes_when_everything_matches(self):
        self.assertEqual((0, ""), self.run_main("check"))

    def test_check_fails_on_a_changed_file(self):
        self.write("third-party-licenses/org.example/lib/LICENSE", "edited\n")
        code, err = self.run_main("check")
        self.assertEqual(1, code)
        self.assertIn("third-party-licenses/org.example/lib/LICENSE (missing or changed)", err)
        self.assertIn(tpn.REFRESH, err)

    def test_check_fails_on_a_missing_file(self):
        os.remove(os.path.join(self.root, "third-party-licenses/org.example/lib/licenses_b.txt"))
        code, err = self.run_main("check")
        self.assertEqual(1, code)
        self.assertIn("third-party-licenses/org.example/lib/licenses_b.txt (missing or changed)", err)

    def test_check_fails_on_a_file_no_longer_shipped(self):
        self.write("third-party-licenses/org.example/old/LICENSE", "old\n")
        code, err = self.run_main("check")
        self.assertEqual(1, code)
        self.assertIn("third-party-licenses/org.example/old/LICENSE (no longer shipped)", err)

    def test_check_fails_on_a_changed_notices_file(self):
        self.write("THIRD-PARTY-NOTICES.md", "# Notices\n\n" + tpn.BEGIN + "\nedited\n" + tpn.END + "\n")
        code, err = self.run_main("check")
        self.assertEqual(1, code)
        self.assertIn("THIRD-PARTY-NOTICES.md", err)

    def test_update_writes_the_build_and_removes_stale_files(self):
        self.write("third-party-licenses/org.example/old/LICENSE", "old\n")
        self.write("THIRD-PARTY-NOTICES.md", "# Notices\n\n" + tpn.BEGIN + "\nstale\n" + tpn.END + "\n\n## Themes\n")
        files = {"third-party-licenses/org.example/lib/LICENSE": "new text\n"}
        self.assertEqual(0, self.run_main("update", files)[0])
        self.assertFalse(os.path.exists(os.path.join(self.root, "third-party-licenses/org.example/old")))
        self.assertFalse(os.path.exists(os.path.join(self.root, "third-party-licenses/org.example/lib/licenses_b.txt")))
        self.assertEqual("new text\n", self.read("third-party-licenses/org.example/lib/LICENSE"))
        self.assertEqual("MIT text\n", self.read("third-party-licenses/MIT.txt"))
        self.assertEqual("# Notices\n\n" + self.GENERATED + "\n\n## Themes\n", self.read("THIRD-PARTY-NOTICES.md"))
        self.assertEqual(0, self.run_main("check", files)[0])


if __name__ == "__main__":
    unittest.main()
