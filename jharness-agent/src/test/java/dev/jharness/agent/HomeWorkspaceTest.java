package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Release test 4, F-A06: with the home folder as the workspace, {@code ~/.jharness} is the user's and never the project's,
 * for every kind of file in it; and nothing of a real project becomes the user's.
 */
class HomeWorkspaceTest {

    @TempDir
    Path tmp;

    private final List<Operation> asked = new ArrayList<>();
    private ReplayProvider replay;

    private static void write(Path f, String text) throws Exception {
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
    }

    /** One file of every kind in {@code root}'s {@code .jharness}. */
    private static void fill(Path root, String name) throws Exception {
        Path j = root.resolve(".jharness");
        write(j.resolve("agents/" + name + "/agent.json"), "{\"description\": \"d\"}");
        write(j.resolve("skills/" + name + "/SKILL.md"), "---\nname: " + name + "\ndescription: d\n---\nBody.\n");
        write(j.resolve("functions/" + name + ".js"), "// d\nfunction " + name + "() { return 1; }\n");
        write(j.resolve("hooks/" + name + ".js"), "function preTool(call) { return null; }");
        write(j.resolve("commands/" + name + ".md"), "Say hello.");
        write(j.resolve("plugins/" + name + "/plugin.json"), "{\"description\": \"d\", \"events\": [\"file.*\"]}");
        write(j.resolve("plugins/" + name + "/plugin.js"), "function onEvents() {}");
    }

    private Session open(Path home, Path ws, boolean trusted, String... replies) throws Exception {
        return Session.open(
                home,
                ws,
                Settings.layered(home, ws, trusted, null).settings(),
                Session.Access.prompter(op -> {
                            asked.add(op);
                            // No connection is needed, only the question.
                            return op.kind() == Operation.Kind.NETWORK ? Prompter.Answer.DENY : Prompter.Answer.ONCE;
                        })
                        .trusted(trusted)
                        .plugins(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private static final List<String> KINDS = List.of("agents", "skills", "functions", "hooks", "commands", "plugins");

    @Test
    void everyKindLoadsOnceAndAsTheUsers() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        fill(home, "mine");
        Path link = Files.createSymbolicLink(tmp.resolve("link"), home);
        for (Path ws : List.of(home, link, tmp.resolve("link/../home"))) {
            Path log;
            try (Session s = open(home, ws, true)) {
                log = s.logPath();
                for (String kind : KINDS) {
                    Session.ExtensionDetail d = s.extension(kind, "mine");
                    assertNotNull(d, kind);
                    assertTrue(d.path().startsWith("~/.jharness/"), kind + ": " + d.path());
                    assertEquals(1, s.extensionNames(kind).size(), kind + ": " + s.extensionNames(kind));
                }
                assertEquals(java.util.Map.of(), s.pluginErrors(), "the same plugin isn't refused as a project's");
                assertEquals(List.of(), s.pluginChanges());
                assertEquals(List.of(), s.extensionChanges("hooks"));
            }
            JsonNode hooks = SessionLog.read(log).stream()
                    .filter(e -> e.get("type").asText().equals("hooks.loaded"))
                    .findFirst()
                    .orElseThrow()
                    .get("hooks");
            assertEquals(1, hooks.size(), "a hook runs once: " + hooks);
        }
    }

    @Test
    void anUntrustedHomeKeepsTheUsersFiles() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        fill(home, "mine");
        try (Session s = open(home, home, false)) {
            for (String kind : KINDS) {
                assertTrue(s.extension(kind, "mine").path().startsWith("~/.jharness/"), kind);
            }
            assertEquals(List.of(), s.pluginChanges(), "no plugin of the user's is held back as a project's");
        }
    }

    /** What the user is asked, and where a save for the project goes: a file there counts in every project. */
    @Test
    void aSaveForTheProjectInTheHomeFolderIsNamedAsTheUsers() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        try (Session s = open(home, home, true, "```js\n" + """
                api.saveSkill({name: 'k', description: 'd', body: 'Body.'});
                api.saveCommand({name: 'c', text: 'Say hello.', scope: 'project'});
                api.saveFunction({name: 'f', description: 'd', code: 'function f() { return 1; }'});
                api.saveAgent({name: 'a', description: 'd'});
                'saved'
                """ + "```", "done")) {
            s.turn("go", d -> {});
            List<String> summaries = asked.stream().map(Operation::summary).toList();
            assertEquals(
                    4,
                    summaries.size(),
                    summaries + " "
                            + replay.requests().getLast().messages().getLast().content());
            for (String x : summaries) {
                assertTrue(x.contains("~/.jharness/"), x);
            }
            assertTrue(Files.isRegularFile(home.resolve(".jharness/skills/k/SKILL.md")));
            assertEquals(MountStore.Scope.USER, s.mounts().defaultScope());
        }
    }

    /** The network question, too, says that "always" there counts in every project. */
    @Test
    void aNetworkQuestionInTheHomeFolderNamesEveryProject() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        for (Path in : List.of(home, ws)) {
            asked.clear();
            // An address nobody answers at: the question comes before the connection.
            try (Session s = open(
                    home,
                    in,
                    true,
                    "```js\ntry { api.http({url: 'http://192.0.2.1:9/'}); } catch (e) { }\n'asked'\n```",
                    "done")) {
                s.turn("go", d -> {});
            }
            List<String> always = asked.stream()
                    .filter(o -> o.kind() == Operation.Kind.NETWORK)
                    .map(o -> o.detail().path("always").asText("for this project"))
                    .toList();
            assertEquals(List.of(in.equals(home) ? "for every project" : "for this project"), always);
        }
    }

    /** A trusted project that links to the user's settings: a plain /mount lasts the session and changes no file. */
    @Test
    void aMountIsNotSavedThroughAProjectsLink() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path settings = home.resolve(".jharness/settings.json");
        write(settings, "{}");
        Path whole = Files.createDirectories(tmp.resolve("whole"));
        Files.createSymbolicLink(whole.resolve(".jharness"), home.resolve(".jharness"));
        Path part = Files.createDirectories(tmp.resolve("part/.jharness")).getParent();
        Files.createSymbolicLink(part.resolve(".jharness/settings.json"), settings);
        Path docs = Files.createDirectories(tmp.resolve("docs"));
        for (Path ws : List.of(whole, part)) {
            try (Session s = open(home, ws, true)) {
                MountStore m = s.mounts();
                assertEquals(MountStore.Scope.SESSION, m.defaultScope(), ws.toString());
                assertTrue(m.add(m.check(docs.toString()), m.defaultScope(), "user")
                        .said()
                        .endsWith("for this session."));
                assertEquals("{}", Files.readString(settings), ws.toString());
            }
        }
    }

    /** The untrusted side: a project's files load only when trusted, and stay the project's. */
    @Test
    void aRealProjectsFilesStayTheProjects() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(home.resolve("src/project"));
        fill(home, "mine");
        fill(ws, "theirs");
        try (Session s = open(home, ws, false)) {
            for (String kind : KINDS) {
                assertFalse(s.extensionNames(kind).contains("theirs"), kind + " of an untrusted project");
            }
            assertEquals(
                    List.of("untrusted"),
                    s.pluginChanges().stream().map(ExtensionChange::what).toList());
        }
        try (Session s = open(home, ws, true)) {
            for (String kind : KINDS) {
                assertTrue(s.extension(kind, "theirs").path().startsWith(".jharness/"), kind);
                assertTrue(s.extension(kind, "mine").path().startsWith("~/.jharness/"), kind);
            }
            assertEquals(MountStore.Scope.PROJECT, s.mounts().defaultScope());
        }
    }

    /** A project that links to the user's folder brings nothing, gets nothing, and is never written through. */
    @Test
    void aProjectsLinkToTheUsersFolderGivesItNothing() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        fill(home, "mine");
        Path whole = Files.createDirectories(tmp.resolve("whole"));
        Files.createSymbolicLink(whole.resolve(".jharness"), home.resolve(".jharness"));
        Path part = Files.createDirectories(tmp.resolve("part/.jharness")).getParent();
        Files.createSymbolicLink(part.resolve(".jharness/skills"), home.resolve(".jharness/skills"));
        write(part.resolve(".jharness/hooks/theirs.js"), "function preTool(call) { return null; }");
        for (Path ws : List.of(whole, part)) {
            asked.clear();
            try (Session s = open(home, ws, true, "```js\n" + """
                    let r = 'saved';
                    try { api.saveSkill({name: 'k', description: 'd', body: 'Body.'}); } catch (e) { r = e.message; }
                    r
                    """ + "```", "done")) {
                assertTrue(s.extension("skills", "mine").path().startsWith("~/.jharness/"));
                s.turn("go", d -> {});
                String result = replay.requests().getLast().messages().getLast().content();
                assertTrue(result.contains("is a link"), result);
                assertFalse(Files.exists(home.resolve(".jharness/skills/k")));
                assertEquals(List.of(), asked, "nothing to ask: it is refused first");
                if (ws.equals(part)) {
                    assertTrue(s.extension("hooks", "theirs").path().startsWith(".jharness/"), "the rest is its own");
                }
            }
        }
    }

    @Test
    void settingsAndNetworkRulesCountOnce() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        write(
                home.resolve(".jharness/settings.json"),
                "{\"git\": {\"credentials\": {\"github.com\": \"T\"}}, \"files\": {\"deny\": [\"x/**\"]}, \"permissions\": {\"mode\": \"accept-edits\"}}");
        for (boolean trusted : new boolean[] {true, false}) {
            Settings.Layered l = Settings.layered(home, home, trusted, null);
            assertEquals(List.of(), l.ignored(), "nothing of the user's is ignored as a project's");
            assertEquals("accept-edits", l.settings().permissions().mode());
            assertEquals(List.of("x/**"), l.settings().files().deny());
        }
        // A real project's settings are still cut to what a project may set.
        Path ws = Files.createDirectories(tmp.resolve("ws/.jharness")).getParent();
        write(
                ws.resolve(".jharness/settings.json"),
                Json.write(Json.parse("{\"git\": {\"credentials\": {\"e.test\": \"T\"}}}")));
        assertEquals(List.of("git"), Settings.layered(home, ws, true, null).ignored());
    }

    /** A notice published while the screen takes over is shown once: neither lost nor shown twice. */
    @Test
    void theHandOverToTheScreenLosesNoNotice() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        for (int round = 0; round < 30; round++) {
            try (Session s = open(home, home, true)) {
                List<String> seen = new java.util.concurrent.CopyOnWriteArrayList<>();
                List<String> sent = new java.util.concurrent.CopyOnWriteArrayList<>();
                var stop = new java.util.concurrent.atomic.AtomicBoolean();
                Thread t = Thread.ofPlatform().start(() -> {
                    for (int i = 0; !stop.get(); i++) {
                        s.bus()
                                .publish(
                                        dev.jharness.events.Origin.main(0),
                                        "session.log_notice",
                                        Json.object().put("notice", "n" + i));
                        sent.add("n" + i);
                    }
                });
                while (sent.size() < 20) {
                    Thread.onSpinWait();
                }
                List<String> before = s.showOn(e -> {
                    if (e.type().equals("session.log_notice")) {
                        seen.add(e.body().path("notice").asText());
                    }
                });
                int now = sent.size();
                while (sent.size() < now + 20) {
                    Thread.onSpinWait();
                }
                stop.set(true);
                t.join();
                List<String> all = new java.util.ArrayList<>(before);
                all.removeIf(n -> !n.matches("n\\d+"));
                all.addAll(seen);
                assertEquals(sent, all, "round " + round);
            }
        }
    }

    private interface Change {
        void run() throws Exception;
    }

    /** A session whose one question is answered yes, after {@code meanwhile} changed the files it is about. */
    private String answeredAfter(Path home, Path ws, String code, Change meanwhile) throws Exception {
        asked.clear();
        try (Session s = Session.open(
                home,
                ws,
                Settings.layered(home, ws, true, null).settings(),
                Session.Access.prompter(op -> {
                            asked.add(op);
                            try {
                                meanwhile.run();
                            } catch (Exception e) {
                                throw new IllegalStateException(e);
                            }
                            return Prompter.Answer.ONCE;
                        })
                        .trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(
                        List.of("```js\ntry { " + code + " } catch (e) { 'refused: ' + e.message }\n```", "done"),
                        bus,
                        turns))) {
            s.turn("go", d -> {});
            assertEquals(1, asked.size(), "asked once: " + asked);
            mounted = s.mounts().list();
        }
        return replay.requests().getLast().messages().getLast().content();
    }

    private List<MountStore.Mount> mounted = List.of();

    private static String mount(Path p) {
        return "JSON.parse(api.requestMount({path: '" + p + "', reason: 'docs'})).result";
    }

    /** A yes to "for this session" is for the session, even when the link the question was about is a real file by then. */
    @Test
    void aMountForTheSessionIsNotSavedOnceTheLinkIsGone() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path users = home.resolve(".jharness/settings.json");
        write(users, "{}");
        Path projects = Files.createDirectories(tmp.resolve("ws/.jharness")).resolve("settings.json");
        Files.createSymbolicLink(projects, users);
        Path docs = Files.createDirectories(tmp.resolve("docs"));
        String said = answeredAfter(home, tmp.resolve("ws"), mount(docs), () -> {
            Files.delete(projects);
            Files.writeString(projects, "{}");
        });
        assertTrue(asked.getFirst().summary().endsWith("(for this session)"), asked.toString());
        assertEquals("{}", Files.readString(users), "not for every project");
        assertEquals("{}", Files.readString(projects), "nor for this one");
        assertTrue(said.contains("read-only for this session"), said);
        assertEquals(List.of(new MountStore.Mount(docs.toRealPath(), MountStore.Scope.SESSION)), mounted);
    }

    /** A yes to "saved in the project" that can't be saved there lasts the session, and the result says so. */
    @Test
    void aMountThatCanNotBeSavedAsAskedLastsTheSession() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path users = home.resolve(".jharness/settings.json");
        write(users, "{}");
        Path projects = Files.createDirectories(tmp.resolve("ws/.jharness")).resolve("settings.json");
        Path docs = Files.createDirectories(tmp.resolve("docs"));
        String said =
                answeredAfter(home, tmp.resolve("ws"), mount(docs), () -> Files.createSymbolicLink(projects, users));
        assertTrue(asked.getFirst().summary().contains("saved in .jharness/settings.json"), asked.toString());
        assertEquals("{}", Files.readString(users));
        assertTrue(said.contains("read-only for this session; it wasn't saved"), said);
        assertEquals(List.of(new MountStore.Mount(docs.toRealPath(), MountStore.Scope.SESSION)), mounted);
    }

    /** The folder mounted is the one the question named, not where its link leads after the yes. */
    @Test
    void aMountIsTheFolderTheQuestionNamed() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Path docs = Files.createDirectories(tmp.resolve("docs"));
        Path other = Files.createDirectories(tmp.resolve("other"));
        Path link = Files.createSymbolicLink(tmp.resolve("link"), docs);
        String said = answeredAfter(home, ws, mount(link), () -> {
            Files.delete(link);
            Files.createSymbolicLink(link, other);
        });
        assertTrue(said.contains("refused: "), said);
        assertEquals(List.of(), mounted);
    }

    /** Whose settings the project's file is, is read as it is now, not as it was when the session opened. */
    @Test
    void aMountsScopeFollowsTheFiles() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path users = home.resolve(".jharness/settings.json");
        write(users, "{}");
        Path projects = Files.createDirectories(tmp.resolve("ws/.jharness")).resolve("settings.json");
        Files.createSymbolicLink(projects, users);
        Path docs = Files.createDirectories(tmp.resolve("docs"));
        try (Session s = open(home, tmp.resolve("ws"), true)) {
            MountStore m = s.mounts();
            Files.delete(projects);
            assertEquals(MountStore.Scope.PROJECT, m.defaultScope());
            m.add(m.check(docs.toString()), m.defaultScope(), "user");
            assertEquals("{}", Files.readString(users));
            assertEquals(List.of(new MountStore.Mount(docs.toRealPath(), MountStore.Scope.PROJECT)), m.list());
            assertTrue(m.remove(docs.toString(), "user").contains("removed from .jharness/settings.json"));
        }
    }

    /** A mount for the session in a project whose folder is a link is taken back without an error. */
    @Test
    void aSessionMountIsRemovedInALinkedProject() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path other = Files.createDirectories(tmp.resolve("elsewhere"));
        write(other.resolve("settings.json"), "{}");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.createSymbolicLink(ws.resolve(".jharness"), other);
        Path docs = Files.createDirectories(tmp.resolve("docs"));
        try (Session s = open(home, ws, true)) {
            MountStore m = s.mounts();
            m.add(m.check(docs.toString()), m.defaultScope(), "user");
            assertEquals("Unmounted " + docs.toRealPath() + ".", m.remove(docs.toString(), "user"));
        }
    }

    /** A yes to deleting the project's file never deletes the user's of the same name, though the project's is gone by then. */
    @Test
    void aDeleteStaysWithTheFileTheQuestionNamed() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        fill(home, "both");
        fill(ws, "both");
        for (String[] k : new String[][] {
            {"deleteCommand", "commands/both.md"},
            {"deleteFunction", "functions/both.js"},
            {"deleteAgent", "agents/both/agent.json"}
        }) {
            String said = answeredAfter(
                    home,
                    ws,
                    "api." + k[0] + "({name: 'both'})",
                    () -> Files.delete(ws.resolve(".jharness").resolve(k[1])));
            assertTrue(asked.getFirst().summary().contains("(.jharness/"), asked.toString());
            assertTrue(Files.exists(home.resolve(".jharness").resolve(k[1])), k[0] + " deleted the user's file");
            assertTrue(said.contains("refused: "), k[0] + ": " + said);
        }
    }
}
