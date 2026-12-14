#!/usr/bin/env python3
"""Checks scripts/testing-docs-check.py on small repository trees (spec 162). Run by the lint job:
`python3 -I scripts/testing-docs-check-test.py`."""
import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "testing-docs-check.py")

WORKFLOW = """# A comment at the top.
name: ci
on: [push]
jobs:
  # A comment between jobs.
  lint:
    name: lint
    runs-on: ubuntu-24.04
    steps:
      - run: scripts/a-check.sh
  build:
    uses: ./.github/workflows/build.yml
"""

INDEX = """# Testing

| Type | Command | Doc |
| --- | --- | --- |
| A | `scripts/a-check.sh` | [soak.md](soak.md#how) |

| Workflow | Job | Name |
| --- | --- | --- |
| `ci.yml` | `lint` | lint |
| `ci.yml` | `build` | build |

See [the guide](../guide.md) and [the web](https://example.com/x).
"""


def run(tree):
    base = {
        ".github/workflows/ci.yml": WORKFLOW,
        "scripts/a-check.sh": "#!/bin/sh\n",
        "scripts/plain.py": "",
        "docs/guide.md": "# Guide\n",
        "docs/testing/README.md": INDEX,
        "docs/testing/soak.md": "# Soak\n\n[Back](README.md)\n",
    }
    base.update(tree)
    with tempfile.TemporaryDirectory() as root:
        for name, text in base.items():
            if text is None:
                continue
            path = os.path.join(root, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write(text)
        p = subprocess.run([sys.executable, "-I", SCRIPT, root], capture_output=True, text=True, check=False)
        return p.returncode, p.stdout


class TestingDocsCheckTest(unittest.TestCase):
    def test_a_complete_index_passes(self):
        code, out = run({})
        self.assertEqual(0, code, out)

    def test_a_missing_index_fails(self):
        code, out = run({"docs/testing/README.md": None, "docs/testing/soak.md": None, "docs/testing/x.txt": ""})
        self.assertEqual(1, code)
        self.assertIn("docs/testing/README.md is missing", out)

    def test_a_ci_job_left_out_fails(self):
        code, out = run({".github/workflows/nightly.yml": "on: [push]\njobs:\n  fuzz:\n    name: fuzz (${{ matrix.t }})\n"})
        self.assertEqual(1, code)
        self.assertIn("CI job nightly.yml fuzz isn't in the CI jobs table", out)

    def test_a_ci_jobs_row_for_a_gone_job_fails(self):
        code, out = run({"docs/testing/README.md": INDEX.replace("| `ci.yml` | `build` | build |",
                                                                 "| `ci.yml` | `build` | build |\n| `ci.yml` | `old` | old |")})
        self.assertEqual(1, code)
        self.assertIn("CI jobs row ci.yml old names a job that doesn't exist", out)

    def test_a_gone_workflow_fails(self):
        code, out = run({"docs/testing/README.md": INDEX + "| `gone.yml` | `x` | x |\n"})
        self.assertEqual(1, code)
        self.assertIn("CI jobs row gone.yml x", out)

    def test_keys_under_a_job_are_not_jobs(self):
        code, out = run({".github/workflows/ci.yml": WORKFLOW + "env:\n  lint2: x\n"})
        self.assertEqual(0, code, out)

    def test_a_check_script_left_out_fails(self):
        code, out = run({"scripts/b-check.py": "", "scripts/a-check.sh.bak": None})
        self.assertEqual(1, code)
        self.assertIn("scripts/b-check.py isn't named", out)

    def test_a_longer_name_does_not_count_for_a_shorter_one(self):
        code, out = run({"scripts/a-check.sh": None, "scripts/a-check.s": "",
                         "docs/testing/README.md": INDEX.replace("scripts/a-check.sh", "scripts/a-check.s`, `scripts/a-check.sh")})
        self.assertEqual(1, code)
        self.assertIn("scripts/a-check.sh doesn't exist", out)
        self.assertNotIn("scripts/a-check.s isn't named", out)

    def test_a_named_script_that_is_gone_fails(self):
        code, out = run({"docs/testing/README.md": INDEX + "\nRun `scripts/gone.py`.\n"})
        self.assertEqual(1, code)
        self.assertIn("scripts/gone.py doesn't exist", out)

    def test_a_named_folder_under_scripts_is_fine(self):
        code, out = run({"scripts/perf-baselines/a.json": "{}", "docs/testing/README.md": INDEX + "\nIn `scripts/perf-baselines/`.\n"})
        self.assertEqual(0, code, out)

    def test_a_test_doc_left_out_fails(self):
        code, out = run({"docs/testing/load.md": "# Load\n"})
        self.assertEqual(1, code)
        self.assertIn("docs/testing/load.md isn't linked", out)

    def test_a_link_to_nothing_fails_in_any_test_doc(self):
        code, out = run({"docs/testing/soak.md": "# Soak\n\n[old](../soak-test.md#x)\n"})
        self.assertEqual(1, code)
        self.assertIn("docs/testing/soak.md: link ../soak-test.md points at nothing", out)

    def test_anchors_and_web_links_are_not_files(self):
        code, out = run({"docs/testing/soak.md": "# Soak\n\n[top](#soak) [web](https://example.com) [mail](mailto:a@b.c)\n"})
        self.assertEqual(0, code, out)


if __name__ == "__main__":
    unittest.main()
