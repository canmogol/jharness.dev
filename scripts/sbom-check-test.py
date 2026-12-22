#!/usr/bin/env python3
"""Checks scripts/sbom-check.py on made-up binaries (spec 178). Run by the lint job:
`python3 -I scripts/sbom-check-test.py`. The native builds and the release run it on the real ones."""
import copy
import gzip
import importlib.util
import json
import os
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sbom-check.py")
SPEC = importlib.util.spec_from_file_location("sbom_check", SCRIPT)
sc = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sc)


def part(group, name, version):
    ref = f"pkg:maven/{group}/{name}@{version}"
    return {"group": group, "name": name, "version": version, "purl": ref, "bom-ref": ref}


CLI, EVENTS, LIB = (part("dev.jharness", "jharness-cli", "0.0.4"), part("dev.jharness", "jharness-events", "0.0.4"),
                    part("org.example", "lib", "1.0"))
GOOD = {"bomFormat": "CycloneDX", "metadata": {"component": CLI}, "components": [EVENTS, LIB],
        "dependencies": [{"ref": CLI["bom-ref"], "dependsOn": [EVENTS["bom-ref"]]},
                         {"ref": EVENTS["bom-ref"], "dependsOn": [LIB["bom-ref"]]}, {"ref": LIB["bom-ref"]}]}
# What the JavaScript isolate library inside jharness carries: an SBOM with no main component.
OTHER = {"bomFormat": "CycloneDX", "components": [LIB]}


def binary(*sboms, extra=b""):
    # A gzip header with nothing behind it comes first, as code can hold those bytes.
    return b"\x7fELF" + sc.GZIP + b"junk" + b"\0".join(gzip.compress(json.dumps(s).encode()) for s in sboms) + b"\0" + extra


class SbomCheckTest(unittest.TestCase):
    def found(self, change=None, **more):
        sbom = copy.deepcopy(GOOD)
        if change:
            change(sbom)
        return sc.problems(binary(OTHER, sbom, **more), "jharness-cli", "0.0.4")

    def one(self, says, change=None, **more):
        found = self.found(change, **more)
        self.assertEqual(1, len(found), found)
        self.assertIn(says, found[0])

    def test_a_right_one_passes(self):
        self.assertEqual([], self.found())

    def test_each_field_of_each_component_is_checked(self):
        for field in ("version", "purl"):
            self.one(f"jharness-events: {field} is internal", lambda s, f=field: s["components"][0].update({f: "internal"}))
            self.one(f"jharness-cli: {field} is internal",
                     lambda s, f=field: s["metadata"]["component"].update({f: "internal"}))
        found = self.found(lambda s: s["components"][0].update({"bom-ref": "x"}))
        self.assertIn("jharness-events: bom-ref is x, not pkg:maven/dev.jharness/jharness-events@0.0.4", found)

    def test_a_dependency_with_another_version_is_named(self):
        self.one("the dependency pkg:maven/dev.jharness/jharness-events@0.0.3 isn't a component",
                 lambda s: s["dependencies"][0].update(dependsOn=["pkg:maven/dev.jharness/jharness-events@0.0.3"]))

    def test_a_missing_part_is_named(self):
        self.one("no dependencies", lambda s: s.update(dependencies=[]))
        self.assertIn("the SBOM lists no library", self.found(lambda s: s["components"].remove(LIB)))

    def test_the_main_component_is_the_module(self):
        found = sc.problems(binary(GOOD), "jharness-model-helper", "0.0.4")
        self.assertEqual(["the SBOM's main component is jharness-cli, not jharness-model-helper"], found)

    def test_a_binary_with_no_sbom_of_ours_or_two_fails(self):
        self.assertIn("has 0 SBOMs", sc.problems(binary(OTHER), "jharness-cli", "0.0.4")[0])
        self.assertIn("has 2 SBOMs", sc.problems(binary(GOOD, GOOD), "jharness-cli", "0.0.4")[0])

    def test_the_modules_maven_version_is_nowhere(self):
        self.one("holds the text internal-SNAPSHOT", extra=b"/x/jharness-events-internal-SNAPSHOT.jar")


if __name__ == "__main__":
    unittest.main()
