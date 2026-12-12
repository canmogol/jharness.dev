#!/usr/bin/env python3
"""Checks scripts/action-pins.py on small workflow trees (spec 156). Run by the lint job:
`python3 -I scripts/action-pins-test.py`."""
import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "action-pins.py")
SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1"


def run(tree):
    with tempfile.TemporaryDirectory() as root:
        for name, text in tree.items():
            path = os.path.join(root, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write(text)
        p = subprocess.run([sys.executable, "-I", SCRIPT, root], capture_output=True, text=True, check=False)
        return p.returncode, p.stdout


def steps(*uses):
    return "jobs:\n  a:\n    steps:\n" + "".join(f"      - uses: {u}\n" for u in uses)


class ActionPinsTest(unittest.TestCase):
    def test_pinned_with_a_version_comment_passes(self):
        code, out = run({".github/workflows/ci.yml": steps(f"actions/checkout@{SHA} # v7.0.1")})
        self.assertEqual(0, code, out)

    def test_local_actions_and_workflows_are_exempt(self):
        code, out = run({
            ".github/workflows/ci.yml": steps("./.github/actions/host-setup") + "  b:\n    uses: ./.github/workflows/build.yml\n",
        })
        self.assertEqual(0, code, out)

    def test_a_tag_fails_with_file_and_line(self):
        code, out = run({".github/workflows/ci.yml": steps(f"actions/checkout@{SHA} # v7.0.1", "graalvm/setup-graalvm@v1.6.11")})
        self.assertEqual(1, code)
        self.assertIn(".github/workflows/ci.yml:5: graalvm/setup-graalvm@v1.6.11 is not pinned", out)

    def test_a_branch_a_short_sha_and_no_ref_fail(self):
        code, out = run({".github/workflows/x.yaml": steps("a/b@main", "a/b@3d3c42e", "a/b", "a/b@" + SHA.upper())})
        self.assertEqual(1, code)
        self.assertEqual(4, out.count("is not pinned"), out)

    def test_a_sub_path_job_level_uses_and_quotes(self):
        code, out = run({".github/workflows/ci.yml": steps(f"'actions/upload-artifact/merge@{SHA}' # v7.0.2")
                         + "  b:\n    uses: org/repo/.github/workflows/w.yml@v1\n"})
        self.assertEqual(1, code)
        self.assertIn("org/repo/.github/workflows/w.yml@v1 is not pinned", out)
        self.assertNotIn("upload-artifact", out)

    def test_the_release_comment_is_required(self):
        code, out = run({".github/workflows/ci.yml": steps(f"actions/checkout@{SHA}", f"actions/cache@{SHA} # main")})
        self.assertEqual(1, code)
        self.assertEqual(2, out.count("needs its release as a comment"), out)

    def test_composite_actions_are_checked(self):
        code, out = run({
            ".github/workflows/ci.yml": steps(f"actions/checkout@{SHA} # v7.0.1"),
            ".github/actions/host-setup/action.yml": "runs:\n  using: composite\n  steps:\n    - uses: actions/setup-go@v7\n",
        })
        self.assertEqual(1, code)
        self.assertIn(".github/actions/host-setup/action.yml:4: actions/setup-go@v7 is not pinned", out)

    def test_no_workflows_is_an_error(self):
        code, _ = run({"README.md": "x"})
        self.assertEqual(2, code)

    def test_this_repository_is_pinned(self):
        root = os.path.dirname(os.path.dirname(SCRIPT))
        p = subprocess.run([sys.executable, "-I", SCRIPT, root], capture_output=True, text=True, check=False)
        self.assertEqual(0, p.returncode, p.stdout)


if __name__ == "__main__":
    unittest.main()
