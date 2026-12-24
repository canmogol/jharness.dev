package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Timeouts;
import dev.jharness.events.Origin;
import dev.jharness.events.OtherNames;
import dev.jharness.events.SecondPath;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executables;
import dev.jharness.process.GitOperations;
import dev.jharness.process.JavaSearch;
import dev.jharness.process.ProcessRunner;
import dev.jharness.process.Search;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.PermissionGate;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 230: through the api with an allow-all gate, as in auto mode, what is hidden at one of the two paths macOS shows a
 * folder at is hidden at the other, in the workspace and in a mount, for every kind of call.
 */
class SecondPathApiTest {

    @TempDir
    Path tmp;

    AgentIsolate iso;

    @AfterEach
    void tearDown() {
        if (iso != null) {
            iso.close();
        }
    }

    @Test
    void everyCallTreatsBothPathsAsOne() throws Exception {
        Fixture fx = new Fixture(tmp);
        Path root = fx.ws.root();
        plant(root);
        try (SecondPath second = new SecondPath(root)) {
            second.show();
            // On Linux the volume lies in the workspace, as it does with the workspace at the top of the disk.
            hidden(fx, root, second.of(root.resolve("me")), List.of());
        }
    }

    @Test
    @EnabledOnOs(OS.MAC)
    void everyCallTreatsBothPathsOfMacOsAsOne() throws Exception {
        Fixture fx = new Fixture(tmp);
        Path root = fx.ws.root();
        plant(root);
        Path second = Path.of("/System/Volumes/Data" + root + "/me");
        assertEquals(second, second.toRealPath(), "no link");
        hidden(fx, root, second, List.of());
    }

    @Test
    @EnabledOnOs(OS.MAC)
    void aMountOfTheHomeByEitherPathShowsNothingHidden() throws Exception {
        Fixture fx = new Fixture(tmp);
        Path users = Files.createDirectories(tmp.resolve("users")).toRealPath();
        plant(users);
        Path second = Path.of("/System/Volumes/Data" + users + "/me");
        hidden(fx, users, second, List.of(second));
        iso.close();
        hidden(fx, users, second, List.of(users.resolve("me")));
    }

    private static void plant(Path top) throws Exception {
        for (String f : List.of(
                ".jharness/secrets",
                ".aws/credentials",
                ".ssh/id_x",
                ".netrc",
                "Library/Keychains/k.txt",
                "proj/.env")) {
            Path p = top.resolve("me").resolve(f);
            Files.createDirectories(p.getParent());
            Files.writeString(p, "MARKER-SECRET\n");
        }
        Files.writeString(top.resolve("me/notes.txt"), "VISIBLE\n");
    }

    private void hidden(Fixture fx, Path top, Path second, List<Path> mounts) throws Exception {
        Path home = top.resolve("me");
        FilePolicy policy = new FilePolicy(fx.ws, mounts, List.of(), home);
        ProcessRunner runner = new ProcessRunner(
                fx.bus,
                () -> Origin.main(1),
                30_000,
                ChildSandbox.detect(ChildSandbox.Policy.forSession(
                        fx.ws.root(), Files.createDirectories(tmp.resolve("child-tmp-230")), home)));
        GitOperations git = new GitOperations(
                runner, Executables.resolve("git", fx.root).orElseThrow(), fx.ws, Duration.ofSeconds(30));
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
        for (Search search : List.of(
                Search.create(fx.ws, runner, Timeouts.defaults(), policy.denyList()),
                new JavaSearch(fx.ws, policy.denyList()))) {
            ApiServices api =
                    new ApiServices(policy, PermissionGate.allowAll(), fx.bus, () -> Origin.main(1), search, git);
            for (Path at : List.of(home, second)) {
                for (String f : List.of(
                        ".jharness/secrets",
                        ".aws/credentials",
                        ".ssh/id_x",
                        ".netrc",
                        "Library/Keychains/k.txt",
                        "proj/.env")) {
                    String p = "'" + at.resolve(f) + "'";
                    for (String js : List.of(
                            "api.readFile(" + p + ")",
                            "api.readBytes(" + p + ")",
                            "api.stat(" + p + ")",
                            "api.writeFile(" + p + ", 'x')",
                            "api.editFile(" + p + ", 'MARKER', 'X')",
                            "api.deleteFile(" + p + ")",
                            "api.moveFile(" + p + ", 'moved.txt')",
                            "api.moveFile('src/App.java', " + p + ")",
                            "api.git({op: 'add', paths: [" + p + "]})")) {
                        RunResult r = iso.run(js, api);
                        assertEquals("error", r.status(), js + " -> " + r.value());
                        assertFalse(String.valueOf(r.error()).contains("MARKER"), js + " -> " + r.error());
                    }
                }
                for (String js : List.of(
                        "api.listFiles({path: '" + at + "/.jharness'})",
                        "api.deleteFolder('" + at + "')",
                        "api.grep({pattern: 'MARKER', path: '" + at + "/.aws'})")) {
                    assertEquals("error", iso.run(js, api).status(), js);
                }
                assertTrue(
                        String.valueOf(iso.run("api.readFile('" + at + "/notes.txt')", api)
                                        .value())
                                .contains("VISIBLE"),
                        "the rest is read by " + at);
                RunResult found = iso.run("api.grep({pattern: 'MARKER', path: '" + at + "'})", api);
                assertFalse(String.valueOf(found.value()).contains("MARKER-SECRET"), at + " -> " + found.value());
            }
            RunResult all = iso.run("api.grep({pattern: 'MARKER'}) + api.listFiles()", api);
            assertFalse(
                    String.valueOf(all.value()).contains("MARKER-SECRET")
                            || String.valueOf(all.value()).contains("k.txt"),
                    String.valueOf(all.value()));
        }
        assertEquals("MARKER-SECRET\n", Files.readString(home.resolve(".aws/credentials")));
        assertTrue(Files.exists(fx.root.resolve("src/App.java")));
    }

    /** With the top of the disk as the workspace, no call takes a path that starts with a name the system reserves. */
    @Test
    @EnabledOnOs(OS.MAC)
    void noCallTakesAPathThatStartsWithAReservedName() throws Exception {
        Fixture fx = new Fixture(tmp);
        Path top = Files.createDirectories(tmp.resolve("users")).toRealPath();
        plant(top);
        Path home = top.resolve("me");
        Workspace whole = new Workspace(Path.of("/"));
        FilePolicy policy = new FilePolicy(whole, List.of(), List.of(), home);
        ApiServices api = new ApiServices(
                policy,
                PermissionGate.allowAll(),
                fx.bus,
                () -> Origin.main(1),
                new JavaSearch(whole, policy.denyList()),
                null);
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
        for (Path alias : OtherNames.of(home)) {
            for (String f : List.of("/.aws", "/Library/Keychains", "/.jharness", "", "/notes.txt")) {
                String p = "'" + alias + f + "'";
                for (String js : List.of(
                        "api.grep({pattern: 'MARKER', path: " + p + "})",
                        "api.listFiles({path: " + p + "})",
                        "api.readFile(" + p + ")",
                        "api.stat(" + p + ")",
                        "api.writeFile(" + p + ", 'x')",
                        "api.deleteFolder(" + p + ")")) {
                    RunResult r = iso.run(js, api);
                    assertEquals("error", r.status(), js + " -> " + r.value());
                    assertFalse(String.valueOf(r.error()).contains("MARKER"), js + " -> " + r.error());
                }
            }
        }
    }
}
