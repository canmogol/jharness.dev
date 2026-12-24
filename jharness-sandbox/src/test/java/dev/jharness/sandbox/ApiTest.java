package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.Json;
import dev.jharness.security.DefaultGate;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class ApiTest {

    @TempDir
    Path tmp;

    Fixture fx;
    AgentIsolate iso;

    @BeforeEach
    void setUp() throws Exception {
        fx = new Fixture(tmp);
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
    }

    @AfterEach
    void tearDown() {
        iso.close();
    }

    private RunResult run(PermissionGate gate, String js) {
        return iso.run(js, fx.services(gate));
    }

    private String ok(PermissionGate gate, String js) {
        RunResult r = run(gate, js);
        assertEquals("ok", r.status(), r.toString());
        return r.value();
    }

    @Test
    void allEightMethods() throws Exception {
        PermissionGate all = PermissionGate.allowAll();
        var ctx = Json.parse(ok(all, "api.readContext()"));
        assertEquals(fx.ws.root().toString(), ctx.get("workspace").asText());
        assertEquals("main", ctx.get("git").get("branch").asText());
        assertTrue(ctx.get("git").get("dirty").asBoolean());
        assertTrue(ctx.get("files").toString().contains("src/"));

        assertTrue(ok(all, "api.readFile('src/App.java')").contains("return 41"));
        assertEquals("{\"path\":\"notes/n.txt\",\"bytes\":5}", ok(all, "api.writeFile('notes/n.txt', 'hello')"));
        assertEquals("hello", Files.readString(fx.root.resolve("notes/n.txt")));
        assertEquals(
                "{\"path\":\"src/App.java\",\"replacements\":1}",
                ok(all, "api.editFile('src/App.java', 'return 41', 'return 42')"));
        assertTrue(Files.readString(fx.root.resolve("src/App.java")).contains("return 42"));

        var files = Json.parse(ok(all, "api.listFiles({glob: '*.java'})"));
        assertEquals("[\"src/App.java\"]", files.get("files").toString());
        var grep = Json.parse(ok(all, "api.grep(JSON.stringify({pattern: 'TODO', path: 'src'}))"));
        assertEquals(2, grep.get("matches").get(0).get("line").asInt());

        var status = Json.parse(ok(all, "api.git({op: 'status'})"));
        assertEquals(0, status.get("exitCode").asInt());
        ok(all, "api.git({op: 'add', paths: ['src/App.java']})");
        var commit = Json.parse(ok(all, "api.git({op: 'commit', message: 'Fix answer'})"));
        assertEquals(0, commit.get("exitCode").asInt(), commit.toString());
        assertTrue(Json.parse(ok(all, "api.git({op: 'log', oneline: true})"))
                .get("output")
                .asText()
                .contains("Fix answer"));

        String id = ok(all, "api.emit({type: 'agent.note', text: 'done'})");
        Event e = fx.events.stream().filter(x -> x.id().equals(id)).findFirst().orElseThrow();
        assertEquals("guest", e.source());
        assertEquals("agent.note", e.type());
    }

    @Test
    void everyCallEmitsPermissionAndCallEvents() {
        ok(new DefaultGate(), "api.readFile('src/App.java')");
        var perm = fx.events.stream()
                .filter(e -> e.type().equals("permission.decided"))
                .findFirst()
                .orElseThrow();
        assertEquals("readFile", perm.body().get("api").asText());
        assertEquals("read", perm.body().get("kind").asText());
        assertTrue(perm.body().get("allowed").asBoolean());
        var call = fx.events.stream()
                .filter(e -> e.type().equals("api.call"))
                .findFirst()
                .orElseThrow();
        assertEquals("ok", call.body().get("status").asText());
    }

    @Test
    void defaultGateDeniesStateChangesWithAClearError() throws Exception {
        RunResult r = run(new DefaultGate(), "const x = 1;\napi.writeFile('a.txt', 'x');\n");
        assertEquals("error", r.status());
        assertEquals(2, r.line(), r.toString());
        assertTrue(r.error().contains("needs approval"), r.error());
        assertFalse(Files.exists(fx.root.resolve("a.txt")));
        assertTrue(run(new DefaultGate(), "api.editFile('src/App.java', '41', '42')")
                .error()
                .contains("needs approval"));
        assertTrue(run(new DefaultGate(), "api.git({op: 'commit', message: 'x'})")
                .error()
                .contains("needs approval"));
        assertEquals("ok", run(new DefaultGate(), "api.git({op: 'diff'})").status());
        assertTrue(fx.events.stream()
                .anyMatch(e -> e.type().equals("api.call")
                        && e.body().get("status").asText().equals("denied")));
        assertEquals(
                "permission denied: writeFile needs approval",
                ok(new DefaultGate(), "try { api.writeFile('a', 'b'); 'no' } catch (e) { e.message.split(',')[0] }"));
    }

    @Test
    void pathsOutsideTheWorkspaceAreRejected() throws Exception {
        Files.writeString(tmp.resolve("secret.txt"), "s");
        Files.createSymbolicLink(fx.root.resolve("link"), tmp);
        PermissionGate all = PermissionGate.allowAll();
        for (String js : new String[] {
            "api.readFile('../secret.txt')",
            "api.readFile('" + tmp.resolve("secret.txt") + "')",
            "api.readFile('link/secret.txt')",
            "api.writeFile('../x.txt', 'x')",
            "api.writeFile('link/x.txt', 'x')",
            "api.listFiles({path: '..'})",
            "api.grep({pattern: 's', path: 'link'})",
            "api.git({op: 'add', paths: ['../secret.txt']})"
        }) {
            RunResult r = run(all, js);
            assertEquals("error", r.status(), js);
            assertTrue(r.error().contains("outside the workspace"), js + " -> " + r.error());
        }
        assertFalse(Files.exists(tmp.resolve("x.txt")));
    }

    @Test
    void argumentErrors() throws Exception {
        PermissionGate all = PermissionGate.allowAll();
        assertTrue(run(all, "api.editFile('src/App.java', 'nope', 'x')").error().contains("not found"));
        ok(all, "api.writeFile('d.txt', 'a a')");
        assertTrue(run(all, "api.editFile('d.txt', 'a', 'b')").error().contains("occurs 2 times"));
        assertTrue(run(all, "api.grep({})").error().contains("pattern"));
        assertTrue(run(all, "api.git({op: 'push'})").error().contains("no remote named \"origin\""));
        // Spec 114: switch is a git write; a pull request is refused before anyone is asked when it can't be sent.
        assertTrue(run(new DefaultGate(), "api.git({op: 'switch', branch: 'b1', create: true})")
                .error()
                .contains("needs approval"));
        ok(all, "api.git({op: 'switch', branch: 'b1', create: true})");
        assertTrue(Json.parse(ok(all, "api.git({op: 'status'})"))
                .get("output")
                .asText()
                .contains(" b1"));
        long asked = fx.events.stream()
                .filter(e -> e.type().equals("permission.decided"))
                .count();
        RunResult pr = run(new DefaultGate(), "api.git({op: 'pr', title: 'T', base: 'main'})");
        // Spec 134: the remote is read first, to find the token for its repository.
        assertTrue(
                pr.error().contains("network access")
                        || pr.error().contains("GitHub token")
                        || pr.error().contains("no remote named"),
                pr.error());
        assertEquals(
                asked,
                fx.events.stream()
                        .filter(e -> e.type().equals("permission.decided"))
                        .count(),
                "not asked");
        assertTrue(run(all, "api.git({op: 'pr', base: 'main'})").error().contains("title"));
        // Spec 114: project configuration may be staged and unstaged, never changed; secrets can't be staged.
        java.nio.file.Files.createDirectories(fx.root.resolve(".jharness"));
        java.nio.file.Files.writeString(fx.root.resolve(".jharness/network.rules"), "default ask\n");
        ok(all, "api.git({op: 'add', paths: ['.jharness']})");
        assertTrue(Json.parse(ok(all, "api.git({op: 'status'})"))
                .get("output")
                .asText()
                .contains("A  .jharness/network.rules"));
        ok(all, "api.git({op: 'restore', staged: true, paths: ['.jharness']})");
        assertTrue(run(all, "api.git({op: 'restore', paths: ['.jharness']})")
                .error()
                .contains("project configuration"));
        assertTrue(run(all, "api.writeFile('.jharness/network.rules', 'default allow')")
                .error()
                .contains("project configuration"));
        java.nio.file.Files.writeString(fx.root.resolve(".env"), "K=1\n");
        assertEquals("error", run(all, "api.git({op: 'add', paths: ['.env']})").status());
        assertTrue(run(all, "api.emit({type: 'api.call'})").error().contains("agent.*"));
        assertTrue(run(all, "api.readFile('src')").error().contains("folder"));
        assertTrue(run(all, "api.listFiles('not json')").error().contains("JSON"));
    }

    /** Spec 017 AC-07: kinds, the prompt names the remote URL, and bad remotes fail before the gate. */
    @Test
    void gitNetworkOpsAskWithTheUrl() throws Exception {
        List<dev.jharness.security.Operation> asked = new java.util.concurrent.CopyOnWriteArrayList<>();
        PermissionGate deny = op -> {
            asked.add(op);
            return dev.jharness.security.Decision.deny("test");
        };
        new ProcessBuilder("git", "remote", "add", "origin", "https://example.com/a/b.git")
                .directory(fx.root.toFile())
                .start()
                .waitFor();
        assertTrue(run(deny, "api.git({op: 'push', ref: 'main'})").error().contains("denied"));
        assertTrue(run(deny, "api.git({op: 'clone', url: 'https://example.com/a/lib.git'})")
                .error()
                .contains("denied"));
        assertTrue(run(deny, "api.git({op: 'fetch'})").error().contains("denied"));
        assertEquals(
                List.of(
                        "git push origin main → https://example.com/a/b.git",
                        "git clone https://example.com/a/lib.git into lib",
                        "git fetch origin → https://example.com/a/b.git"),
                asked.stream().map(dev.jharness.security.Operation::summary).toList());
        assertEquals(
                List.of(
                        dev.jharness.security.Operation.Kind.GIT_WRITE,
                        dev.jharness.security.Operation.Kind.GIT_WRITE,
                        dev.jharness.security.Operation.Kind.GIT_READ),
                asked.stream().map(dev.jharness.security.Operation::kind).toList());

        asked.clear();
        new ProcessBuilder("git", "remote", "set-url", "origin", "git@github.com:a/b.git")
                .directory(fx.root.toFile())
                .start()
                .waitFor();
        assertTrue(run(deny, "api.git({op: 'pull'})").error().contains("https:// remotes only"));
        assertTrue(
                run(deny, "api.git({op: 'clone', url: 'https://example.com/x.git', dir: '../x'})")
                        .error()
                        .contains("outside"),
                "the clone folder passes the file policy");
        assertTrue(asked.isEmpty(), "rejected before the gate: " + asked);
    }

    /** Spec 232: a clone's folder is checked as the agent wrote it, as a file's path is, not only where its links lead. */
    @Test
    void aCloneIsRefusedWhereAWriteIs() throws Exception {
        PermissionGate all = PermissionGate.allowAll();
        for (String at : List.of("deep/", "sub/")) {
            java.nio.file.Files.createDirectories(fx.root.resolve(at + "conf"));
            java.nio.file.Files.createSymbolicLink(fx.root.resolve(at + ".jharness"), java.nio.file.Path.of("conf"));
        }
        for (String dir : List.of("./deep/.jharness/a/b", "sub/.jharness/new", "sub/../deep/.jharness/new")) {
            assertTrue(run(all, "api.writeFile('" + dir + "', 'x')").error().contains("project configuration"), dir);
            String said = run(all, "api.git({op: 'clone', url: 'https://example.invalid/a.git', dir: '" + dir + "'})")
                    .error();
            assertTrue(said != null && said.contains("project configuration"), dir + ": " + said);
        }
        String open = run(all, "api.git({op: 'clone', url: 'https://example.invalid/a.git', dir: 'sub/new'})")
                .error();
        assertFalse(String.valueOf(open).contains("project configuration"), open);
    }

    private String gitIn(String... args) throws Exception {
        List<String> cmd = new java.util.ArrayList<>(List.of("git"));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd)
                .directory(fx.root.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), out);
        return out.strip();
    }

    /** Spec 136: switch with update asks as a git write naming the fast-forward; one it can't do fails before asking. */
    @Test
    void switchWithUpdateAsksWithTheFastForward() throws Exception {
        gitIn("add", "src");
        gitIn("commit", "-q", "-m", "first");
        String first = gitIn("rev-parse", "HEAD");
        Files.writeString(fx.root.resolve("src/B.java"), "class B {}\n");
        gitIn("add", "src");
        gitIn("commit", "-q", "-m", "second");
        gitIn("remote", "add", "origin", "https://example.com/a/b.git");
        gitIn("update-ref", "refs/remotes/origin/main", "HEAD");
        gitIn("config", "branch.main.remote", "origin");
        gitIn("config", "branch.main.merge", "refs/heads/main");
        gitIn("switch", "-q", "-c", "side");
        gitIn("update-ref", "refs/heads/main", first);
        List<dev.jharness.security.Operation> asked = new java.util.concurrent.CopyOnWriteArrayList<>();
        PermissionGate deny = op -> {
            asked.add(op);
            return dev.jharness.security.Decision.deny("test");
        };
        RunResult denied = run(deny, "api.git({op: 'switch', branch: 'main', update: true})");
        assertTrue(denied.error().contains("denied"), denied.error());
        assertEquals(
                "git switch main (fast-forward to origin/main: 1 commit)",
                asked.getFirst().summary());
        assertEquals(
                dev.jharness.security.Operation.Kind.GIT_WRITE, asked.getFirst().kind());
        assertEquals(first, gitIn("rev-parse", "main"), "denied: nothing moved");
        asked.clear();
        assertTrue(run(deny, "api.git({op: 'switch', branch: 'side', update: true})")
                .error()
                .contains("no upstream"));
        assertTrue(asked.isEmpty(), "refused before asking: " + asked);
        ok(PermissionGate.allowAll(), "api.git({op: 'switch', branch: 'main', update: true})");
        assertEquals(gitIn("rev-parse", "origin/main"), gitIn("rev-parse", "main"));
        assertEquals("main", gitIn("rev-parse", "--abbrev-ref", "HEAD"));
    }

    @Test
    void readFileRejectsBinaryAndLargeFiles() throws Exception {
        Files.write(fx.root.resolve("b.bin"), new byte[] {(byte) 0xff, (byte) 0xfe, 0});
        assertTrue(run(new DefaultGate(), "api.readFile('b.bin')").error().contains("UTF-8"));
        Files.write(fx.root.resolve("big.txt"), new byte[(int) HostApi.MAX_READ_BYTES + 1]);
        assertTrue(run(new DefaultGate(), "api.readFile('big.txt')").error().contains("bytes"));
    }
}
