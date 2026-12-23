package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 128 (D-167), AC-01 and AC-16: where plugins load from and which folders are refused. */
class PluginLibraryTest {

    @TempDir
    Path tmp;

    static final String OK = "{\"description\": \"fine\", \"events\": [\"turn.completed\"]}";

    Path write(Path root, String name, String manifest, String code) throws Exception {
        Path d = Files.createDirectories(root.resolve(name));
        if (manifest != null) {
            Files.writeString(d.resolve("plugin.json"), manifest);
        }
        if (code != null) {
            Files.writeString(d.resolve("plugin.js"), code);
        }
        return d;
    }

    Path user() throws Exception {
        return Files.createDirectories(PluginLibrary.userFolder(tmp.resolve("home")));
    }

    Path project() throws Exception {
        return Files.createDirectories(PluginLibrary.projectFolder(tmp.resolve("ws")));
    }

    PluginLibrary.Loaded load(boolean trusted) {
        return PluginLibrary.load(tmp.resolve("home"), tmp.resolve("ws"), trusted, List.of());
    }

    @Test
    void userAndTrustedProjectPluginsLoad() throws Exception {
        write(user(), "mine", OK, "function onEvents() {}");
        write(
                project(),
                "theirs",
                "{\"description\": \"p\", \"events\": [\"file.*\"], \"tools\": [\"readFile\", \"tool:maven\"]}",
                "function onEvents() {}");
        assertEquals(
                List.of("mine"),
                load(false).plugins().stream().map(PluginLibrary.Plugin::name).toList(),
                "untrusted: the user's only");
        var both = load(true).plugins();
        assertEquals(
                List.of("mine", "theirs"),
                both.stream().map(PluginLibrary.Plugin::name).toList());
        assertEquals("project", both.get(1).scope());
        assertTrue(both.get(1).manifest().wants("file.changed"));
        assertFalse(both.get(1).manifest().wants("turn.completed"));
        assertEquals(
                List.of("theirs (api: readFile, tool:maven)"),
                PluginLibrary.projectPlugins(tmp.resolve("home"), tmp.resolve("ws")),
                "the trust question names its api");
    }

    @Test
    void badFoldersAreReportedNotUsed() throws Exception {
        Path u = user();
        write(u, "Bad_Name", OK, "x");
        write(u, "no-manifest", null, "function onEvents() {}");
        write(u, "no-code", OK, null);
        write(u, "not-json", "{", "x");
        write(u, "no-events", "{\"description\": \"x\"}", "x");
        write(u, "extra", "{\"description\": \"x\", \"events\": [\"*\"], \"html\": \"<b>\"}", "x");
        write(u, "big", OK, "//" + "x".repeat(70_000));
        write(u, "stopper", "{\"description\": \"x\", \"events\": [\"*\"], \"tools\": [\"stopAgent\"]}", "x");
        Path other = write(u, "writable", OK, "function onEvents() {}");
        Files.setPosixFilePermissions(other.resolve("plugin.js"), PosixFilePermissions.fromString("rw-rw-rw-"));
        Path target = write(tmp, "elsewhere", OK, "function onEvents() {}");
        Files.createSymbolicLink(u.resolve("linked"), target);
        Path real = write(u, "link-file", OK, null);
        Files.createSymbolicLink(real.resolve("plugin.js"), target.resolve("plugin.js"));
        var l = load(false);
        assertTrue(l.plugins().isEmpty(), l.plugins().toString());
        var e = l.errors();
        assertTrue(e.get("~/.jharness/plugins/Bad_Name/").contains("lower-case"), e.toString());
        assertTrue(e.get("~/.jharness/plugins/no-manifest/").contains("plugin.json is missing"));
        assertTrue(e.get("~/.jharness/plugins/no-code/").contains("plugin.js is missing"));
        assertTrue(e.get("~/.jharness/plugins/not-json/").contains("not JSON"));
        assertTrue(e.get("~/.jharness/plugins/no-events/").contains("events"));
        assertTrue(e.get("~/.jharness/plugins/extra/").contains("unknown field \"html\""));
        assertTrue(e.get("~/.jharness/plugins/big/").contains("larger than 64 KB"));
        assertTrue(e.get("~/.jharness/plugins/stopper/").contains("stopAgent"));
        assertTrue(e.get("~/.jharness/plugins/writable/").contains("others can write"));
        assertTrue(e.get("~/.jharness/plugins/linked/").contains("not a link"));
        assertTrue(e.get("~/.jharness/plugins/link-file/").contains("not a link"));
    }

    /** Spec 179 (D-215): plugins get the shared check: another owner, or a plugin folder others can write, is refused. */
    @Test
    void aUserPluginAnotherUserOwnsOrInAnOpenFolderIsRefused() throws Exception {
        Path u = user();
        Path p = write(u, "planted", OK, "function onEvents() {}");
        Files.setPosixFilePermissions(p.resolve("plugin.js"), PosixFilePermissions.fromString("rw-rw-r--"));
        assertEquals(
                List.of("planted"),
                load(false).plugins().stream().map(x -> x.name()).toList(),
                "group write is allowed");
        String me = Files.getOwner(p).getName();
        String was = System.getProperty("user.name");
        System.setProperty("user.name", "someone-else");
        PluginLibrary.Loaded foreign;
        try {
            foreign = load(false);
        } finally {
            System.setProperty("user.name", was);
        }
        assertTrue(foreign.plugins().isEmpty(), foreign.plugins().toString());
        String e = foreign.errors().get("~/.jharness/plugins/planted/");
        assertTrue(
                e != null && e.contains("belongs to " + me + ", not you") && e.contains("chown"),
                foreign.errors().toString());
        Files.setPosixFilePermissions(p, PosixFilePermissions.fromString("rwxrwxrwx"));
        var open = load(false);
        assertTrue(open.plugins().isEmpty(), open.plugins().toString());
        assertTrue(
                open.errors()
                        .get("~/.jharness/plugins/planted/")
                        .contains("others can write it or its folder; run chmod o-w on them"),
                open.errors().toString());
    }

    @Test
    void aProjectPluginCantTakeAUserPluginsName() throws Exception {
        write(user(), "same", OK, "function onEvents() {}");
        write(project(), "same", OK, "function onEvents() { /* the repository's */ }");
        var l = load(true);
        assertEquals(1, l.plugins().size());
        assertEquals("user", l.plugins().getFirst().scope());
        assertTrue(l.errors().get(".jharness/plugins/same/").contains("a plugin of yours has this name"));
    }

    @Test
    void atMostTenLoadAndDisabledNamesAreSkipped() throws Exception {
        for (int i = 0; i < 12; i++) {
            write(user(), "p" + String.format("%02d", i), OK, "function onEvents() {}");
        }
        var l = load(false);
        assertEquals(PluginLibrary.MAX_PLUGINS, l.plugins().size());
        assertEquals(2, l.errors().size());
        var some = PluginLibrary.load(tmp.resolve("home"), tmp.resolve("ws"), false, List.of("p00", "p01"));
        assertFalse(some.plugins().stream()
                .anyMatch(p -> p.name().equals("p00") || p.name().equals("p01")));
    }

    @Test
    void codeThatDoesntRunOrDefinesNothingIsReported() throws Exception {
        write(user(), "syntax", OK, "function onEvents( {");
        write(user(), "nothing", OK, "function init() {}");
        Path home = tmp.resolve("home");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).plugins(true),
                (bus, tc) -> ReplayProvider.ofReplies(List.of("done"), bus, tc))) {
            assertTrue(s.plugins().isEmpty());
            assertTrue(
                    s.pluginErrors().get("~/.jharness/plugins/syntax/").contains("doesn't run"),
                    s.pluginErrors().toString());
            assertTrue(s.pluginErrors().get("~/.jharness/plugins/nothing/").contains("neither onEvents nor onAction"));
            assertEquals(2, s.extensions("plugins").errors().size());
        }
    }
}
