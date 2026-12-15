#!/usr/bin/env python3
"""Checks scripts/maven-plugin-versions.py on small trees (spec 187). Run by the lint job:
`python3 -I scripts/maven-plugin-versions-test.py`."""
import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "maven-plugin-versions.py")
LIFECYCLE = ("clean", "resources", "compiler", "surefire", "jar", "install")


def plugin(artifact, version=None, group=None):
    g = f"<groupId>{group}</groupId>" if group else ""
    v = f"<version>{version}</version>" if version else ""
    return f"<plugin>{g}<artifactId>{artifact}</artifactId>{v}</plugin>"


def pom(managed="", build="", profiles=""):
    lifecycle = "".join(plugin(f"maven-{p}-plugin", "1.0") for p in LIFECYCLE)
    return ('<project xmlns="http://maven.apache.org/POM/4.0.0"><build><pluginManagement><plugins>'
            f"{lifecycle}{managed}</plugins></pluginManagement><plugins>{build}</plugins></build>"
            f"<profiles>{profiles}</profiles></project>")


def run(tree):
    with tempfile.TemporaryDirectory() as root:
        for name, body in tree.items():
            path = os.path.join(root, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write(body)
        env = {k: v for k, v in os.environ.items() if k != "GITHUB_ACTIONS"}
        p = subprocess.run([sys.executable, "-I", SCRIPT, root], capture_output=True, text=True, check=False, env=env)
        return p.returncode, p.stdout + p.stderr


def workflow(command):
    return f"jobs:\n  a:\n    steps:\n      - run: {command}\n"


SPOTBUGS = plugin("spotbugs-maven-plugin", "4.9", "com.github.spotbugs")


class MavenPluginVersionsTest(unittest.TestCase):
    def test_managed_coordinates_pass(self):
        code, out = run({"pom.xml": pom(SPOTBUGS),
                         ".github/workflows/ci.yml": workflow("mvn -B package com.github.spotbugs:spotbugs-maven-plugin:check")})
        self.assertEqual(0, code, out)

    def test_a_managed_prefix_fails_naming_the_coordinates(self):
        code, out = run({"pom.xml": pom(SPOTBUGS), ".github/workflows/ci.yml": workflow("mvn -B package spotbugs:check")})
        self.assertEqual(1, code, out)
        self.assertIn(".github/workflows/ci.yml:4: spotbugs:check calls a plugin by its prefix", out)
        self.assertIn("call it as com.github.spotbugs:spotbugs-maven-plugin:check", out)

    def test_an_unmanaged_prefix_fails_naming_file_line_and_goal(self):
        code, out = run({"pom.xml": pom(), ".github/workflows/ci.yml": workflow("mvn -B help:effective-pom")})
        self.assertEqual(1, code, out)
        self.assertIn(".github/workflows/ci.yml:4: help:effective-pom calls a plugin by its prefix", out)
        self.assertIn("add the plugin with a version", out)

    def test_prefix_hints_follow_mavens_naming(self):
        managed = (plugin("dependency-check-maven", "12", "org.owasp") + plugin("maven-dependency-plugin", "3.11.0")
                   + plugin("native-maven-plugin", "0.11", "org.graalvm.buildtools"))
        code, out = run({"pom.xml": pom(managed), "scripts/a.sh": "mvn dependency-check:aggregate dependency:tree native:compile\n"})
        self.assertEqual(1, code, out)
        for hint in ("org.owasp:dependency-check-maven:aggregate", "org.apache.maven.plugins:maven-dependency-plugin:tree",
                     "org.graalvm.buildtools:native-maven-plugin:compile"):
            self.assertIn("call it as " + hint, out)

    def test_a_profiles_managed_plugin_counts(self):
        profile = ("<profile><id>m</id><build><pluginManagement><plugins>"
                   + plugin("pitest-maven", "1.20", "org.pitest") + "</plugins></pluginManagement></build></profile>")
        code, out = run({"pom.xml": pom(profiles=profile),
                         "scripts/a.sh": "mvn -Pm org.pitest:pitest-maven:mutationCoverage\n"})
        self.assertEqual(0, code, out)

    def test_coordinates_without_a_version_need_a_managed_one(self):
        code, out = run({"pom.xml": pom(), "scripts/a.sh": "mvn org.pitest:pitest-maven:mutationCoverage\n"})
        self.assertEqual(1, code, out)
        self.assertIn("org.pitest:pitest-maven:mutationCoverage has no version", out)

    def test_coordinates_with_a_version_pass(self):
        code, out = run({"pom.xml": pom(),
                         "scripts/a.sh": "mvn -q org.apache.maven.plugins:maven-dependency-plugin:3.11.0:tree\n"})
        self.assertEqual(0, code, out)

    def test_continued_lines_and_python_lists_are_read(self):
        code, out = run({"pom.xml": pom(),
                         "scripts/a.sh": "mvn -B \\\n  -o versions:display-updates\n",
                         "scripts/b.py": 'import subprocess\nsubprocess.run(["mvn", "-B", "buildplan:list"])\n'})
        self.assertEqual(1, code, out)
        self.assertIn("scripts/a.sh:1: versions:display-updates", out)
        self.assertIn("scripts/b.py:2: buildplan:list", out)

    def test_lines_without_maven_and_comments_are_ignored(self):
        code, out = run({"pom.xml": pom(), ".github/workflows/ci.yml": workflow("docker run node:20 help:me") +
                         "      # mvn help:effective-pom, by hand only\n",
                         "scripts/c.py": 'print("help:me")\n'})
        self.assertEqual(0, code, out)

    def test_a_module_plugin_without_any_version_fails(self):
        module = ('<project xmlns="http://maven.apache.org/POM/4.0.0"><build><plugins>'
                  + plugin("exec-maven-plugin", group="org.codehaus.mojo") + SPOTBUGS.replace("<version>4.9</version>", "")
                  + "</plugins></build></project>")
        code, out = run({"pom.xml": pom(SPOTBUGS), "m/pom.xml": module})
        self.assertEqual(1, code, out)
        self.assertIn("m/pom.xml: org.codehaus.mojo:exec-maven-plugin has no version", out)
        self.assertNotIn("spotbugs-maven-plugin has no version", out)

    def test_a_lifecycle_plugin_without_a_version_fails(self):
        code, out = run({"pom.xml": pom().replace(plugin("maven-clean-plugin", "1.0"), "")})
        self.assertEqual(1, code, out)
        self.assertIn("maven-clean-plugin runs in every build but has no version", out)

    def test_this_repository_passes(self):
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        p = subprocess.run([sys.executable, "-I", SCRIPT, root], capture_output=True, text=True, check=False)
        self.assertEqual(0, p.returncode, p.stdout + p.stderr)


if __name__ == "__main__":
    unittest.main()
