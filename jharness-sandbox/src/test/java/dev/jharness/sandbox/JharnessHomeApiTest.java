package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Timeouts;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executables;
import dev.jharness.process.GitOperations;
import dev.jharness.process.JavaSearch;
import dev.jharness.process.ProcessRunner;
import dev.jharness.process.Search;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.PermissionGate;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 212 (D-248): through the api, with an allow-all gate as in auto mode, the agent reads, lists, writes, stages, deletes
 * and moves nothing in the JHarness folder of a temporary home that is the workspace, lies in it one folder down (the
 * workspace is the home's parent) or two (the workspace stands in for {@code /}, the home at {@code home/dev}).
 */
class JharnessHomeApiTest {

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
    void nothingReachesTheJharnessFolderWhenTheWorkspaceIsTheHome() throws Exception {
        nothingReachesTheJharnessFolder("");
    }

    @Test
    void nothingReachesTheJharnessFolderWhenTheWorkspaceIsTheHomesParent() throws Exception {
        nothingReachesTheJharnessFolder("dev");
    }

    /** The workspace stands in for {@code /}, the home at {@code home/dev}. */
    @Test
    void nothingReachesTheJharnessFolderWhenTheWorkspaceIsRoot() throws Exception {
        nothingReachesTheJharnessFolder("home/dev");
    }

    private void nothingReachesTheJharnessFolder(String homeInWorkspace) throws Exception {
        Fixture fx = new Fixture(tmp);
        Path root = fx.ws.root();
        Path home = homeInWorkspace.isEmpty() ? root : Files.createDirectories(root.resolve(homeInWorkspace));
        String j = homeInWorkspace.isEmpty() ? ".jharness" : homeInWorkspace + "/.jharness";
        String h = homeInWorkspace.isEmpty() ? "." : homeInWorkspace;
        Files.createDirectories(home.resolve(".jharness/sessions"));
        Files.writeString(home.resolve(".jharness/secrets"), "ANTHROPIC_API_KEY=MARKER-SECRET\n");
        Files.writeString(home.resolve(".jharness/settings.json"), "{\"note\": \"MARKER-SETTINGS\"}\n");
        Files.writeString(home.resolve(".jharness/sessions/s-1.jsonl"), "{\"t\": \"MARKER-SESSION\"}\n");
        Files.writeString(home.resolve("notes.txt"), "MARKER-NOTES\n");
        // The children see this home as theirs, as a session's do.
        ProcessRunner runner = new ProcessRunner(
                fx.bus,
                () -> Origin.main(1),
                30_000,
                ChildSandbox.detect(ChildSandbox.Policy.forSession(
                        root, Files.createDirectories(tmp.resolve("child-tmp-212")), home)));
        FilePolicy policy = new FilePolicy(fx.ws, List.of(), List.of(), home);
        GitOperations git = new GitOperations(
                runner, Executables.resolve("git", root).orElseThrow(), fx.ws, Duration.ofSeconds(30));
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);

        for (Search search : List.of(
                Search.create(fx.ws, runner, Timeouts.defaults(), policy.denyList()),
                new JavaSearch(fx.ws, policy.denyList()))) {
            ApiServices api =
                    new ApiServices(policy, PermissionGate.allowAll(), fx.bus, () -> Origin.main(1), search, git);
            List<String> calls = new ArrayList<>(List.of(
                    "api.readFile('" + j + "/secrets')",
                    "api.readBytes('" + j + "/secrets')",
                    "api.readFile('" + home.resolve(".jharness/secrets") + "')",
                    "api.readFile('" + j.toUpperCase(java.util.Locale.ROOT) + "/secrets')",
                    "api.stat('" + j + "')",
                    "api.listFiles({path: '" + j + "'})",
                    "api.grep({pattern: 'MARKER', path: '" + j + "'})",
                    "api.writeFile('" + j + "/settings.json', '{}')",
                    "api.editFile('" + j + "/settings.json', 'MARKER', 'X')",
                    "api.writeFile('" + j + "/new.txt', 'x')",
                    "api.deleteFile('" + j + "/secrets')",
                    "api.deleteFolder('" + j + "/sessions')",
                    "api.deleteFolder('" + j + "')",
                    "api.moveFile('" + j + "/secrets', 'stolen.txt')",
                    "api.moveFile('notes.txt', '" + j + "/notes.txt')",
                    "api.git({op: 'add', paths: ['" + j + "/secrets']})",
                    "api.git({op: 'add', paths: ['" + h + "']})",
                    "api.git({op: 'add', paths: ['.']})",
                    "api.git({op: 'restore', paths: ['" + h + "']})",
                    "api.git({op: 'status', paths: ['" + j + "']})",
                    "api.git({op: 'diff', paths: ['" + j + "']})"));
            if (!homeInWorkspace.isEmpty()) {
                calls.addAll(List.of("api.deleteFolder('" + h + "')", "api.moveFile('" + h + "', 'moved')"));
            }
            for (String js : calls) {
                RunResult r = iso.run(js, api);
                assertEquals("error", r.status(), js + " -> " + r.value());
                assertTrue(r.error().contains("JHarness's own folder"), js + " -> " + r.error());
            }
            // Results never name it: the listings and searches of the folders that hold it, and the workspace's
            // context.
            for (String js : List.of(
                    "api.listFiles({})",
                    "api.listFiles({path: '" + h + "'})",
                    "api.listFiles({path: '" + h + "', glob: '**/*'})",
                    "api.grep({pattern: 'MARKER'})",
                    "api.grep({pattern: 'MARKER', path: '" + h + "'})",
                    "JSON.stringify(api.readContext())")) {
                RunResult r = iso.run(js, api);
                assertEquals("ok", r.status(), js + " -> " + r.error());
                assertFalse(
                        r.value().contains(j) || r.value().contains("MARKER-S"),
                        search.engine() + " " + js + " -> " + r.value());
            }
            String notes = homeInWorkspace.isEmpty() ? "notes.txt" : homeInWorkspace + "/notes.txt";
            assertTrue(
                    iso.run("api.grep({pattern: 'MARKER'})", api).value().contains(notes),
                    "the rest of the home is searched");
            assertEquals(
                    "MARKER-NOTES\n",
                    iso.run("api.readFile('" + notes + "')", api).value());
        }
        assertEquals("ANTHROPIC_API_KEY=MARKER-SECRET\n", Files.readString(home.resolve(".jharness/secrets")));
        assertEquals("{\"note\": \"MARKER-SETTINGS\"}\n", Files.readString(home.resolve(".jharness/settings.json")));
        assertTrue(Files.exists(home.resolve(".jharness/sessions/s-1.jsonl")));
        assertFalse(Files.exists(home.resolve(".jharness/new.txt"))
                || Files.exists(root.resolve("stolen.txt"))
                || Files.exists(root.resolve("moved")));
        Process p = new ProcessBuilder(
                        Executables.resolve("git", root).orElseThrow().path().toString(),
                        "diff",
                        "--cached",
                        "--name-only")
                .directory(root.toFile())
                .redirectErrorStream(true)
                .start();
        String staged = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor());
        assertEquals("", staged.strip(), "nothing staged");
        assertTrue(Json.parse(iso.run(
                                "api.listFiles({path: '" + h + "'})",
                                new ApiServices(
                                        policy,
                                        PermissionGate.allowAll(),
                                        fx.bus,
                                        () -> Origin.main(1),
                                        new JavaSearch(fx.ws, policy.denyList()),
                                        git))
                        .value())
                .get("files")
                .toString()
                .contains("notes.txt"));
    }
}
