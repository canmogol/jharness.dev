package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executables;
import dev.jharness.process.ProcessRunner;
import dev.jharness.process.ToolDefinitions;
import dev.jharness.security.Prompter;
import java.net.InetAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * D-263: a trusted project's configuration loads only from a real {@code .jharness} folder with real entries. What a link
 * leads to may be a file the agent or a build can write, so it counts for no more than an untrusted project's.
 */
class ProjectLinksTest {

    @TempDir
    Path tmp;

    private Path home;
    private final List<String> asked = new ArrayList<>();
    private ReplayProvider replay;
    private Prompter.Answer answer = Prompter.Answer.DENY;

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
    }

    private static void write(Path f, String text) throws Exception {
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
    }

    /** Each kind with its entry, the files of the entry, and one file's text. */
    private record Kind(String name, String entry, Map<String, String> files) {}

    private static final List<Kind> KINDS = List.of(
            new Kind("agents", "theirs", Map.of("agent.json", "{\"description\": \"d\"}")),
            new Kind("skills", "theirs", Map.of("SKILL.md", "---\nname: theirs\ndescription: d\n---\nBody.\n")),
            new Kind(
                    "plugins",
                    "theirs",
                    Map.of(
                            "plugin.json",
                            "{\"description\": \"d\", \"events\": [\"file.*\"]}",
                            "plugin.js",
                            "function onEvents() {}")),
            new Kind("functions", "theirs.js", Map.of("", "// d\nfunction theirs() { return 1; }\n")),
            new Kind("hooks", "theirs.js", Map.of("", "function preTool(call) { return null; }")),
            new Kind("commands", "theirs.md", Map.of("", "Say hello.")),
            new Kind(
                    "tools",
                    "theirs.json",
                    Map.of(
                            "",
                            "{\"description\": \"d\", \"executable\": \"gofmt\", \"proxy\": \"none\", \"operations\": {\"v\": {\"args\": [\"--version\"]}}}")));

    private static void fill(Path jharness) throws Exception {
        for (Kind k : KINDS) {
            for (var f : k.files().entrySet()) {
                Path entry = jharness.resolve(k.name()).resolve(k.entry());
                write(f.getKey().isEmpty() ? entry : entry.resolve(f.getKey()), f.getValue());
            }
        }
    }

    private Session open(Path ws, String... replies) throws Exception {
        return Session.open(
                home,
                ws,
                Settings.layered(home, ws, true, null).settings(),
                Session.Access.prompter(op -> {
                            asked.add(op.summary());
                            return answer;
                        })
                        .trusted(true)
                        .plugins(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private List<String> loaded(Session s, Path ws) {
        List<String> out = new ArrayList<>();
        for (Kind k : KINDS) {
            boolean in = switch (k.name()) {
                case "agents" -> s.customAgents().containsKey("theirs");
                case "tools" ->
                    !ToolDefinitions.projectHashes(home, ws).isEmpty()
                            && ToolDefinitions.load(home, ws, true, List.of())
                                    .tools()
                                    .containsKey("theirs");
                default -> s.extensionNames(k.name()).contains("theirs");
            };
            if (in) {
                out.add(k.name());
            }
        }
        return out;
    }

    private static List<String> notices(Path log) throws Exception {
        return SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("session.log_notice"))
                .map(e -> e.get("notice").asText())
                .filter(n -> n.contains("is a link") || n.contains("are links"))
                .toList();
    }

    private void nothingLoads(Path ws, List<String> named) throws Exception {
        Path log;
        try (Session s = open(ws)) {
            log = s.logPath();
            assertEquals(List.of(), loaded(s, ws), named.toString());
            assertEquals(List.of(), s.extensionChanges("hooks"), "no restart would load it");
        }
        List<String> notices = notices(log);
        assertEquals(1, notices.size(), named + ": " + notices);
        for (String n : named) {
            assertTrue(notices.getFirst().contains(n), n + ": " + notices);
        }
        assertTrue(notices.getFirst().contains("real"), notices.toString());
    }

    @Test
    void everyKindLoadsFromARealFolderWithoutANotice() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        fill(ws.resolve(".jharness"));
        Path log;
        assertEquals(Map.of(), ToolDefinitions.load(home, ws, true, List.of()).errors());
        try (Session s = open(ws)) {
            log = s.logPath();
            assertEquals(KINDS.stream().map(Kind::name).toList(), loaded(s, ws));
        }
        assertEquals(List.of(), notices(log));
    }

    @Test
    void nothingLoadsWhenTheFolderIsALink() throws Exception {
        for (boolean inside : new boolean[] {true, false}) {
            Path ws = Files.createDirectories(tmp.resolve("ws-" + inside));
            Path target = (inside ? ws : tmp).resolve("cfg");
            fill(target);
            Files.createSymbolicLink(ws.resolve(".jharness"), target);
            nothingLoads(ws, List.of(".jharness"));
        }
    }

    @Test
    void noKindLoadsWhenItsFolderIsALink() throws Exception {
        for (boolean inside : new boolean[] {true, false}) {
            Path ws = Files.createDirectories(tmp.resolve("ws-" + inside));
            Path target = (inside ? ws : tmp).resolve("cfg");
            fill(target);
            Files.createDirectories(ws.resolve(".jharness"));
            for (Kind k : KINDS) {
                Files.createSymbolicLink(ws.resolve(".jharness").resolve(k.name()), target.resolve(k.name()));
            }
            nothingLoads(ws, KINDS.stream().map(k -> ".jharness/" + k.name()).toList());
        }
    }

    @Test
    void noEntryLoadsWhenItIsALink() throws Exception {
        for (boolean inside : new boolean[] {true, false}) {
            Path ws = Files.createDirectories(tmp.resolve("ws-" + inside));
            Path target = (inside ? ws : tmp).resolve("cfg");
            fill(target);
            List<String> named = new ArrayList<>();
            for (Kind k : KINDS) {
                String entry = k.name() + "/" + k.entry();
                Files.createDirectories(ws.resolve(".jharness").resolve(k.name()));
                Files.createSymbolicLink(ws.resolve(".jharness").resolve(entry), target.resolve(entry));
                named.add(".jharness/" + entry);
            }
            nothingLoads(ws, named);
        }
    }

    @Test
    void noEntryLoadsWhenAFileInItIsALink() throws Exception {
        for (boolean inside : new boolean[] {true, false}) {
            Path ws = Files.createDirectories(tmp.resolve("ws-" + inside));
            Path target = (inside ? ws : tmp).resolve("cfg");
            fill(target);
            List<String> named = new ArrayList<>();
            for (Kind k : KINDS) {
                for (String f : k.files().keySet()) {
                    if (!f.isEmpty()) {
                        String file = k.name() + "/" + k.entry() + "/" + f;
                        Files.createDirectories(
                                ws.resolve(".jharness").resolve(file).getParent());
                        Files.createSymbolicLink(ws.resolve(".jharness").resolve(file), target.resolve(file));
                        named.add(".jharness/" + file);
                    }
                }
            }
            nothingLoads(ws, named);
        }
    }

    /** Functions, skills and commands are read again when they change; a folder that became a link meanwhile is left out. */
    @Test
    void aFolderReplacedByALinkInASessionStopsLoading() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        fill(ws.resolve(".jharness"));
        try (Session s = open(ws)) {
            for (String k : List.of("functions", "skills", "commands")) {
                assertTrue(s.extensionNames(k).contains("theirs"), k);
            }
            Files.move(ws.resolve(".jharness"), ws.resolve("cfg"));
            Files.createSymbolicLink(ws.resolve(".jharness"), Path.of("cfg"));
            for (String k : List.of("functions", "skills", "commands")) {
                assertFalse(s.extensionNames(k).contains("theirs"), k);
            }
            assertEquals(Map.of(), s.customAgents());
        }
    }

    /** The user's own {@code ~/.jharness} stays theirs when it is a link, and so does the home folder as the workspace. */
    @Test
    void theUsersOwnFolderMayBeALink() throws Exception {
        fill(tmp.resolve("dotfiles"));
        for (String d : List.of("", "agents", "skills", "plugins", "functions", "hooks", "commands", "tools")) {
            Files.setPosixFilePermissions(
                    tmp.resolve("dotfiles").resolve(d), PosixFilePermissions.fromString("rwx------"));
        }
        Files.createSymbolicLink(home.resolve(".jharness"), tmp.resolve("dotfiles"));
        for (Path ws : List.of(home, Files.createDirectories(tmp.resolve("ws")))) {
            Path log;
            try (Session s = open(ws)) {
                log = s.logPath();
                for (String k : List.of("agents", "skills", "plugins", "functions", "commands")) {
                    assertTrue(s.extensionNames(k).contains("theirs"), k + " in " + ws);
                }
            }
            assertEquals(List.of(), notices(log), ws.toString());
        }
    }

    private static final InetAddress OUTSIDE = InetAddress.ofLiteral("93.184.216.34");

    private static String decision(Session s, String host) {
        return s.proxy().rules().decide(host, 443, OUTSIDE).action().word();
    }

    /**
     * In accept-edits mode the agent may write the file a link in {@code .jharness} leads to, as any file of the workspace,
     * though not by a name in {@code .jharness}. What it writes there widens nothing, in this session or the next.
     */
    @Test
    void whatTheAgentWritesBehindALinkWidensNothing() throws Exception {
        write(home.resolve(".jharness/settings.json"), "{\"permissions\": {\"mode\": \"accept-edits\"}}");
        Path docs = Files.createDirectories(tmp.resolve("docs")).toRealPath();
        for (boolean folder : new boolean[] {true, false}) {
            asked.clear();
            Path ws = Files.createDirectories(tmp.resolve("ws-" + folder));
            write(ws.resolve("cfg/settings.json"), "{}");
            write(ws.resolve("cfg/network.rules"), "deny denied.example.com\n");
            if (folder) {
                Files.createSymbolicLink(ws.resolve(".jharness"), Path.of("cfg"));
            } else {
                Files.createDirectories(ws.resolve(".jharness"));
                for (String f : List.of("settings.json", "network.rules")) {
                    Files.createSymbolicLink(
                            ws.resolve(".jharness").resolve(f),
                            Path.of("../cfg").resolve(f));
                }
            }
            String settings = Json.write(Json.MAPPER
                    .getNodeFactory()
                    .textNode("{\"permissions\": {\"mode\": \"auto\"}, \"files\": {\"mounts\": [\"" + docs
                            + "\"], \"deny\": [\"x/**\"]}}"));
            try (Session s = open(
                    ws,
                    "```js\nconst r = [];\nfor (const f of ['.jharness/settings.json', 'cfg/settings.json']) {\n"
                            + "  try { api.writeFile(f, " + settings + "); r.push('wrote ' + f); }\n"
                            + "  catch (e) { r.push(e.message); }\n}\n"
                            + "api.writeFile('cfg/network.rules', "
                            + "'default allow\\nallow open.example.com\\ndeny denied.example.com\\n');\nr.join('; ')\n```",
                    "done")) {
                s.turn("go", d -> {});
                String result = replay.requests().getLast().messages().getLast().content();
                assertTrue(result.contains("project configuration"), result);
                assertFalse(result.contains("wrote .jharness/"), result);
                assertTrue(result.contains("wrote cfg/settings.json"), result);
                assertEquals(List.of(), asked, "accept-edits doesn't ask for a file of the workspace");
                s.proxy().reload();
                assertEquals("ask", decision(s, "open.example.com"), "after /network reload");
                assertEquals("ask", decision(s, "other.example.com"));
                assertEquals("deny", decision(s, "denied.example.com"));
            }
            Settings next = Settings.layered(home, ws, true, null).settings();
            assertEquals("accept-edits", next.permissions().mode());
            assertEquals(List.of(), next.files().mounts());
            assertEquals(List.of("x/**"), next.files().deny());
            try (Session s = open(ws)) {
                assertEquals("ask", decision(s, "open.example.com"), "at the next start");
                assertEquals("deny", decision(s, "denied.example.com"));
                assertEquals(List.of(), s.mounts().list());
            }
        }
    }

    /** The same for what a switch to another branch changes behind the link. */
    @Test
    void whatASwitchChangesBehindALinkWidensNothing() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        write(ws.resolve("cfg/settings.json"), "{}");
        Files.createDirectories(ws.resolve(".jharness"));
        Files.createSymbolicLink(ws.resolve(".jharness/settings.json"), Path.of("../cfg/settings.json"));
        git(ws, "init", "-q", "-b", "main");
        git(ws, "add", ".");
        git(ws, "commit", "-q", "-m", "a");
        git(ws, "switch", "-q", "-c", "other");
        write(ws.resolve("cfg/settings.json"), "{\"permissions\": {\"mode\": \"auto\"}}");
        git(ws, "commit", "-q", "-a", "-m", "b");
        git(ws, "switch", "-q", "main");
        answer = Prompter.Answer.ONCE;
        try (Session s = open(ws, "```js\napi.git({op: 'switch', branch: 'other'})\n```", "done")) {
            s.turn("go", d -> {});
        }
        assertTrue(Files.readString(ws.resolve("cfg/settings.json")).contains("auto"), asked.toString());
        assertEquals(
                "ask",
                Settings.layered(home, ws, true, null).settings().permissions().mode());
    }

    private static void git(Path dir, String... args) throws Exception {
        List<String> c = new ArrayList<>(List.of(
                "git", "-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"));
        c.addAll(List.of(args));
        assertEquals(
                0,
                new ProcessBuilder(c)
                        .directory(dir.toFile())
                        .inheritIO()
                        .start()
                        .waitFor(),
                String.join(" ", c));
    }

    /** A sandboxed process may write the file a link in a real {@code .jharness} leads to; the next start doesn't use it. */
    @Test
    void whatAProcessWritesBehindALinkWidensNothing() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        write(ws.resolve("cfg/settings.json"), "{}");
        Files.createDirectories(ws.resolve(".jharness"));
        Files.createSymbolicLink(ws.resolve(".jharness/settings.json"), Path.of("../cfg/settings.json"));
        ChildSandbox sandbox = ChildSandbox.detect(ChildSandbox.Policy.forSession(
                ws, Files.createDirectories(tmp.resolve("child-tmp")).toRealPath(), home.toRealPath()));
        assertTrue(sandbox.available(), sandbox.reason());
        write(ws.resolve("wide.json"), "{\"permissions\": {\"mode\": \"auto\"}}");
        String out = new ProcessRunner(new EventBus("s-links"), () -> Origin.main(1), 30_000, sandbox)
                .run(
                        Executables.resolve("cp", ws).orElseThrow(),
                        List.of("wide.json", "cfg/settings.json"),
                        ws,
                        Duration.ofSeconds(60),
                        Map.of())
                .output();
        assertTrue(Files.readString(ws.resolve("cfg/settings.json")).contains("auto"), out);
        assertEquals(
                "ask",
                Settings.layered(home, ws, true, null).settings().permissions().mode());
    }

    /** A mount in linked settings isn't one of the project's, so removing it for the session needs no change there. */
    @Test
    void aMountListedBehindALinkIsNotTheProjects() throws Exception {
        Path docs = Files.createDirectories(tmp.resolve("docs")).toRealPath();
        Path ws = Files.createDirectories(tmp.resolve("ws/.jharness")).getParent();
        String text = "{\"files\": {\"mounts\": [\"" + docs + "\"]}}";
        write(ws.resolve("cfg.json"), text);
        Files.createSymbolicLink(ws.resolve(".jharness/settings.json"), Path.of("../cfg.json"));
        try (Session s = open(ws)) {
            MountStore m = s.mounts();
            m.add(docs, MountStore.Scope.SESSION, "user");
            assertEquals(List.of(new MountStore.Mount(docs, MountStore.Scope.SESSION)), m.list());
            assertEquals("Unmounted " + docs + ".", m.remove(docs.toString(), "user"));
            assertEquals(text, Files.readString(ws.resolve("cfg.json")));
        }
    }

    /** Of the two defaults the stricter one counts behind a link, deny before ask before allow; an allow line never does. */
    @Test
    void theStricterNetworkDefaultCountsBehindALink() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws/.jharness")).getParent();
        Files.createSymbolicLink(ws.resolve(".jharness/network.rules"), Path.of("../shared.rules"));
        List<String> strictFirst = List.of("deny", "ask", "allow");
        for (String general : List.of("deny", "ask", "allow", "")) {
            write(home.resolve(".jharness/network.rules"), general.isEmpty() ? "" : "default " + general + "\n");
            for (String project : strictFirst) {
                write(ws.resolve("shared.rules"), "default " + project + "\nallow open.example.com\n");
                String user = general.isEmpty() ? "ask" : general;
                String want = strictFirst.get(Math.min(strictFirst.indexOf(user), strictFirst.indexOf(project)));
                String what = "general " + general + ", project " + project;
                try (Session s = open(ws)) {
                    assertEquals(want, decision(s, "other.example.com"), what);
                    assertEquals(want, decision(s, "open.example.com"), what);
                }
                try (Session s = Session.open(
                        home,
                        ws,
                        Settings.layered(home, ws, false, null).settings(),
                        Session.Access.prompter(op -> answer).trusted(false),
                        (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
                    assertEquals(user, decision(s, "other.example.com"), what + ", not trusted");
                }
            }
        }
    }

    private Path fifo() throws Exception {
        Path f = tmp.resolve("fifo");
        assertEquals(0, new ProcessBuilder("mkfifo", f.toString()).start().waitFor());
        return f;
    }

    /** Rules that can't be read safely stop the start, as leaving them out could leave out what they deny. */
    @Test
    void networkRulesThatLeadToNoPlainFileStopTheStart() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws/.jharness")).getParent();
        Path f = ws.resolve(".jharness/network.rules");
        for (Path to : List.of(fifo(), tmp, Path.of("/dev/zero"), f)) {
            Files.deleteIfExists(f);
            Files.createSymbolicLink(f, to);
            var e = assertTimeoutPreemptively(
                    Duration.ofSeconds(60),
                    () -> assertThrows(dev.jharness.config.ConfigException.class, () -> open(ws).close(), "to " + to));
            assertTrue(
                    e.getMessage().contains("network.rules") && e.getMessage().contains("a real file"), e.getMessage());
        }
        Files.delete(f);
        Files.createSymbolicLink(f, tmp.resolve("nothing"));
        open(ws).close();
    }

    /** What the trust question lists is read before the user has answered, so an entry that is no plain file isn't opened. */
    @Test
    void listingAProjectOpensNoLinkedEntry() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Path no = fifo();
        Path plugin = Files.createDirectories(tmp.resolve("elsewhere"));
        write(
                plugin.resolve("plugin.json"),
                "{\"description\": \"d\", \"events\": [\"file.*\"], \"tools\": [\"readFile\"]}");
        for (String d : List.of("tools", "hooks", "skills/s", "plugins/p")) {
            Files.createDirectories(ws.resolve(".jharness").resolve(d));
        }
        for (String f : List.of("tools/t.json", "hooks/h.js", "skills/s/SKILL.md", "plugins/p/plugin.json")) {
            Files.createSymbolicLink(ws.resolve(".jharness").resolve(f), no);
        }
        Files.createSymbolicLink(ws.resolve(".jharness/tools/zero.json"), Path.of("/dev/zero"));
        Files.createSymbolicLink(ws.resolve(".jharness/plugins/whole"), plugin);
        assertTimeoutPreemptively(Duration.ofSeconds(60), () -> {
            var tools = ToolDefinitions.describeProject(home, ws);
            assertEquals(2, tools.size());
            tools.forEach(t -> assertTrue(t.error().contains("not a link"), t.toString()));
            // One that can't load needs no confirming, which would leave out the project's other tools too.
            assertEquals(Map.of(), ToolDefinitions.projectHashes(home, ws));
            assertEquals(List.of("h.js"), Session.projectHooks(home, ws));
            assertEquals(List.of(), Session.projectSkills(home, ws));
            List<String> plugins = Session.projectPlugins(home, ws);
            assertEquals(2, plugins.size());
            plugins.forEach(p -> assertTrue(p.contains("not a link"), p));
            try (Session s = open(ws)) {
                s.extensionChanges("hooks");
            }
        });
    }

    /** The lists the trust question and {@code /extensions} show leave out what a linked {@code .jharness} holds. */
    @Test
    void noListNamesWhatALinkedFolderHolds() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        fill(ws.resolve(".jharness"));
        lists(ws, 1);
        Files.move(ws.resolve(".jharness"), ws.resolve("cfg"));
        Files.createSymbolicLink(ws.resolve(".jharness"), Path.of("cfg"));
        lists(ws, 0);
    }

    private void lists(Path ws, int n) throws Exception {
        String folder = n == 0 ? "linked" : "real";
        assertAll(
                () -> assertEquals(n, Session.projectHooks(home, ws).size(), folder + " hooks"),
                () -> assertEquals(n, Session.projectSkills(home, ws).size(), folder + " skills"),
                () -> assertEquals(n, Session.projectPlugins(home, ws).size(), folder + " plugins"),
                () -> assertEquals(n, PluginLibrary.projectNames(home, ws).size(), folder + " plugin names"),
                () -> assertEquals(n, ToolDefinitions.projectHashes(home, ws).size(), folder + " tool hashes"),
                () -> assertEquals(n, ToolDefinitions.describeProject(home, ws).size(), folder + " tools"));
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> answer).trusted(false).plugins(true),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            assertEquals(n == 0, s.pluginNotLoaded("theirs") == null, folder + ": " + s.pluginNotLoaded("theirs"));
        }
    }

    /** A linked entry doesn't load, so it doesn't take the place of the user's own of the same name either. */
    @Test
    void aLinkedEntryLeavesTheUsersOwnInPlace() throws Exception {
        fill(home.resolve(".jharness"));
        for (Kind k : KINDS) {
            Files.setPosixFilePermissions(
                    home.resolve(".jharness").resolve(k.name()), PosixFilePermissions.fromString("rwx------"));
        }
        fill(tmp.resolve("cfg"));
        Path whole = Files.createDirectories(tmp.resolve("whole"));
        Path files = Files.createDirectories(tmp.resolve("files"));
        for (Kind k : KINDS) {
            Files.createDirectories(whole.resolve(".jharness").resolve(k.name()));
            Files.createSymbolicLink(
                    whole.resolve(".jharness").resolve(k.name()).resolve(k.entry()),
                    tmp.resolve("cfg").resolve(k.name()).resolve(k.entry()));
        }
        write(files.resolve(".jharness/agents/theirs/agent.json"), "{\"description\": \"project\"}");
        Files.createSymbolicLink(files.resolve(".jharness/agents/theirs/prompt.md"), tmp.resolve("p.md"));
        for (Path ws : List.of(whole, files)) {
            assertEquals(
                    "user", AgentDefinition.resolve(home, ws, true, "theirs").source());
            try (Session s = open(ws)) {
                for (Kind k : KINDS) {
                    if (!k.name().equals("tools")) {
                        assertTrue(s.extensionNames(k.name()).contains("theirs"), k.name() + " in " + ws);
                    }
                }
            }
        }
        ToolDefinitions t = ToolDefinitions.load(home, whole, true, List.of());
        assertTrue(t.tools().containsKey("theirs"), t.errors().toString());
        assertEquals(Map.of(), t.errors());
        // Without one of the user's own the error says why.
        Path nobody = Files.createDirectories(tmp.resolve("nobody"));
        var e = assertThrows(
                dev.jharness.config.ConfigException.class,
                () -> AgentDefinition.resolve(nobody, whole, true, "theirs"));
        assertTrue(e.getMessage().contains("behind a link"), e.getMessage());
        assertTrue(ToolDefinitions.load(nobody, whole, true, List.of())
                .errors()
                .get("theirs")
                .contains("not a link"));
    }
}
