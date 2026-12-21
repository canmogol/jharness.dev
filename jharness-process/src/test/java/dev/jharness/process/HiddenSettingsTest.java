package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Timeouts;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 186 (D-222): the real build tools in the OS sandbox with a user's own settings files present in the home, which
 * the sandbox hides (spec 177). Each tool still runs; a tool file's {@code reads} gives the real file back. The home is a
 * folder of its own, outside {@code /tmp} (the sandbox's {@code /tmp} is private), and each tool is pointed at it. Each
 * test is skipped when its tool isn't installed.
 */
class HiddenSettingsTest {

    @TempDir
    Path tmp;

    Path root;
    Path home;
    TestProxy net;
    ProcessRunner runner;
    Map<String, Executable> tools;

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createDirectories(Path.of("target").toAbsolutePath().resolve("hidden-home-" + System.nanoTime()))
                .toRealPath();
        // Inside the home, so a tool that reads its settings from the folders above its project (Yarn) finds the home's
        // too.
        root = Files.createDirectories(home.resolve("ws"));
        EventBus bus = new EventBus("s-hidden");
        net = new TestProxy(root, bus, tmp, home);
        assumeTrue(net.sandbox.available(), "no OS sandbox here: " + net.sandbox.reason());
        runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, net.sandbox);
        tools = BuildOperations.findOnPath(ToolDefinitions.defaults(), root);
    }

    @AfterEach
    void tearDown() throws Exception {
        if (net != null) {
            net.close();
        }
        if (home != null && Files.exists(home)) {
            try (var w = Files.walk(home)) {
                w.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
            }
        }
    }

    /** The shipped definition as the user's own file, with {@code env} added and {@code reads} set. */
    private ToolDefinition userDefinition(String name, Map<String, String> env, List<String> reads) throws Exception {
        ObjectNode d = Json.parseObject(ToolDefinitions.defaultText(name));
        ObjectNode e = d.has("env") ? (ObjectNode) d.get("env") : d.putObject("env");
        env.forEach(e::put);
        if (!reads.isEmpty()) {
            var r = d.putArray("reads");
            reads.forEach(r::add);
        }
        return ToolDefinition.parse(
                name, Json.write(d), ToolDefinition.Source.USER, "~/.jharness/tools/" + name + ".json", null);
    }

    private BuildOperations ops(ToolDefinition d) {
        return new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.of(Map.of(d.name(), d)),
                tools,
                home,
                System.getenv("JAVA_HOME"),
                false);
    }

    private ProcessResult run(ToolDefinition d, String json) {
        assumeTrue(tools.containsKey(d.name()), d.name() + " is not installed");
        return ops(d).run(d.name(), Json.parseObject(json));
    }

    private void pom() throws Exception {
        Files.writeString(root.resolve("pom.xml"), """
                <project xmlns="http://maven.apache.org/POM/4.0.0">
                  <modelVersion>4.0.0</modelVersion>
                  <groupId>t</groupId><artifactId>t</artifactId><version>1</version><packaging>pom</packaging>
                </project>
                """);
        Files.createDirectories(home.resolve(".m2"));
        // A tag Maven doesn't know makes it warn and name the file, so the output shows whether it read this file.
        Files.writeString(home.resolve(".m2/settings.xml"), """
                <settings>
                  <servers><server><id>corp</id><username>me</username><password>SECRET-M2-PASSWORD</password></server></servers>
                  <jharnessProbe>read</jharnessProbe>
                </settings>
                """);
    }

    private Map<String, String> mavenHome() {
        return Map.of("MAVEN_OPTS", "-Duser.home=" + home);
    }

    /** AC-01: the user's ~/.m2/settings.xml is hidden, and Maven runs anyway, without reading it. */
    @Test
    void mavenRunsWhenTheUsersSettingsAreHidden() throws Exception {
        pom();
        ProcessResult r = run(userDefinition("maven", mavenHome(), List.of()), "{\"op\":\"compile\"}");
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("BUILD SUCCESS"), r.output());
        assertFalse(r.full().contains("jharnessProbe"), "Maven never read the user's file: " + r.full());
        assertFalse(r.full().contains("SECRET-M2-PASSWORD"), r.full());
    }

    /** AC-02: with "reads": ["~/.m2/settings.xml"] in the user's tool file, Maven reads the real file. */
    @Test
    void mavenReadsTheUsersSettingsWhenTheToolFileGivesThemBack() throws Exception {
        pom();
        ProcessResult r =
                run(userDefinition("maven", mavenHome(), List.of("~/.m2/settings.xml")), "{\"op\":\"compile\"}");
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(
                r.full().contains("jharnessProbe"),
                "Maven read the user's file and warned about the unknown tag: " + r.full());
    }

    /**
     * AC-03: Yarn reads ~/.yarnrc.yml (Berry: at every start; Classic: from each folder above the project), and fails on
     * one it can't read. On Linux the hidden file reads as empty and Yarn runs a script. On macOS Seatbelt refuses it
     * (EPERM), so Yarn fails, and the result's hint names the {@code reads} entry that gives it back. A tool file can't
     * set {@code HOME}, so the project is inside the test's home.
     */
    @Test
    void yarnWithTheUsersYarnrcHidden() throws Exception {
        assumeTrue(tools.containsKey("yarn"), "yarn is not installed");
        assumeTrue(Files.isExecutable(tools.get("yarn").searchDir().resolve("node")), "no node next to yarn");
        Files.writeString(home.resolve(".yarnrc.yml"), "npmAuthToken: SECRET-YARN-TOKEN\n");
        Files.writeString(
                root.resolve("package.json"),
                "{\"name\":\"p\",\"version\":\"1.0.0\",\"scripts\":{\"hi\":\"echo hi-from-yarn\"}}");
        Files.writeString(root.resolve("yarn.lock"), "");
        ToolDefinition d = userDefinition("yarn", Map.of(), List.of());
        ProcessResult i = run(d, "{\"op\":\"install\"}");
        assertFalse(i.full().contains("SECRET-YARN-TOKEN"), i.full());
        if (net.sandbox.mechanism() != ChildSandbox.Mechanism.BUBBLEWRAP) {
            assertNotEquals(0, i.exitCode(), i.full());
            assertTrue(
                    ops(d).readHint("yarn", i).contains("\"reads\": [\"~/.yarnrc.yml\"]"), ops(d).readHint("yarn", i));
            return;
        }
        assertEquals(0, i.exitCode(), i.full());
        ProcessResult r = run(d, "{\"op\":\"run\",\"script\":\"hi\"}");
        assertFalse(
                r.full().contains("EACCES") || r.full().contains("EPERM"),
                "the hidden file doesn't stop Yarn: " + r.full());
        assertTrue(r.full().contains("hi-from-yarn"), r.full());
        assertFalse(r.full().contains("SECRET-YARN-TOKEN"), r.full());
    }

    /** AC-03: Gradle reads ~/.gradle/gradle.properties at every start; hidden, it still runs. */
    @Test
    void gradleRunsWhenTheUsersPropertiesAreHidden() throws Exception {
        assumeTrue(tools.containsKey("gradle"), "gradle is not installed");
        Files.createDirectories(home.resolve(".gradle"));
        Files.writeString(home.resolve(".gradle/gradle.properties"), "corpRepoPassword=SECRET-GRADLE\n");
        Files.writeString(root.resolve("settings.gradle"), "rootProject.name = 'p'\n");
        Files.writeString(root.resolve("build.gradle"), """
                plugins { id 'base' }
                tasks.register('hi') { doLast { println 'hi-from-gradle ' + (findProperty('corpRepoPassword') ?: 'none') } }
                tasks.named('build') { dependsOn 'hi' }
                """);
        ToolDefinition d = userDefinition(
                "gradle", Map.of("GRADLE_USER_HOME", home.resolve(".gradle").toString()), List.of());
        assumeTrue(d.operations().containsKey("build"), "no build operation");
        ProcessResult r = run(d, "{\"op\":\"build\",\"timeoutMs\":300000}");
        assertFalse(r.full().contains("SECRET-GRADLE"), "the hidden file isn't read: " + r.full());
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.full().contains("hi-from-gradle none"), r.full());
    }
}
