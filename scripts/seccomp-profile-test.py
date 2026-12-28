#!/usr/bin/env python3
"""Cases for scripts/seccomp-profile.py: python3 -I scripts/seccomp-profile-test.py"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT, BASE, PROFILE = ROOT + "/scripts/seccomp-profile.py", "scripts/seccomp/moby-default.json", "containers/jharness.seccomp.json"


def run(*args):
    p = subprocess.run([sys.executable, "-I", SCRIPT, *args], capture_output=True, text=True, check=False)
    return p.returncode, p.stdout, p.stderr


def rules(text):
    return [(n, r) for r in json.loads(text)["syscalls"] for n in r["names"]]


class Cases(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = t.name
        for f in (BASE, PROFILE):
            os.makedirs(os.path.dirname(os.path.join(self.root, f)), exist_ok=True)
            shutil.copy(os.path.join(ROOT, f), os.path.join(self.root, f))

    def change(self, path, old, new):
        path = os.path.join(self.root, path)
        with open(path, encoding="utf-8") as f:
            text = f.read()
        self.assertIn(old, text)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text.replace(old, new, 1))

    def test_the_file_is_what_the_script_makes(self):
        self.assertEqual(0, run("check", self.root)[0])
        self.assertEqual(0, run("check")[0])

    def test_one_byte_more_in_the_profile_fails(self):
        self.change(PROFILE, "\n}\n", "\n}\n\n")
        code, out, _ = run("check", self.root)
        self.assertEqual(1, code)
        self.assertIn("isn't what scripts/seccomp-profile.py makes", out)

    def test_a_name_more_in_the_profile_fails(self):
        self.change(PROFILE, '"clone", "mount"', '"bpf", "clone", "mount"')
        self.assertEqual(1, run("check", self.root)[0])

    def test_another_base_fails(self):
        self.change(BASE, '"accept",', '"accept", "bpf",')
        code, _, err = run("check", self.root)
        self.assertNotEqual(0, code)
        self.assertIn("isn't Docker's file", err)

    def test_what_it_allows(self):
        with open(os.path.join(ROOT, PROFILE), encoding="utf-8") as f:
            text = f.read()
        allowed = {n for n, r in rules(text) if r["action"] == "SCMP_ACT_ALLOW"}
        self.assertEqual(378, len(allowed))
        self.assertEqual("SCMP_ACT_ERRNO", json.loads(text)["defaultAction"])
        # What the default keeps for a container with a capability, and what a mount can be made with besides mount.
        self.assertEqual(set(), allowed & {"bpf", "perf_event_open", "io_uring_setup", "io_uring_enter", "io_uring_register", "keyctl", "add_key", "request_key",
                                           "setns", "clone3", "fsopen", "fsconfig", "fsmount", "fspick", "open_tree", "move_mount", "mount_setattr", "init_module",
                                           "finit_module", "delete_module", "kexec_load", "open_by_handle_at", "userfaultfd", "syslog", "chroot", "umount", "swapon", "reboot",
                                           "process_madvise", "pidfd_getfd", "kcmp", "quotactl", "acct", "settimeofday", "iopl", "ioperm"})
        self.assertEqual([{"names": ["clone3"], "action": "SCMP_ACT_ERRNO", "errnoRet": 38}], [r for n, r in rules(text) if n == "clone3"])
        # Every rule for sockets has the family as its condition.
        self.assertTrue(all("args" in r for n, r in rules(text) if n == "socket"))

    def test_a_base_that_cant_be_asked_for_is_a_warning(self):
        for latest, says in ((f"file://{self.root}/none", "isn't known"), (f"file://{self.root}/{PROFILE}", "has changed since"), (f"file://{self.root}/{BASE}", "is still that of")):
            p = subprocess.run([sys.executable, "-I", SCRIPT, "upstream"], capture_output=True, text=True, check=False, env={"JHARNESS_SECCOMP_LATEST": latest})
            self.assertEqual(0, p.returncode, p.stderr)
            self.assertIn(says, p.stdout)
            self.assertEqual(says != "is still that of", p.stdout.startswith("::warning::"))

    def test_one_name_can_be_left_out(self):
        whole = {n for n, r in rules(run("write", "-")[1]) if "args" not in r}
        for name in ("clone", "mount", "pivot_root", "umount2", "unshare"):
            code, out, _ = run("write", "--without", name, "-")
            self.assertEqual(0, code)
            self.assertEqual({name}, whole - {n for n, r in rules(out) if "args" not in r})
        self.assertNotEqual(0, run("write", "--without", "read", "-")[0])
        self.assertEqual(2, run("write", "--without", "clone")[0], "never into the profile itself")


if __name__ == "__main__":
    unittest.main()
