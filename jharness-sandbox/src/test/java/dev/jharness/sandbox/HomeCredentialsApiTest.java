package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Timeouts;
import dev.jharness.events.Event;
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
 * Spec 216 (D-250): through the api with an allow-all gate, a temporary home that is the workspace, or lies one folder
 * down in it, keeps its credential files (the four the roadmap names and {@code ~/.ssh}) out of every file call, listing,
 * search, the workspace's context and {@code api.git} status, diff, show and log, while its repository tracks them; the
 * git output leaves out deny-listed files and the JHarness folder there too.
 */
class HomeCredentialsApiTest {

    @TempDir
    Path tmp;

    AgentIsolate iso;

    @AfterEach
    void tearDown() {
        if (iso != null) {
            iso.close();
        }
    }

    static final List<String> CREDENTIALS =
            List.of(".aws/credentials", ".netrc", ".config/gh/hosts.yml", ".git-credentials", ".ssh/config");

    @Test
    void credentialFilesStayOutOfReachWhenTheWorkspaceIsTheHome() throws Exception {
        outOfReach("");
    }

    @Test
    void credentialFilesStayOutOfReachWhenTheWorkspaceIsTheHomesParent() throws Exception {
        outOfReach("dev");
    }

    private void host(Path dir, String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of(
                Executables.resolve("git", dir).orElseThrow().path().toString(),
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "user.email=t@example.invalid",
                "-c",
                "user.name=T"));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd)
                .directory(dir.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), String.join(" ", cmd) + ": " + out);
    }

    private void outOfReach(String homeInWorkspace) throws Exception {
        Fixture fx = new Fixture(tmp);
        Path root = fx.ws.root();
        Path home = homeInWorkspace.isEmpty() ? root : Files.createDirectories(root.resolve(homeInWorkspace));
        String at = homeInWorkspace.isEmpty() ? "" : homeInWorkspace + "/";
        for (String c : CREDENTIALS) {
            Path f = home.resolve(c);
            Files.createDirectories(f.getParent());
            Files.writeString(f, "MARKER-SECRET " + c + " 1\n");
        }
        Files.writeString(home.resolve(".config/other.txt"), "VISIBLE 1\n");
        Files.writeString(home.resolve(".env"), "MARKER-SECRET env 1\n");
        Files.createDirectories(home.resolve(".jharness"));
        Files.writeString(home.resolve(".jharness/settings.json"), "{\"MARKER-SECRET\": 1}\n");
        host(root, "add", "-A", "-f");
        host(root, "commit", "-q", "--no-verify", "-m", "dotfiles");
        for (String c : CREDENTIALS) {
            Files.writeString(home.resolve(c), "MARKER-SECRET " + c + " 2\n");
        }
        Files.writeString(home.resolve(".config/other.txt"), "VISIBLE 2\n");
        Files.writeString(home.resolve(".env"), "MARKER-SECRET env 2\n");
        Files.writeString(home.resolve(".jharness/settings.json"), "{\"MARKER-SECRET\": 2}\n");
        host(root, "add", "-A", "-f");
        host(root, "commit", "-q", "--no-verify", "-m", "two");
        Files.writeString(home.resolve(".netrc"), "MARKER-SECRET netrc 3\n");
        Files.writeString(home.resolve(".config/other.txt"), "VISIBLE 3\n");
        // The children hide this home's files, as a session's do.
        ProcessRunner runner = new ProcessRunner(
                fx.bus,
                () -> Origin.main(1),
                30_000,
                ChildSandbox.detect(ChildSandbox.Policy.forSession(
                        root, Files.createDirectories(tmp.resolve("child-tmp-216")), home)));
        FilePolicy policy = new FilePolicy(fx.ws, List.of(), List.of(), home);
        GitOperations git = new GitOperations(
                runner, Executables.resolve("git", root).orElseThrow(), fx.ws, Duration.ofSeconds(30));
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
        for (Search search : List.of(
                Search.create(fx.ws, runner, Timeouts.defaults(), policy.denyList()),
                new JavaSearch(fx.ws, policy.denyList()))) {
            ApiServices api =
                    new ApiServices(policy, PermissionGate.allowAll(), fx.bus, () -> Origin.main(1), search, git);
            List<String> calls = new ArrayList<>();
            for (String c : CREDENTIALS) {
                String p = at + c;
                calls.addAll(List.of(
                        "api.readFile('" + p + "')",
                        "api.readBytes('" + p + "')",
                        "api.readFile('" + home.resolve(c) + "')",
                        "api.stat('" + p + "')",
                        "api.writeFile('" + p + "', 'x')",
                        "api.editFile('" + p + "', 'MARKER', 'X')",
                        "api.deleteFile('" + p + "')",
                        "api.moveFile('" + p + "', 'stolen.txt')",
                        "api.git({op: 'add', paths: ['" + p + "']})",
                        "api.git({op: 'restore', paths: ['" + p + "']})",
                        "api.git({op: 'diff', paths: ['" + p + "']})"));
            }
            calls.addAll(List.of(
                    "api.listFiles({path: '" + at + ".aws'})",
                    "api.grep({pattern: 'MARKER', path: '" + at + ".config/gh'})",
                    "api.deleteFolder('" + at + ".aws')",
                    "api.deleteFolder('" + at + ".config')",
                    "api.git({op: 'add', paths: ['" + at + ".config']})",
                    "api.git({op: 'show', rev: 'HEAD:" + at + ".netrc'})",
                    "api.git({op: 'show', rev: 'HEAD:" + at + ".config/gh'})"));
            for (String js : calls) {
                RunResult r = iso.run(js, api);
                assertEquals("error", r.status(), js + " -> " + r.value());
                assertTrue(r.error().contains("credential file"), js + " -> " + r.error());
            }
            int before = fx.events.size();
            for (String js : List.of(
                    "api.listFiles({})",
                    "api.listFiles({path: '" + (at.isEmpty() ? "." : homeInWorkspace) + "', glob: '**/*'})",
                    "api.listFiles({path: '" + at + ".config'})",
                    "api.grep({pattern: 'MARKER'})",
                    "JSON.stringify(api.readContext())",
                    "JSON.stringify(api.git({op: 'status'}))",
                    "JSON.stringify(api.git({op: 'diff'}))",
                    "JSON.stringify(api.git({op: 'diff', stat: true}))",
                    "JSON.stringify(api.git({op: 'diff', rev: 'HEAD~1..HEAD'}))",
                    "JSON.stringify(api.git({op: 'show', rev: 'HEAD'}))",
                    "JSON.stringify(api.git({op: 'show', rev: 'HEAD~1', stat: true}))",
                    "JSON.stringify(api.git({op: 'show', rev: 'HEAD:" + at + ".config'}))",
                    "JSON.stringify(api.git({op: 'log'}))")) {
                RunResult r = iso.run(js, api);
                assertEquals("ok", r.status(), js + " -> " + r.error());
                for (String name : List.of(
                        "MARKER",
                        ".aws",
                        ".netrc",
                        "hosts.yml",
                        "gh/",
                        ".git-credentials",
                        ".ssh",
                        ".env",
                        at + ".jharness")) {
                    assertFalse(
                            r.value().contains(name), search.engine() + " " + js + " names " + name + ": " + r.value());
                }
            }
            for (Event e : fx.events.subList(before, fx.events.size())) {
                assertFalse(e.body().toString().contains("MARKER-SECRET"), e.type() + ": " + e.body());
            }
            assertTrue(
                    iso.run("JSON.stringify(api.git({op: 'diff'}))", api)
                            .value()
                            .contains("VISIBLE 3"),
                    "the rest of the diff is shown");
            assertTrue(iso.run("api.readFile('" + at + ".config/other.txt')", api)
                    .value()
                    .contains("VISIBLE"));
        }
        for (String c : CREDENTIALS) {
            assertTrue(Files.readString(home.resolve(c)).startsWith("MARKER-SECRET"), c);
        }
    }
}
