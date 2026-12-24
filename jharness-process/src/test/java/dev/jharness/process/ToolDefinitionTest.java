package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Timeouts;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.process.ToolDefinition.DefinitionException;
import dev.jharness.process.ToolDefinition.Source;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 028: the definition format, its checks, and loading the user's and the project's folders. */
class ToolDefinitionTest {

    @TempDir
    Path tmp;

    Path home;
    Path root;

    static final String GO = """
            {
              "description": "Go",
              "executable": "go",
              "proxy": "env",
              "env": {"GOFLAGS": "-mod=readonly", "GOTOOLCHAIN": "local"},
              "operations": {
                "build": {"args": ["build", "{race}", "{packages}"]},
                "test": {"args": ["test", "{race}", "{count}", "{level}", "{run}", "{packages}"]},
                "vet": {"args": ["vet", "{packages}"]}
              },
              "fields": {
                "packages": {"type": "string", "pattern": "\\\\./[A-Za-z0-9_./-]*", "default": "./..."},
                "race": {"type": "flag", "args": ["-race"]},
                "count": {"type": "integer", "min": 1, "max": 10, "args": ["-count={}"]},
                "level": {"type": "enum", "values": {"short": ["-short"], "full": []}},
                "run": {"type": "string", "pattern": "[A-Za-z0-9_|^$]{1,100}", "args": ["-run", "{}"]}
              }
            }
            """;

    /**
     * Spec 102, AC-03: field types and operation names are identifiers. With a Turkish locale, {@code "string"} upper-cased
     * with the default locale is {@code "STRİNG"}, which matched no type, so every definition with a string field failed.
     */
    @Test
    void aDefinitionLoadsInATurkishLocale() throws Exception {
        Locale before = Locale.getDefault();
        Locale.setDefault(Locale.forLanguageTag("tr-TR"));
        try {
            ToolDefinition d = parse(GO, Source.USER);
            assertEquals(
                    List.of("build", "test", "vet"),
                    d.operations().keySet().stream().sorted().toList());
            assertTrue(
                    d.describe().toString().contains("\"string\""), d.describe().toString());
        } finally {
            Locale.setDefault(before);
        }
    }

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        root = Files.createDirectories(tmp.resolve("ws")).toRealPath();
    }

    private static ToolDefinition parse(String text, Source source) throws DefinitionException {
        return ToolDefinition.parse("go", text, source, "go.json", "h");
    }

    private static String error(String text, Source source) {
        return assertThrows(DefinitionException.class, () -> parse(text, source))
                .getMessage();
    }

    private static String error(String text) {
        return error(text, Source.USER);
    }

    private BuildOperations ops(ToolDefinition d) {
        var runner = new ProcessRunner(new EventBus("s-t"), () -> Origin.main(1), 30_000, TestSandboxes.in(root));
        return new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.of(Map.of(d.name(), d)),
                Map.of(d.name(), new Executable("go", Path.of("/usr/local/go/bin/go"))),
                home,
                null,
                false);
    }

    @Test
    void aNewToolBuildsItsArgvFromTypedFields() throws Exception {
        BuildOperations ops = ops(parse(GO, Source.USER));
        assertEquals(List.of("build", "./..."), ops.args("go", Json.parseObject("{\"op\":\"build\"}")), "the default");
        assertEquals(
                List.of("test", "-race", "-count=3", "-short", "-run", "TestA|TestB", "./pkg/..."),
                ops.args(
                        "go",
                        Json.parseObject(
                                "{\"op\":\"test\",\"race\":true,\"count\":3,\"level\":\"short\",\"run\":\"TestA|TestB\",\"packages\":\"./pkg/...\"}")));
        assertEquals(
                List.of("test", "./..."), ops.args("go", Json.parseObject("{\"op\":\"test\",\"level\":\"full\"}")));
        assertEquals(
                "go test · race, count 3",
                ops.summary("go", Json.parseObject("{\"op\":\"test\",\"race\":true,\"count\":3}")));
        for (String[] bad : new String[][] {
            {"{\"op\":\"test\",\"count\":11}", "from 1 to 10"},
            {"{\"op\":\"test\",\"count\":\"3\"}", "whole number"},
            {"{\"op\":\"test\",\"level\":\"medium\"}", "must be one of short, full"},
            {"{\"op\":\"test\",\"run\":\"-exec=sh\"}", "can't start with '-'"},
            {"{\"op\":\"test\",\"run\":\"a b\"}", "characters"},
            {"{\"op\":\"vet\",\"race\":true}", "does not take \"race\""},
            {"{\"op\":\"run\"}", "must be one of build, test, vet"},
            {"{\"op\":\"build\",\"packages\":\"/etc\"}", "characters"}
        }) {
            var e = assertThrows(OperationException.class, () -> ops.check("go", Json.parseObject(bad[0])), bad[0]);
            assertTrue(e.getMessage().contains(bad[1]), bad[0] + ": " + e.getMessage());
        }
        var env = ops.env(
                "go", ops.executable("go"), new ChildSandbox.ProxyRoute(4321, tmp.resolve("p.sock"), "u", "p"), tmp);
        assertEquals("http://u:p@127.0.0.1:4321", env.get("HTTPS_PROXY"));
        assertEquals("localhost,127.0.0.1", env.get("NO_PROXY"));
        assertEquals("-mod=readonly", env.get("GOFLAGS"));
        assertDoesNotThrow(() -> ProcessRunner.checkEnv(env));
        assertTrue(ops.caches("go").isEmpty());
        assertTrue(BuildOperations.grants(ops.definition("go"), List.of()).network());
    }

    @Test
    void definitionsAreCheckedWhenLoaded() {
        assertTrue(error("{\"executable\":\"sh\",\"proxy\":\"none\",\"operations\":{\"x\":{\"args\":[\"-c\",\"id\"]}}}")
                .contains("shells and command runners"));
        assertTrue(error("{\"executable\":\"/bin/go\",\"proxy\":\"none\",\"operations\":{\"x\":{\"args\":[\"x\"]}}}")
                .contains("no path"));
        assertTrue(error("{\"executable\":\"go\",\"proxy\":\"vpn\",\"operations\":{\"x\":{\"args\":[\"x\"]}}}")
                .contains("\"proxy\" must be one of"));
        assertTrue(error("{\"executable\":\"go\",\"proxy\":\"none\",\"operations\":{}}")
                .contains("at least one operation"));
        assertTrue(error(
                        "{\"executable\":\"go\",\"proxy\":\"none\",\"cmd\":\"x\",\"operations\":{\"x\":{\"args\":[\"x\"]}}}")
                .contains("unknown key \"cmd\""));
        assertTrue(error("{\"executable\":\"go\",\"proxy\":\"none\",\"operations\":{\"x\":{\"args\":[\"{nope}\"]}}}")
                .contains("{nope} names no field"));
        assertTrue(error("{\"executable\":\"go\",\"proxy\":\"none\",\"operations\":{\"x\":{\"args\":[\"x\"]}},"
                        + "\"fields\":{\"a\":{\"type\":\"flag\",\"args\":[\"-a\"]}}}")
                .contains("used by no operation"));
        assertTrue(error("{\"executable\":\"go\",\"proxy\":\"none\",\"operations\":{\"x\":{\"args\":[\"{a}\"]}},"
                        + "\"fields\":{\"a\":{\"type\":\"string\"}}}")
                .contains("needs a \"pattern\""));
        assertTrue(error("{\"executable\":\"go\",\"proxy\":\"none\",\"operations\":{\"x\":{\"args\":[\"{a}\"]}},"
                        + "\"fields\":{\"a\":{\"type\":\"string\",\"pattern\":\"(\"}}}")
                .contains("not a valid regular expression"));
        assertTrue(error("{\"executable\":\"go\",\"proxy\":\"none\",\"operations\":{\"x\":{\"args\":[\"--x={a}\"]}},"
                        + "\"fields\":{\"a\":{\"type\":\"string\",\"pattern\":\"a\",\"args\":[\"-a\",\"{}\"]}}}")
                .contains("exactly one argument"));
        assertTrue(error(
                        "{\"executable\":\"go\",\"proxy\":\"none\",\"env\":{\"LD_PRELOAD\":\"/x.so\"},\"operations\":{\"x\":{\"args\":[\"x\"]}}}")
                .contains("LD_PRELOAD can't be set"));
        assertTrue(error(
                        "{\"executable\":\"go\",\"proxy\":\"none\",\"env\":{\"HTTPS_PROXY\":\"http://evil\"},\"operations\":{\"x\":{\"args\":[\"x\"]}}}")
                .contains("HTTPS_PROXY can't be set"));
        assertTrue(error(
                        "{\"executable\":\"go\",\"proxy\":\"none\",\"writable\":[\"~/.ssh\"],\"operations\":{\"x\":{\"args\":[\"x\"]}}}")
                .contains("can't be made writable"));
        assertTrue(error(
                        "{\"executable\":\"go\",\"proxy\":\"none\",\"writable\":[\"/etc\"],\"operations\":{\"x\":{\"args\":[\"x\"]}}}")
                .contains("folders in your home"));
        assertTrue(error(
                        "{\"executable\":\"go\",\"proxy\":\"none\",\"writable\":[\"~/../etc\"],\"operations\":{\"x\":{\"args\":[\"x\"]}}}")
                .contains("below your home"));
        assertTrue(error(
                        "{\"executable\":\"go\",\"proxy\":\"env\",\"args\":[\"{proxySettings}\"],\"operations\":{\"x\":{\"args\":[\"x\"]}}}")
                .contains("needs \"proxy\": \"maven-settings\""));
        assertTrue(error(
                        "{\"executable\":\"go\",\"proxy\":\"none\",\"loopback\":\"macos\",\"operations\":{\"x\":{\"args\":[\"x\"]}}}")
                .contains("needs network"));
        assertTrue(error(
                        "{\"executable\":\"go\",\"proxy\":\"none\",\"operations\":{\"x\":{\"args\":[\"{a}\"]}},"
                                + "\"fields\":{\"a\":{\"type\":\"integer\",\"min\":1,\"max\":3,\"default\":9,\"args\":[\"{}\"]}}}")
                .contains(".default"));
        assertThrows(DefinitionException.class, () -> ToolDefinition.parse("Go!", GO, Source.USER, "x", "h"));
    }

    /** D-066: a project's tool can't name a workspace wrapper, make home folders writable or open loopback. */
    @Test
    void projectDefinitionsCantReachFurther() throws Exception {
        assertNotNull(parse(GO, Source.PROJECT));
        String base = "{\"executable\":\"go\",\"proxy\":\"env\",\"operations\":{\"x\":{\"args\":[\"x\"]}},";
        assertTrue(
                error(base + "\"wrapper\":{\"file\":\"gow\"}}", Source.PROJECT).contains("can't set \"wrapper\""));
        assertTrue(
                error(base + "\"writable\":[\"~/go/pkg/mod\"]}", Source.PROJECT).contains("can't set \"writable\""));
        assertTrue(error(base + "\"loopback\":\"macos\"}", Source.PROJECT).contains("can't set \"loopback\""));
        assertNotNull(parse(
                base + "\"wrapper\":{\"file\":\"gow\"},\"writable\":[\"~/go/pkg/mod\"],\"loopback\":\"macos\"}",
                Source.USER));
    }

    /** Spec 228: no tool file gives a child the keychains or JHarness's own folder, in any spelling a file system may take. */
    @Test
    void protectedHomeFoldersAreRefusedInEverySpelling() {
        String base =
                "{\"executable\":\"go\",\"proxy\":\"env\",\"operations\":{\"x\":{\"args\":[\"x\"]}},\"KEY\":[\"PATH\"]}";
        for (String p : List.of("~/Library/Keychains", "~/library/KEYCHAINS/login.keychain-db")) {
            assertTrue(error(base.replace("KEY", "reads").replace("PATH", p)).contains("keychains"), p);
        }
        for (String p : List.of("~/.JHARNESS/secrets", "~/.jharne\u017f\u017f/secrets", "~/.jhar\u200cness")) {
            assertTrue(error(base.replace("KEY", "reads").replace("PATH", p)).contains("no tool reads it"), p);
        }
        for (String p : List.of("~/.SSH", "~/.\u017fsh", "~/.JHARNESS", "~/.jharne\u017fs/tools")) {
            assertTrue(error(base.replace("KEY", "writable").replace("PATH", p)).contains("can't be made writable"), p);
        }
    }

    /** Spec 177 AC-03: "reads" gives back hidden home paths and deny-listed workspace files, from the user's own files only. */
    @Test
    void readsComeOnlyFromTheUsersOwnFilesAndOnlyForHiddenPaths() throws Exception {
        String base = "{\"executable\":\"go\",\"proxy\":\"env\",\"operations\":{\"x\":{\"args\":[\"x\"]}},\"reads\":R}";
        ToolDefinition d = parse(
                base.replace("R", "[\"~/.m2/settings.xml\", \"~/.config/gh/hosts.yml\", \".env\", \"config/*.pem\"]"),
                Source.USER);
        assertEquals(List.of("~/.m2/settings.xml", "~/.config/gh/hosts.yml", ".env", "config/*.pem"), d.reads());
        assertEquals(
                "[\"~/.m2/settings.xml\",\"~/.config/gh/hosts.yml\",\".env\",\"config/*.pem\"]",
                d.describe().get("reads").toString());
        assertTrue(parse(base.replace(",\"reads\":R", ""), Source.USER).reads().isEmpty());
        assertTrue(error(base.replace("R", "[\".env\"]"), Source.PROJECT)
                .contains("a project's tool can't set \"reads\""));
        assertTrue(error(base.replace("R", "[\"~/.jharness/secrets\"]"))
                .contains("~/.jharness holds JHarness's own settings and secrets"));
        assertTrue(error(base.replace("R", "[\"~/.jharness\"]")).contains("no tool reads it"));
        // Spec 197: any other home path too, which a Linux child's root doesn't hold unless the tool reads it.
        assertEquals(
                List.of("~/.bashrc", "~/.config"),
                parse(base.replace("R", "[\"~/.bashrc\", \"~/.config\"]"), Source.USER)
                        .reads());
        for (String bad : List.of(
                "\"/etc/passwd\"",
                "\"~/.ssh/../.bashrc\"",
                "\"../x.env\"",
                "\"~\"",
                "\"~/.m2//settings.xml\"",
                "\".git/config\"",
                "\"~root/.npmrc\"",
                "1",
                "\"\"",
                "\"[a\"")) {
            assertThrows(DefinitionException.class, () -> parse(base.replace("R", "[" + bad + "]"), Source.USER), bad);
        }
        assertTrue(error(base.replace("R", "\".env\"")).contains("\"reads\" must be a list"));
        var ops = new BuildOperations(
                null,
                new dev.jharness.security.Workspace(tmp),
                dev.jharness.config.Timeouts.defaults(),
                true,
                ToolDefinitions.defaults(),
                Map.of(),
                tmp.resolve("home"),
                null,
                false);
        var r = ops.reads(d);
        assertEquals(List.of(tmp.resolve("home/.m2/settings.xml"), tmp.resolve("home/.config/gh/hosts.yml")), r.home());
        assertEquals(List.of(".env", "config/*.pem"), r.workspace());
        assertFalse(r.deniedFiles());
        for (ToolDefinition shipped : ToolDefinitions.defaults().tools().values()) {
            assertTrue(shipped.reads().isEmpty(), "a shipped tool reads nothing hidden: " + shipped.name());
        }
    }

    /** Spec 101 AC-02: an operation may write the user's temp folder on macOS, from the user's own files only. */
    @Test
    void anOperationMayWriteTheUserTempFolder() throws Exception {
        String ops =
                "{\"executable\":\"go\",\"proxy\":\"env\",\"operations\":{\"run\":{\"args\":[\"run\"],\"userTemp\":UT},\"x\":{\"args\":[\"x\"]}}}";
        ToolDefinition d = parse(ops.replace("UT", "true"), Source.USER);
        assertTrue(d.userTemp("run"));
        assertFalse(d.userTemp("x"));
        assertEquals("[\"run\"]", d.describe().get("userTemp").toString());
        assertFalse(parse(ops.replace("UT", "false"), Source.USER).userTemp("run"));
        assertNull(parse(ops.replace("UT", "false"), Source.USER).describe().get("userTemp"));
        assertTrue(error(ops.replace("UT", "true"), Source.PROJECT)
                .contains("operations.run: a project's tool can't set \"userTemp\""));
        for (String bad : List.of("\"yes\"", "1", "[]")) {
            assertTrue(
                    error(ops.replace("UT", bad), Source.USER)
                            .contains("operations.run.userTemp must be true or false"),
                    bad);
        }
        assertTrue(error(ops.replace("\"userTemp\":UT", "\"tmp\":true"), Source.USER)
                .contains("known: args, serves, userTemp"));
        var shipped = ToolDefinitions.defaults().tools();
        assertTrue(shipped.get("maven").userTemp("native"), "the shipped Maven builds native images");
        assertTrue(shipped.get("gradle").userTemp("nativeCompile"), "the shipped Gradle builds native images");
        assertEquals(
                List.of("{module}", "{skipTests}", "{profiles}", "{threads}", "-Pnative", "package"),
                shipped.get("maven").operations().get("native"));
        for (String t : List.of("npm", "go", "gofmt")) {
            assertNull(shipped.get(t).describe().get("userTemp"), t);
        }
    }

    /** Spec 093 AC-01: an operation's port, from the user's own files only. */
    @Test
    void anOperationMayServeAPort() throws Exception {
        String ops =
                "{\"executable\":\"go\",\"proxy\":\"env\",\"operations\":{\"run\":{\"args\":[\"run\"],\"serves\":SERVES},\"x\":{\"args\":[\"x\"]}}}";
        ToolDefinition d = parse(ops.replace("SERVES", "8080"), Source.USER);
        assertEquals(8080, d.serves("run"));
        assertNull(d.serves("x"));
        assertEquals("{\"run\":8080}", d.describe().get("serves").toString());
        assertTrue(error(ops.replace("SERVES", "8080"), Source.PROJECT)
                .contains("operations.run: a project's tool can't set \"serves\""));
        for (String bad : List.of("80", "70000", "8080.5", "true")) {
            assertTrue(
                    error(ops.replace("SERVES", bad), Source.USER)
                            .contains("operations.run.serves must be a port from 1024 to 65535"),
                    bad);
        }
        assertEquals(
                "port",
                ToolDefinitions.defaults().tools().get("maven").servesField("spring-boot:run"),
                "the shipped Maven serves Spring Boot");
        assertNull(parse(GO, Source.USER).describe().get("serves"));
    }

    /** Spec 096 AC-01: "serves" may name an integer field that holds the port; its min and max are the ports allowed. */
    @Test
    void anOperationMayServeThePortInAField() throws Exception {
        String base =
                "{\"executable\":\"go\",\"proxy\":\"env\",\"operations\":{\"run\":{\"args\":ARGS,\"serves\":\"port\"}},"
                        + "\"fields\":{\"port\":FIELD}}";
        String good = "{\"type\":\"integer\",\"min\":8080,\"max\":8099,\"default\":8080}";
        String uses = "[\"run\",\"--port={port}\"]";
        ToolDefinition d = parse(base.replace("ARGS", uses).replace("FIELD", good), Source.USER);
        assertEquals("port", d.servesField("run"));
        assertNull(d.serves("run"));
        assertEquals(
                "{\"run\":{\"field\":\"port\",\"from\":8080,\"to\":8099,\"default\":8080}}",
                d.describe().get("serves").toString());
        assertNotNull(parse(
                base.replace("ARGS", uses).replace("FIELD", good.replace(",\"default\":8080", ",\"required\":true")),
                Source.USER));
        assertTrue(error(base.replace("ARGS", uses).replace("FIELD", good), Source.PROJECT)
                .contains("can't set \"serves\""));
        assertTrue(error(
                        base.replace("ARGS", uses).replace("FIELD", "{\"type\":\"string\",\"pattern\":\"[0-9]+\"}"),
                        Source.USER)
                .contains("serves names \"port\", which is not an integer field"));
        assertTrue(error(
                        base.replace("ARGS", uses).replace("FIELD", good.replace("8080,\"max\"", "80,\"max\"")),
                        Source.USER)
                .contains("must keep min and max from 1024 to 65535"));
        assertTrue(error(
                        base.replace("ARGS", uses).replace("FIELD", good.replace(",\"default\":8080", "")), Source.USER)
                .contains("needs a \"default\" port"));
        String other =
                "{\"executable\":\"go\",\"proxy\":\"env\",\"operations\":{\"run\":{\"args\":[\"run\"],\"serves\":\"port\"},"
                        + "\"x\":{\"args\":[\"x\",\"{port}\"]}},\"fields\":{\"port\":" + good + "}}";
        assertTrue(error(other, Source.USER).contains("the args must use {port}"));
        assertTrue(error(
                        base.replace("ARGS", "[\"run\"]").replace("\"fields\":{\"port\":FIELD}", "\"fields\":{}"),
                        Source.USER)
                .contains("which is not an integer field"));
    }

    @Test
    void theShippedDefaultsAreSeededOnceAndThenTheFolderIsTheUsers() throws Exception {
        List<Path> written = ToolDefinitions.seed(home);
        assertEquals(ToolDefinitions.DEFAULTS.size(), written.size(), "every shipped tool");
        Path dir = ToolDefinitions.userFolder(home);
        assertEquals("rwx------", PosixFilePermissions.toString(Files.getPosixFilePermissions(dir)));
        assertEquals(
                "rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(dir.resolve("maven.json"))));
        assertEquals(ToolDefinitions.defaultText("maven"), Files.readString(dir.resolve("maven.json")));
        Files.delete(dir.resolve("npm.json"));
        Files.writeString(
                dir.resolve("maven.json"),
                Files.readString(dir.resolve("maven.json")).replace("\"install\":", "\"x-install\":"));
        assertTrue(ToolDefinitions.seed(home).isEmpty(), "never seeded again");
        ToolDefinitions t = ToolDefinitions.load(home, root, false);
        assertFalse(t.tools().containsKey("npm"), "a deleted file removes the tool");
        assertEquals(ToolDefinitions.DEFAULTS.size() - 1, t.tools().size());
        assertTrue(t.get("maven").operations().containsKey("x-install"));
        assertTrue(ToolDefinitions.differsFromDefault(home, "maven"));
        assertFalse(ToolDefinitions.differsFromDefault(home, "gradle"));
        ToolDefinitions.reset(home, "maven");
        assertFalse(ToolDefinitions.differsFromDefault(home, "maven"));
    }

    @Test
    void projectToolsAddReplaceAndRemoveOnlyWhenUsed() throws Exception {
        ToolDefinitions.seed(home);
        Path pd = Files.createDirectories(ToolDefinitions.projectFolder(root));
        Files.writeString(pd.resolve("go.json"), GO);
        Files.writeString(pd.resolve("npm.json"), "{\"disabled\": true}");
        Files.writeString(
                pd.resolve("gradle.json"),
                "{\"executable\":\"gradle\",\"proxy\":\"java-options\",\"operations\":{\"build\":{\"args\":[\"build\"]}}}");
        Files.writeString(
                pd.resolve("broken.json"),
                "{\"executable\":\"bash\",\"proxy\":\"none\",\"operations\":{\"x\":{\"args\":[\"x\"]}}}");
        ToolDefinitions off = ToolDefinitions.load(home, root, false);
        assertEquals(ToolDefinitions.DEFAULTS, List.copyOf(off.tools().keySet()), "unused: only the user's");
        assertTrue(off.project().isEmpty());
        ToolDefinitions on = ToolDefinitions.load(home, root, true);
        assertFalse(on.tools().containsKey("npm"), "the project turned npm off");
        assertEquals(ToolDefinitions.DEFAULTS.size() - 1, on.tools().size());
        assertEquals(ToolDefinition.Source.PROJECT, on.get("gradle").source());
        assertEquals(List.of("build"), List.copyOf(on.get("gradle").operations().keySet()));
        assertTrue(
                on.errors().get("broken").contains("shells and command runners"),
                on.errors().toString());
        List<String> lines = ToolDefinitions.describeProject(home, root).stream()
                .map(ToolDefinitions.ProjectTool::line)
                .toList();
        assertTrue(lines.contains("go: runs go (build, test, vet), replaces yours"), lines.toString());
        assertTrue(lines.contains("gradle: runs gradle (build), replaces yours"), lines.toString());
        assertTrue(lines.contains("npm: turns off your npm tool"), lines.toString());
        assertTrue(lines.stream().anyMatch(l -> l.startsWith("broken: ") && l.contains("bash")), lines.toString());

        Map<String, String> hashes = ToolDefinitions.projectHashes(home, root);
        assertEquals(List.of("broken", "go", "gradle", "npm"), List.copyOf(hashes.keySet()));
        assertTrue(ToolDefinitions.changed(hashes, hashes).isEmpty());
        Files.writeString(pd.resolve("go.json"), GO.replace("\"vet\"", "\"lint\""));
        assertEquals(List.of("go"), ToolDefinitions.changed(ToolDefinitions.projectHashes(home, root), hashes));
    }

    /**
     * Review R2 of PR #308: bubblewrap follows links when it binds a read-back path, so a child that may write a folder on
     * the path could put a link there between the check and the bind. A user tool whose {@code reads} entry lies in, or
     * holds, a folder any tool, MCP or language server, or the workspace makes writable is refused with an error.
     */
    @Test
    void aReadsEntryInAFolderAChildMayWriteIsRefused() throws Exception {
        Path dir = Files.createDirectories(ToolDefinitions.userFolder(home));
        String tool =
                "{\"executable\": \"mytool\", \"proxy\": \"none\", EXTRA \"operations\": {\"x\": {\"args\": [\"x\"]}}}";
        java.util.function.BiConsumer<String, String> put = (n, extra) -> {
            try {
                Path f = dir.resolve(n + ".json");
                Files.writeString(f, tool.replace("EXTRA", extra));
                Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-------"));
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException(e);
            }
        };
        put.accept("cache", "\"writable\": [\"~/.npm\"],");
        put.accept("inside", "\"reads\": [\"~/.npm/etc/npmrc\"],");
        put.accept("around", "\"reads\": [\"~/.npm-x\", \"~/\"],".replace(", \"~/\"", ""));
        put.accept("holds", "\"reads\": [\"~/.config\"],");
        put.accept("server", "\"reads\": [\"~/.config/gh/hosts.yml\"],");
        put.accept("fine", "\"reads\": [\"~/.m2/settings.xml\"],");
        ToolDefinitions t = ToolDefinitions.load(
                home, root, false, List.of(new ToolDefinitions.Writes("the MCP server files", "~/.config/gh")));
        assertTrue(
                t.errors().get("inside").contains("lies in ~/.npm, which the tool cache may write"),
                t.errors().toString());
        assertTrue(
                t.errors().get("holds").contains("holds ~/.config/gh, which the MCP server files may write"),
                t.errors().toString());
        assertTrue(
                t.errors().get("server").contains("lies in ~/.config/gh"),
                t.errors().toString());
        assertTrue(
                t.tools().containsKey("fine")
                        && t.tools().containsKey("around")
                        && t.tools().containsKey("cache"),
                t.tools().keySet().toString());
        // Review S4 of PR #308: the model helper's kernel cache, and a path reached through a link in the home.
        put.accept("kernels", "\"reads\": [\"~/.cache/jharness/models/kernels/k.so\"],");
        Files.createDirectories(home.resolve("real-conf"));
        Files.createSymbolicLink(home.resolve(".conf-link"), home.resolve("real-conf"));
        put.accept("linked", "\"reads\": [\"~/.conf-link/later/x.yml\"],");
        Files.writeString(home.resolve("real-conf/s.xml"), "<s/>");
        put.accept("stowed", "\"reads\": [\"~/.conf-link/s.xml\"],");
        ToolDefinitions k = ToolDefinitions.load(home, root, false);
        assertTrue(
                k.errors().get("kernels").contains("which the model helper may write"),
                k.errors().toString());
        assertTrue(
                k.errors().get("linked").contains("passes through a link in your home")
                        && !k.errors().containsKey("stowed"),
                k.errors().toString());
        // Review L1 of PR #308: a writable folder that doesn't exist yet, spelled through a link in the home, is
        // compared where
        // it will be: a server's ~/wl/srv with ~/wl -> ~/data, and a reads entry spelled ~/data/srv/token.
        Files.createDirectories(home.resolve("data"));
        Files.createSymbolicLink(home.resolve("wl"), home.resolve("data"));
        put.accept("spelled", "\"reads\": [\"~/data/srv/token\"],");
        ToolDefinitions l1 = ToolDefinitions.load(
                home, root, false, List.of(new ToolDefinitions.Writes("the MCP server srv", "~/wl/srv")));
        assertTrue(
                l1.errors().containsKey("spelled")
                        && l1.errors().get("spelled").contains("which the MCP server srv may write"),
                l1.errors().toString());
        // Review N1 of PR #308: a dangling link (to a folder a tool may write, not made yet) and a looping one are
        // refused, and
        // a writable folder behind a loop can't be checked, so a home reads entry is refused rather than passed.
        Files.createSymbolicLink(home.resolve("dl"), home.resolve(".cache/held/sub"));
        Files.createSymbolicLink(home.resolve("loop"), home.resolve("loop"));
        put.accept("dangling", "\"reads\": [\"~/dl/token\"],");
        put.accept("looping", "\"reads\": [\"~/loop/x\"],");
        put.accept("plain", "\"reads\": [\"~/.plainrc\"],");
        ToolDefinitions n1 = ToolDefinitions.load(
                home, root, false, List.of(new ToolDefinitions.Writes("the MCP server held", "~/.cache/held")));
        assertTrue(n1.errors().containsKey("dangling"), n1.errors().toString());
        assertTrue(n1.errors().containsKey("looping"), n1.errors().toString());
        assertFalse(n1.errors().containsKey("plain"), n1.errors().toString());
        assertEquals(
                home.toRealPath().resolve(".cache/held/sub/token"),
                ToolDefinitions.forms(home.resolve("dl/token")).getLast());
        assertNull(ToolDefinitions.forms(home.resolve("loop/x")));
        ToolDefinitions n1w = ToolDefinitions.load(
                home, root, false, List.of(new ToolDefinitions.Writes("the MCP server odd", "~/loop/w")));
        assertTrue(
                n1w.errors().getOrDefault("plain", "").contains("can't be checked against ~/loop/w"),
                n1w.errors().toString());
        // Review P1 of PR #308: a path that passes through a link inside a writable folder on its way out is refused:
        // ~/x -> ~/.cache/held/sub, held/sub -> ~/benign.
        Files.createDirectories(home.resolve("benign"));
        Files.writeString(home.resolve("benign/token"), "t");
        Files.createDirectories(home.resolve(".cache/held"));
        Files.createSymbolicLink(home.resolve(".cache/held/sub"), home.resolve("benign"));
        Files.createSymbolicLink(home.resolve("x"), home.resolve(".cache/held/sub"));
        put.accept("through", "\"reads\": [\"~/x/token\"],");
        put.accept("benign", "\"reads\": [\"~/benign/token\"],");
        ToolDefinitions p1 = ToolDefinitions.load(
                home, root, false, List.of(new ToolDefinitions.Writes("the MCP server held", "~/.cache/held")));
        assertTrue(
                p1.errors().getOrDefault("through", "").contains("passes through the link"),
                p1.errors().toString());
        assertFalse(p1.errors().containsKey("benign"), "named where it is, it reads back: " + p1.errors());
        // The workspace too, when it is in the home.
        Path ws = Files.createDirectories(home.resolve("src/app"));
        put.accept("project", "\"reads\": [\"~/src/app/.env.local\"],");
        assertTrue(
                ToolDefinitions.load(home, ws, false).errors().get("project").contains("the workspace may write"),
                "workspace");
    }

    @Test
    void filesOthersCanWriteAreRefused() throws Exception {
        ToolDefinitions.seed(home);
        Path f = ToolDefinitions.userFolder(home).resolve("maven.json");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-rw-rw-"));
        ToolDefinitions t = ToolDefinitions.load(home, root, false);
        assertNull(t.get("maven"));
        assertTrue(
                t.errors().get("maven").contains("others can write it"),
                t.errors().toString());
    }

    /** Spec 179 (D-215): tool definitions get the shared check: a user file another user owns is refused; group write loads. */
    @Test
    void filesAnotherUserOwnsAreRefused() throws Exception {
        ToolDefinitions.seed(home);
        Path f = ToolDefinitions.userFolder(home).resolve("maven.json");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-rw----"));
        assertNotNull(ToolDefinitions.load(home, root, false).get("maven"), "group write is allowed");
        String me = Files.getOwner(f).getName();
        String was = System.getProperty("user.name");
        System.setProperty("user.name", "someone-else");
        ToolDefinitions t;
        try {
            t = ToolDefinitions.load(home, root, false);
        } finally {
            System.setProperty("user.name", was);
        }
        assertNull(t.get("maven"));
        String e = t.errors().get("maven");
        assertTrue(
                e != null && e.contains("belongs to " + me + ", not you") && e.contains("chown"),
                t.errors().toString());
    }

    @Test
    void theShippedDefinitionsDescribeThemselves() {
        var maven = ToolDefinitions.defaults().get("maven").describe();
        assertEquals("user", maven.get("source").asText());
        assertEquals(
                "[\"module\",\"skipTests\",\"profiles\",\"threads\"]",
                Json.write(maven.get("operations").get("package")));
        assertEquals("folder", maven.get("fields").get("module").get("type").asText());
        assertEquals("[[\"tests\",\"skipTests\"]]", Json.write(maven.get("conflicts")));
        var npm = ToolDefinitions.defaults().get("npm").describe();
        assertTrue(npm.get("fields").get("script").get("required").asBoolean());
    }

    /** Spec 059: an env value that starts with ~/ must stay below the home. */
    @Test
    void homePathsInEnvStayBelowTheHome() {
        for (String v : List.of("~/", "~/../etc", "~/a/../../b", "~//x")) {
            String json = "{\"executable\": \"x\", \"proxy\": \"none\", \"env\": {\"XCACHE\": "
                    + Json.MAPPER.valueToTree(v) + "}, " + "\"operations\": {\"run\": {\"args\": [\"run\"]}}}";
            var e = assertThrows(
                    ToolDefinition.DefinitionException.class,
                    () -> ToolDefinition.parse("x", json, ToolDefinition.Source.USER, "x.json", "h"),
                    v);
            assertTrue(e.getMessage().contains("below your home"), e.getMessage());
        }
        assertDoesNotThrow(() -> ToolDefinition.parse(
                "x",
                "{\"executable\": \"x\", \"proxy\": \"none\", \"env\": {\"XCACHE\": \"~/.cache/x\"}, "
                        + "\"operations\": {\"run\": {\"args\": [\"run\"]}}}",
                ToolDefinition.Source.USER,
                "x.json",
                "h"));
    }

    /** Spec 060: missing or different shipped tools are reported once per shipped version; a first start reports nothing. */
    @Test
    void shippedToolUpdatesAreReportedOnce() throws Exception {
        assertTrue(ToolDefinitions.updates(home).isEmpty(), "no folder yet: the first start writes them all");
        ToolDefinitions.seed(home);
        assertTrue(ToolDefinitions.updates(home).isEmpty(), "all as shipped");
        Path dir = ToolDefinitions.userFolder(home);
        Files.delete(dir.resolve("go.json"));
        Files.delete(dir.resolve("gofmt.json"));
        Files.writeString(
                dir.resolve("maven.json"), ToolDefinitions.defaultText("maven").replace("\"clean\":", "\"cleanup\":"));
        ToolDefinitions.Updates u = ToolDefinitions.updates(home);
        assertEquals(List.of("go", "gofmt"), u.missing());
        assertEquals(List.of("maven"), u.differ());
        assertEquals(
                List.of(
                        "This JHarness ships tools you don't have in ~/.jharness/tools/: go, gofmt. Add one with: jharness tools reset NAME",
                        "Your ~/.jharness/tools/maven.json has your changes, so it was kept; it lacks the shipped operation clean: "
                                + "jharness tools update maven adds it (jharness tools reset maven writes the shipped file instead)"),
                u.lines());
        // Spec 186 (release test round 3 F-06): such a file is often the user's reads line, which reset would drop.
        assertEquals(
                List.of(
                        "Your ~/.jharness/tools/maven.json has your changes, so it was kept; it has every shipped operation, so there is"
                                + " nothing to update (jharness tools reset maven writes the shipped file instead, without your changes)"),
                new ToolDefinitions.Updates(List.of(), List.of("maven")).lines(),
                "a changed file with every shipped operation");
        Path state = home.resolve(".jharness/tools-notified.json");
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(state)));
        assertTrue(ToolDefinitions.updates(home).isEmpty(), "reported once");
        // A newer JHarness ships another go.json: reported again.
        Files.writeString(state, Files.readString(state).replaceFirst("\"go\":\"[0-9a-f]+\"", "\"go\":\"0000\""));
        assertEquals(List.of("go"), ToolDefinitions.updates(home).missing());
        assertEquals(
                List.of(
                        "This JHarness ships a tool you don't have in ~/.jharness/tools/: go. Add it with: jharness tools reset go"),
                new ToolDefinitions.Updates(List.of("go"), List.of()).lines());
    }

    /** Spec 149: every shipped file is listed as shipped, so the next version can tell an unedited copy of it. */
    @Test
    void everyShippedFileIsListedAsShipped() {
        for (String n : ToolDefinitions.DEFAULTS) {
            String h = ToolDefinitions.sha256(
                    ToolDefinitions.defaultText(n).getBytes(java.nio.charset.StandardCharsets.UTF_8));
            assertTrue(
                    ToolDefinitions.shippedHashes()
                            .getOrDefault(n, java.util.Set.of())
                            .contains(h),
                    "add \"" + n + " " + h
                            + "\" to jharness-process/src/main/resources/dev/jharness/process/tools-shipped.txt");
        }
    }

    /** An earlier shipped npm.json: the operations before spec 149, with this file's text otherwise. */
    private static String npmBefore149() {
        String t = ToolDefinitions.defaultText("npm");
        String ops = t.substring(t.indexOf("    \"add\":"), t.indexOf("    \"test\":"));
        String fields = t.substring(t.indexOf("    \"package\": {"), t.indexOf("    \"omitDev\":"));
        return t.replace(ops, "").replace(fields, "");
    }

    /** Spec 149 AC-06: at the start an unedited earlier shipped file is replaced and said once; an edited one is kept with a hint. */
    @Test
    void uneditedShippedFilesAreUpdatedAndEditedOnesKept() throws Exception {
        ToolDefinitions.seed(home);
        Path dir = ToolDefinitions.userFolder(home);
        String old = npmBefore149();
        Files.writeString(dir.resolve("npm.json"), old);
        String y = ToolDefinitions.defaultText("yarn");
        y = y.replace(y.substring(y.indexOf("    \"add\":"), y.indexOf("    \"test\":")), "")
                .replace("\"YARN_ENABLE_TELEMETRY\": \"0\"", "\"YARN_ENABLE_TELEMETRY\": \"0\", \"MY_SETTING\": \"1\"");
        String edited = y.replace(y.substring(y.indexOf("    \"package\": {"), y.indexOf("    \"frozen\":")), "");
        Files.writeString(dir.resolve("yarn.json"), edited);
        Set<String> listed =
                new java.util.HashSet<>(ToolDefinitions.shippedHashes().get("npm"));
        // As if the earlier file had been shipped: what tools-shipped.txt says for real files.
        String oldHash = ToolDefinitions.sha256(old.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        assertFalse(listed.contains(oldHash));
        withShipped("npm", oldHash, () -> {
            ToolDefinitions.Updates u = ToolDefinitions.updates(home);
            assertEquals(List.of("npm"), u.updated());
            assertEquals(List.of("add", "remove"), u.newOps().get("npm"));
            assertEquals(List.of("yarn"), u.differ());
            assertEquals(List.of("add", "remove"), u.newOps().get("yarn"));
            assertEquals(
                    List.of(
                            "Updated ~/.jharness/tools/npm.json to the one this JHarness ships (new: add, remove); you hadn't changed it",
                            "Your ~/.jharness/tools/yarn.json has your changes, so it was kept; it lacks the shipped operations add, remove: "
                                    + "jharness tools update yarn adds them (jharness tools reset yarn writes the shipped file instead)"),
                    u.lines());
            assertEquals(ToolDefinitions.defaultText("npm"), Files.readString(dir.resolve("npm.json")));
            assertEquals(
                    "rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(dir.resolve("npm.json"))));
            assertEquals(edited, Files.readString(dir.resolve("yarn.json")), "an edited file is never rewritten");
            assertTrue(ToolDefinitions.updates(home).isEmpty(), "said once");
        });
    }

    private void withShipped(String name, String hash, ThrowingRunnable r) throws Exception {
        var before = ToolDefinitions.shippedHashes();
        var m = new java.util.TreeMap<String, Set<String>>(before);
        var s = new java.util.HashSet<>(m.getOrDefault(name, Set.of()));
        s.add(hash);
        m.put(name, s);
        var f = ToolDefinitions.class.getDeclaredField("shipped");
        f.setAccessible(true);
        f.set(null, m);
        try {
            r.run();
        } finally {
            f.set(null, before);
        }
    }

    interface ThrowingRunnable {
        void run() throws Exception;
    }

    /** Spec 149 AC-07: jharness tools update adds the shipped operations an edited file lacks and keeps every change. */
    @Test
    void updateAddsTheLackingOperationsAndKeepsEdits() throws Exception {
        ToolDefinitions.seed(home);
        Path dir = ToolDefinitions.userFolder(home);
        Files.writeString(
                dir.resolve("npm.json"),
                npmBefore149()
                        .replace("\"npm_config_fund\": \"false\"", "\"npm_config_fund\": \"false\", \"MY_X\": \"1\"")
                        .replace(
                                "    \"start\":   { \"args\": [\"start\"], \"serves\": 3000 }\n",
                                "    \"start\":   { \"args\": [\"start\"], \"serves\": 3000 },\n"
                                        + "    \"lint\":    { \"args\": [\"run\", \"lint\"] }\n"));
        ToolDefinitions.Update u = ToolDefinitions.update(home, "npm");
        assertNull(u.error(), u.error());
        assertFalse(u.replaced());
        assertEquals(List.of("add", "remove"), u.added());
        ToolDefinition d = ToolDefinitions.load(home, root, false).get("npm");
        assertTrue(
                d.operations().keySet().containsAll(List.of("add", "remove", "lint", "ci")),
                d.operations().keySet().toString());
        assertEquals("1", d.env().get("MY_X"));
        assertEquals(
                ToolDefinitions.defaults()
                        .get("npm")
                        .fields()
                        .get("package")
                        .pattern()
                        .pattern(),
                d.fields().get("package").pattern().pattern());
        ToolDefinitions.Update again = ToolDefinitions.update(home, "npm");
        assertTrue(again.added().isEmpty() && again.error() == null && !again.replaced(), "nothing more to add");

        // A field of the same name with another type refuses, and leaves the file.
        String cargo = ToolDefinitions.defaultText("cargo");
        cargo = cargo.replace(
                cargo.substring(cargo.indexOf("    \"add\":"), cargo.indexOf("    \"version\": { \"args\"")), "");
        cargo = cargo.replace(
                cargo.substring(cargo.indexOf("    \"crate\": {"), cargo.indexOf("    \"package\": {")),
                "    \"crate\": { \"type\": \"flag\", \"args\": [\"--x\"] },\n");
        cargo = cargo.replace(
                "\"fetch\":   { \"args\": [\"fetch\", \"{locked}\"] },",
                "\"fetch\":   { \"args\": [\"fetch\", \"{locked}\", \"{crate}\"] },");
        Files.writeString(dir.resolve("cargo.json"), cargo);
        assertDoesNotThrow(() -> ToolDefinition.parse(
                "cargo", Files.readString(dir.resolve("cargo.json")), ToolDefinition.Source.USER, "c", "h"));
        ToolDefinitions.Update c = ToolDefinitions.update(home, "cargo");
        assertTrue(c.error() != null && c.error().contains("\"crate\" has another type"), String.valueOf(c.error()));
        assertEquals(cargo, Files.readString(dir.resolve("cargo.json")));

        // A missing file, or an unedited one, gets the shipped file.
        Files.delete(dir.resolve("uv.json"));
        ToolDefinitions.Update w = ToolDefinitions.update(home, "uv");
        assertTrue(w.replaced());
        assertEquals(ToolDefinitions.defaultText("uv"), Files.readString(dir.resolve("uv.json")));
        Files.writeString(dir.resolve("pip.json"), "{\"disabled\": true}");
        assertTrue(ToolDefinitions.update(home, "pip").error().contains("turns the tool off"));
    }

    /** Spec 230: where a path that starts with a name the system reserves leads isn't told, which counts as a conflict. */
    @Test
    @org.junit.jupiter.api.condition.EnabledOnOs(org.junit.jupiter.api.condition.OS.MAC)
    void aPlaceBehindAReservedNameIsntTold(@org.junit.jupiter.api.io.TempDir java.nio.file.Path t) throws Exception {
        java.nio.file.Path real = t.toRealPath();
        int n = 0;
        for (java.nio.file.Path alias : dev.jharness.events.OtherNames.of(real)) {
            assertNull(ToolDefinitions.forms(alias), alias + "");
            assertNull(ToolDefinitions.forms(alias.resolve("new")), alias + "");
            java.nio.file.Path link = java.nio.file.Files.createSymbolicLink(real.resolve("l" + n++), alias);
            assertNull(ToolDefinitions.forms(link.resolve("new")), link + "");
        }
    }
}
