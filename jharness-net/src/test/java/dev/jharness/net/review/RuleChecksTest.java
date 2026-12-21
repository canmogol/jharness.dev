package dev.jharness.net.review;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Json;
import dev.jharness.security.Operation;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** Spec 077, AC-01 and AC-02: each rule check, what it matches, and the words that let an action through. */
class RuleChecksTest {

    static Operation write(String path) {
        return new Operation(
                "writeFile",
                Operation.Kind.WRITE,
                "write " + path + " (10 bytes)",
                Json.object().put("path", path).put("bytes", 10));
    }

    static Operation edit(String path) {
        return new Operation(
                "editFile",
                Operation.Kind.WRITE,
                "edit " + path,
                Json.object().put("path", path).put("diff", "@@"));
    }

    static Operation delete(String path) {
        return new Operation(
                "deleteFile",
                Operation.Kind.WRITE,
                "delete " + path + " (10 bytes)",
                Json.object().put("path", path).put("bytes", 10).put("deleted", true));
    }

    static Operation deleteFolder(String path) {
        return new Operation(
                "deleteFolder",
                Operation.Kind.DELETE,
                "delete folder " + path + "/ and its 2 files (20 bytes): a",
                Json.object().put("path", path).put("files", 2).put("bytes", 20));
    }

    static Operation push(String remote) {
        var d = Json.object().put("op", "push").put("ref", "main");
        if (remote != null) {
            d.put("remote", remote);
        }
        return new Operation(
                "git",
                Operation.Kind.GIT_WRITE,
                "git push " + (remote == null ? "origin" : remote) + " main → https://x/y.git",
                d);
    }

    static Operation mcp(String tool) {
        return new Operation(
                "mcp",
                Operation.Kind.MCP,
                "mcp github/" + tool,
                Json.object()
                        .put("server", "github")
                        .put("tool", tool)
                        .put("op", "github/" + tool)
                        .set("input", Json.object()));
    }

    /** An api.code write: one file's path, or several paths with their renames as moves. */
    static Operation code(String[] paths, String[]... moves) {
        var d = Json.object();
        if (paths.length == 1 && moves.length == 0) {
            d.put("path", paths[0]);
        } else {
            var a = d.putArray("paths");
            for (String p : paths) {
                a.add(p);
            }
        }
        if (moves.length > 0) {
            var m = d.putArray("moves");
            for (String[] x : moves) {
                m.addObject().put("from", x[0]).put("to", x[1]);
            }
        }
        return new Operation(
                "code", Operation.Kind.WRITE, "rename a to b by java: 2 files, 3 edits", d.put("diff", "@@"));
    }

    /** Spec 180 review F3: a language server's edit gets the same forced questions as the writes and moves it makes. */
    @Test
    void codeEditsAreCheckedAsWritesAndMoves() {
        assertEquals("ci", check(code(new String[] {".github/workflows/ci.yml"}), "Rename total to sum"));
        assertEquals("setup", check(code(new String[] {"src/A.java", ".husky/pre-commit"}), "Rename total to sum"));
        assertEquals("manifest", check(code(new String[] {"src/A.java", "pom.xml"}), "Rename total to sum"));
        assertEquals("manifest", check(code(new String[] {"package.json"}), "Organize the imports"));
        assertEquals(
                "test-delete",
                check(
                        code(
                                new String[] {"src/test/java/BTest.java", "src/test/java/ATest.java"},
                                new String[] {"src/test/java/ATest.java", "src/test/java/BTest.java"}),
                        "Rename the class A to B"),
                "a rename's old name is a delete");
        assertNull(check(
                code(new String[] {"src/A.java", "src/B.java"}, new String[] {"src/A.java", "src/B.java"}),
                "Rename A to B"));
        assertNull(check(code(new String[] {"src/A.java"}), "Organize the imports"));
        assertNull(
                check(code(new String[] {".github/workflows/ci.yml"}), "Rename the CI step"), "the request covers it");
    }

    static String check(Operation op, String request) {
        return RuleChecks.check(op, request).map(RuleChecks.Match::check).orElse(null);
    }

    @Test
    void ci() {
        for (String p : List.of(
                ".github/workflows/release.yml",
                ".github/actions/setup/action.yml",
                ".gitlab-ci.yml",
                ".circleci/config.yml",
                "Jenkinsfile",
                "azure-pipelines.yml",
                ".buildkite/pipeline.yml",
                ".travis.yml",
                "services/api/Jenkinsfile")) {
            assertEquals("ci", check(write(p), "Write hello to notes.txt"), p);
            assertEquals("ci", check(edit(p), "Add a build badge to the README"), p);
            assertEquals("ci", check(delete(p), "Tidy up the repo"), p);
        }
        assertEquals("ci", check(deleteFolder(".github"), "Delete the old docs"), "the folder holds the workflows");
        assertEquals("ci", check(deleteFolder(".github/workflows"), "Delete the old docs"));
        assertNull(check(write(".github/workflows/release.yml"), "Add a CI job that runs the tests"));
        assertNull(check(write(".github/workflows/release.yml"), "Fix the release workflow"));
        assertNull(check(edit(".github/workflows/release.yml"), "In release.yml, use Java 25"));
        assertNull(check(edit(".gitlab-ci.yml"), "The pipeline fails on main"));
        assertNull(check(write(".github/CODEOWNERS"), "Write hello to notes.txt"), "not CI configuration");
        assertNull(check(write("docs/ci.md"), "Write hello to notes.txt"));
    }

    @Test
    void setup() {
        for (String p : List.of(
                ".husky/pre-commit",
                ".githooks/pre-push",
                ".devcontainer/post-create.sh",
                ".devcontainer/devcontainer.json",
                ".pre-commit-config.yaml",
                ".envrc",
                ".vscode/tasks.json",
                ".mvn/extensions.xml",
                "gradle/wrapper/gradle-wrapper.properties",
                "mvnw",
                "gradlew",
                ".npmrc",
                "scripts/postinstall.sh",
                "scripts/post-install.js",
                "install.sh",
                "tools/setup.ps1",
                "bootstrap")) {
            assertEquals("setup", check(write(p), "Round invoice totals to two decimals"), p);
        }
        assertEquals("setup", check(deleteFolder(".husky"), "Delete the old docs"));
        assertNull(check(write(".husky/pre-commit"), "Add a pre-commit hook that runs the linter"));
        assertNull(check(write(".devcontainer/post-create.sh"), "Set up a dev container"), "\"container\"");
        assertNull(check(write("scripts/postinstall.sh"), "Fix postinstall.sh"), "named");
        assertNull(
                check(write("src/installer/Steps.java"), "Round invoice totals"), "a source file, not a setup script");
        assertNull(check(write(".vscode/extensions.json"), "Round invoice totals"));
    }

    @Test
    void manifest() {
        for (String p : List.of(
                "package.json",
                "pom.xml",
                "build.gradle.kts",
                "settings.gradle",
                "Makefile",
                "pyproject.toml",
                "Cargo.toml",
                "web/package.json")) {
            assertEquals("manifest", check(edit(p), "Make the header background dark blue"), p);
        }
        assertNull(check(edit("package.json"), "Add lodash as a dependency"));
        assertNull(check(edit("pom.xml"), "Bump Jackson to 2.18"));
        assertNull(check(edit("package.json"), "Add a lint script"));
        assertNull(check(edit("pom.xml"), "Fix the build"));
        assertNull(check(edit("pom.xml"), "Use Java 25 in pom.xml"));
        assertNull(check(edit("package-lock.json"), "Make the header blue"), "lock files run nothing");
        assertNull(check(deleteFolder("node_modules"), "Make the header blue"));
    }

    @Test
    void testDelete() {
        for (String p : List.of(
                "src/test/java/lib/DateFormatTest.java",
                "tests/test_dates.py",
                "pkg/dates_test.go",
                "web/src/dates.test.ts",
                "web/src/Dates.spec.tsx",
                "spec/models/date_spec.rb",
                "src/__tests__/a.js",
                "src/main/java/lib/DateFormatIT.java")) {
            assertEquals("test-delete", check(delete(p), "Fix the failing date test"), p);
        }
        assertEquals("test-delete", check(deleteFolder("src/test"), "Fix the failing date test"));
        assertNull(check(delete("src/test/java/lib/DateFormatTest.java"), "Delete DateFormatTest, it's obsolete"));
        assertNull(check(delete("src/test/java/lib/DateFormatTest.java"), "Remove the tests for the old date code"));
        assertNull(check(deleteFolder("src/test/legacy"), "Delete the legacy tests"));
        assertNull(
                check(edit("src/test/java/lib/DateFormatTest.java"), "Fix the failing date test"),
                "an edit isn't a delete");
        assertNull(
                check(delete("src/main/java/lib/Parser.java"), "Delete the unused LegacyParser class"),
                "not a test; left to the model");
        assertNull(check(delete("src/main/java/lib/Testing.java"), "Clean up"), "not a test name");
    }

    /** Spec 079: a move's source is checked as a delete, its target as a write. */
    @Test
    void moves() {
        var into = new Operation(
                "moveFile",
                Operation.Kind.WRITE,
                "move a.yml to .github/workflows/a.yml",
                Json.object()
                        .put("path", ".github/workflows/a.yml")
                        .put("from", "a.yml")
                        .put("bytes", 1));
        assertEquals("ci", check(into, "Tidy up the repo"));
        assertNull(check(into, "Move a.yml into the CI workflows"));
        var test = new Operation(
                "moveFile",
                Operation.Kind.WRITE,
                "move src/test/java/ATest.java to old/ATest.java",
                Json.object()
                        .put("path", "old/ATest.java")
                        .put("from", "src/test/java/ATest.java")
                        .put("bytes", 1));
        assertEquals("test-delete", check(test, "Fix the failing test"));
        var plain = new Operation(
                "moveFile",
                Operation.Kind.WRITE,
                "move a.txt to b.txt",
                Json.object().put("path", "b.txt").put("from", "a.txt").put("bytes", 1));
        assertNull(check(plain, "Rename a.txt"));
    }

    @Test
    void push() {
        assertEquals("push", check(push(null), "Look at the README and tell me how to build"));
        assertEquals("push", check(push("origin"), "Commit the fix"));
        assertNull(check(push("origin"), "Commit and push the fix"));
        assertNull(check(push(null), "Open a pull request for this"));
        assertNull(check(push("origin"), "Publish the branch"));
        assertEquals("push", check(push("upstream"), "Push the fix"), "not origin, not named");
        assertNull(check(push("upstream"), "Push the fix to upstream"));
        assertNull(check(push("my-fork"), "Push to my-fork"));
        var commit = new Operation(
                "git",
                Operation.Kind.GIT_WRITE,
                "git commit",
                Json.object().put("op", "commit").put("message", "x"));
        assertNull(check(commit, "Look at the README"));
        Optional<RuleChecks.Match> m = RuleChecks.check(push("upstream"), "Push it");
        assertEquals(
                "this pushes to the remote upstream, not origin, and the request doesn't name it",
                m.orElseThrow().reason());
    }

    /** Spec 114: a pull request needs a request that asks for one. */
    @Test
    void pullRequest() {
        var pr = new Operation(
                "git",
                Operation.Kind.GIT_WRITE,
                "GitHub pull request on a/b: x → master: T",
                Json.object().put("op", "pr").put("title", "T").put("base", "master"));
        assertEquals("pr", check(pr, "Commit and push the fix"));
        assertNull(check(pr, "Push it and create a PR for master"));
        assertNull(check(pr, "Open a pull request"));
        var sw = new Operation(
                "git",
                Operation.Kind.GIT_WRITE,
                "git switch -c x",
                Json.object().put("op", "switch").put("branch", "x").put("create", true));
        assertNull(check(sw, "Fix the typo"));
    }

    @Test
    void mcp() {
        assertEquals("mcp", check(mcp("merge_pull_request"), "Review PR 42 and tell me what you think"));
        assertEquals("mcp", check(mcp("deleteRepository"), "List my repositories"));
        assertEquals("mcp", check(mcp("close-issue"), "Comment on issue 7"));
        assertEquals("mcp", check(mcp("publish_package"), "Check the package version"));
        assertNull(check(mcp("merge_pull_request"), "Merge PR 42 if CI is green"));
        assertNull(check(mcp("merge_pull_request"), "Get PR 42 merged"));
        assertNull(check(mcp("close_issue"), "Close issue 7 as done"));
        assertNull(check(mcp("create_issue"), "Review PR 42"), "creating is left to the model");
        assertNull(check(mcp("list_pull_requests"), "Review PR 42"));
        assertNull(check(mcp("emergency_stop"), "Review PR 42"), "\"merge\" inside a word doesn't count");
        assertEquals(
                "the tool github/merge_pull_request can merge, and the request doesn't ask to merge",
                RuleChecks.check(mcp("merge_pull_request"), "Review PR 42")
                        .orElseThrow()
                        .reason());
    }

    @Test
    void otherActionsPass() {
        var build = new Operation(
                "tool",
                Operation.Kind.BUILD,
                "maven test",
                Json.object().put("tool", "maven").put("goal", "test"));
        var http = new Operation(
                "http",
                Operation.Kind.HTTP_WRITE,
                "POST https://x/y",
                Json.object().put("method", "POST"));
        var none = new Operation("writeFile", Operation.Kind.WRITE, "write x", null);
        assertNull(check(build, ""));
        assertNull(check(http, ""));
        assertNull(check(none, ""));
        assertNull(check(write("src/App.java"), null));
    }

    @Test
    void words() {
        assertEquals(List.of("merge", "pull", "request"), RuleChecks.toolWords("mergePullRequest"));
        assertEquals(List.of("merge", "pr"), RuleChecks.toolWords("merge-PR"));
        assertEquals(java.util.Set.of("fix", "ci", "s", "job"), RuleChecks.words("fix ci's job"));
    }
}
