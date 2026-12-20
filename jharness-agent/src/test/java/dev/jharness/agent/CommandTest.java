package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 035: slash commands from Markdown templates and JS files. */
class CommandTest {

    @TempDir
    Path tmp;

    private Session open(boolean trusted) throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(ws.resolve("a.txt"), "hello");
        return Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).trusted(trusted),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns));
    }

    private Path user() throws Exception {
        return Files.createDirectories(tmp.resolve("home/.jharness/commands"));
    }

    @Test
    void templatesAndScripts() throws Exception {
        Files.writeString(
                user().resolve("greet.md"), "---\ndescription: say hello\n---\nSay hello to $ARGUMENTS, then stop.\n");
        Files.writeString(user().resolve("plain.md"), "Explain the build.\nMore lines.\n");
        Files.writeString(
                user().resolve("peek.js"),
                "const description = 'show a.txt';\nfunction run(args) { return {print: api.readFile('a.txt') + ' ' + args}; }");
        Files.writeString(user().resolve("ask.js"), "function run(args) { return 'Fix ' + args; }");
        Files.writeString(user().resolve("quiet.js"), "function run(args) { }");
        Files.writeString(user().resolve("boom.js"), "function run(args) { throw new Error('nope'); }");
        try (Session s = open(false)) {
            CommandRunner c = s.commands();
            assertEquals("Say hello to Bob, then stop.", c.run("greet", "Bob").prompt());
            assertEquals("say hello", c.get("greet").description());
            assertEquals(
                    "Explain the build.",
                    c.get("plain").description(),
                    "the first line describes a template without front matter");
            assertEquals("hello src/", c.run("peek", "src/").print());
            assertEquals("show a.txt", c.get("peek").description());
            assertEquals("Fix the login bug", c.run("ask", "the login bug").prompt());
            var none = c.run("quiet", "");
            assertNull(none.prompt());
            assertNull(none.print());
            assertTrue(assertThrows(IllegalStateException.class, () -> c.run("boom", ""))
                    .getMessage()
                    .contains("nope"));
            assertTrue(c.describe().stream().anyMatch(l -> l.contains("/c-greet") && l.contains("say hello")));
        }
    }

    @Test
    void badFilesAreReportedAndBuiltInNamesAreFine() throws Exception {
        Files.writeString(user().resolve("help.md"), "x");
        Files.writeString(user().resolve("Bad.md"), "x");
        Files.writeString(user().resolve("norun.js"), "const x = 1;");
        Files.writeString(user().resolve("syntax.js"), "function run( {");
        Files.writeString(user().resolve("twice.md"), "a");
        Files.writeString(user().resolve("twice.js"), "function run() { return 'b'; }");
        try (Session s = open(false)) {
            var e = s.commands().errors();
            assertFalse(e.containsKey("~/.jharness/commands/help.md"), "spec 069: /c-help is no clash: " + e);
            assertTrue(e.get("~/.jharness/commands/Bad.md").contains("command names"), e.toString());
            assertTrue(e.get("~/.jharness/commands/norun.js").contains("no run(args)"), e.toString());
            assertTrue(e.get("~/.jharness/commands/syntax.js").contains("doesn't run"), e.toString());
            assertTrue(e.get("~/.jharness/commands/twice.md").contains("defined twice"), e.toString());
            assertNotNull(
                    s.commands().get("help"), "spec 069: a built-in's name is fine, since the command is /c-help");
        }
    }

    /** Spec 161 (threat model T-45): a user command that other users can write is refused, so another local user can't plant one. */
    @Test
    void aUserCommandOthersCanWriteIsRefused() throws Exception {
        Path f = Files.writeString(user().resolve("planted.js"), "function run(args) { return 'planted'; }");
        Files.setPosixFilePermissions(f, java.nio.file.attribute.PosixFilePermissions.fromString("rw-rw-rw-"));
        Files.writeString(user().resolve("fine.md"), "fine");
        try (Session s = open(false)) {
            var e = s.commands().errors();
            assertTrue(e.get("~/.jharness/commands/planted.js").contains("others can write it"), e.toString());
            assertNull(s.commands().get("planted"));
            assertNotNull(s.commands().get("fine"), "other commands still load");
        }
    }

    /** Spec 179 (D-215): commands get the shared check: another owner, or a folder others can write, is refused; group write loads. */
    @Test
    void aUserCommandAnotherUserOwnsOrInAnOpenFolderIsRefused() throws Exception {
        Path f = Files.writeString(user().resolve("planted.js"), "function run(args) { return 'planted'; }");
        Files.setPosixFilePermissions(f, java.nio.file.attribute.PosixFilePermissions.fromString("rw-rw-r--"));
        String me = Files.getOwner(f).getName();
        try (Session s = open(false)) {
            assertNotNull(
                    s.commands().get("planted"),
                    "group write is allowed: " + s.commands().errors());
        }
        String was = System.getProperty("user.name");
        System.setProperty("user.name", "someone-else");
        try (Session s = open(false)) {
            String e = s.commands().errors().get("~/.jharness/commands/planted.js");
            assertTrue(
                    e != null && e.contains("belongs to " + me + ", not you") && e.contains("chown"),
                    s.commands().errors().toString());
            assertNull(s.commands().get("planted"));
        } finally {
            System.setProperty("user.name", was);
        }
        Files.setPosixFilePermissions(user(), java.nio.file.attribute.PosixFilePermissions.fromString("rwxrwxrwx"));
        try (Session s = open(false)) {
            assertEquals(
                    "others can write it or its folder; run chmod o-w on them",
                    s.commands().errors().get("~/.jharness/commands/planted.js"),
                    s.commands().errors().toString());
        }
    }

    /** Spec 041 AC-05: args lists come from front matter or a JS array. Spec 069: an alias's name is fine too. */
    @Test
    void aliasNamesAreFineAndArgsAreDeclared() throws Exception {
        Files.writeString(user().resolve("q.md"), "quick");
        Files.writeString(user().resolve("quit.js"), "function run() { return 'x'; }");
        Files.writeString(
                user().resolve("ship.md"),
                "---\ndescription: ship it\nargs: [patch, minor, \"major\"]\n---\nShip a $ARGUMENTS release.\n");
        Files.writeString(
                user().resolve("lint.js"),
                "const args = ['fix', 'check', 'fix'];\nfunction run(args) { return 'Lint: ' + args; }");
        Files.writeString(user().resolve("plain.md"), "No args here.");
        Files.writeString(user().resolve("wide.md"), "---\nargs: two words, ok\n---\nx");
        Path log;
        try (Session s = open(true)) {
            var r = s.commands();
            assertEquals("quick", r.run("q", "").prompt(), "spec 069: /c-q, no clash with /q");
            assertEquals(List.of("patch", "minor", "major"), r.get("ship").args());
            assertEquals(List.of("fix", "check"), r.get("lint").args(), "duplicates dropped");
            assertEquals(List.of(), r.get("plain").args());
            assertEquals("Lint: fix", r.run("lint", "fix").prompt(), "run(args) still gets the typed argument");
            assertTrue(
                    r.errors().get("~/.jharness/commands/wide.md").contains("one word"),
                    r.errors().toString());
            log = s.logPath();
        }
        var shadowed = dev.jharness.events.SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("command.shadowed"))
                .toList();
        assertEquals(0, shadowed.size(), "spec 069: nothing is shadowed any more");
    }

    @Test
    void projectCommandsOnlyInTrustedProjectsAndTheyReplaceTheUsers() throws Exception {
        Files.writeString(user().resolve("deploy.md"), "user deploy");
        Path p = Files.createDirectories(tmp.resolve("ws/.jharness/commands"));
        Files.writeString(p.resolve("deploy.md"), "project deploy");
        try (Session s = open(false)) {
            assertEquals("user deploy", s.commands().run("deploy", "").prompt());
        }
        try (Session s = open(true)) {
            assertEquals("project deploy", s.commands().run("deploy", "").prompt());
            assertEquals("project", s.commands().get("deploy").source());
        }
    }

    /** The shipped examples run. */
    @Test
    void theExampleCommandsWork() throws Exception {
        for (String f : List.of("review.md", "changed.js")) {
            Files.copy(
                    Path.of("..", "examples", ".jharness", "commands", f)
                            .toAbsolutePath()
                            .normalize(),
                    user().resolve(f));
        }
        try (Session s = open(false)) {
            CommandRunner c = s.commands();
            assertTrue(c.run("review", "in src/")
                    .prompt()
                    .startsWith("Review the uncommitted changes in this project in src/."));
            String changed = c.run("changed", "").print();
            assertTrue(changed.equals("No changes.") || !changed.isEmpty(), changed);
        }
    }
}
