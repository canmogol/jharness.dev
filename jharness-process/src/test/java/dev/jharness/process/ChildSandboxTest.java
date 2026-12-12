package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.SocketTimeoutException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;

/** Spec 012: the generated policy, fail-closed behaviour, and the sandbox on this OS. */
class ChildSandboxTest {

    @TempDir
    Path tmp;
    Path ws;
    Path childTmp;
    Path home;
    Path outside;

    /** The home and the outside folder, outside /tmp as a real home is: a bubblewrap child has its own /tmp (spec 101). */
    Path base;

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        childTmp = Files.createDirectories(tmp.resolve("child-tmp")).toRealPath();
        base = Files.createTempDirectory(Files.createDirectories(Path.of("target", "sandbox-test")).toAbsolutePath(), "t-").toRealPath();
        home = Files.createDirectories(base.resolve("home")).toRealPath();
        outside = Files.createDirectories(base.resolve("outside")).toRealPath();
        Files.createDirectories(home.resolve(".ssh"));
        Files.writeString(home.resolve(".ssh/id_ed25519"), "SECRET-KEY\n");
        Files.writeString(home.resolve(".netrc"), "machine x password SECRET-NETRC\n");
    }

    @org.junit.jupiter.api.AfterEach
    void removeBase() throws Exception {
        try (var w = Files.walk(base)) {
            for (Path f : w.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(f);
            }
        }
    }

    private ChildSandbox.Policy policy() {
        return ChildSandbox.Policy.forSession(ws, childTmp, home);
    }

    private ChildSandbox sandbox() {
        ChildSandbox s = ChildSandbox.detect(policy());
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        return s;
    }

    /** A test-only script; production code can only resolve git and rg. */
    private Executable script(String body) throws Exception {
        Path f = ws.resolve("script-" + System.nanoTime() + ".sh");
        Files.writeString(f, "#!/bin/bash\n" + body + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return new Executable("script", f);
    }

    private ProcessResult run(ChildSandbox s, String body) throws Exception {
        return new ProcessRunner(new EventBus("s-sb"), () -> Origin.main(1), 30_000, s).run(script(body), List.of(), ws,
                Duration.ofSeconds(20), Map.of());
    }

    @Test
    void seatbeltProfileDeniesByDefault() {
        String p = ChildSandbox.seatbeltProfile(policy());
        assertTrue(p.startsWith("(version 1)\n(deny default)\n"), p);
        assertTrue(p.contains("(allow file-write* (subpath \"" + ws + "\") (subpath \"" + childTmp + "\")"), p);
        assertTrue(p.contains("(deny file-write* (subpath \"" + ws.resolve(".jharness") + "\"))"), p);
        assertTrue(p.contains("(subpath \"" + home.resolve(".ssh") + "\")") && p.contains("(subpath \"" + home.resolve(".jharness") + "\")"), p);
        assertFalse(p.contains("network"), "no network rule means no network: " + p);
        assertEquals("\"/a \\\"b\\\" \\\\c\"", ChildSandbox.quote(Path.of("/a \"b\" \\c")));
    }

    /** Spec 075: only the model helper's grant allows POSIX semaphores, and it adds no network. */
    @Test
    void semaphoresOnlyForTheModelHelper() {
        Path kernels = home.resolve(".cache/jharness/models/kernels");
        String helper = ChildSandbox.seatbeltProfile(policy(), new ChildSandbox.Grants(List.of(kernels), false, false, true), null);
        assertTrue(helper.contains("(allow ipc-posix-sem)"), helper);
        assertFalse(helper.contains("network-outbound"), helper);
        String build = ChildSandbox.seatbeltProfile(policy(), new ChildSandbox.Grants(List.of(kernels), false), null);
        assertFalse(build.contains("ipc-posix-sem"), build);
        assertFalse(ChildSandbox.seatbeltProfile(policy()).contains("ipc-posix-sem"));
    }

    @Test
    void buildGrantsAddCachesAndOnlyTheProxyPort() {
        Path cache = home.resolve(".npm");
        var route = new ChildSandbox.ProxyRoute(4321, tmp.resolve("proxy.sock"), "u", "p");
        String p = ChildSandbox.seatbeltProfile(policy(), new ChildSandbox.Grants(List.of(cache), true), route);
        assertTrue(p.contains("(subpath \"" + cache + "\")"), p);
        assertTrue(p.contains("(allow network-outbound (remote ip \"localhost:4321\"))"), p);
        assertEquals(1, p.split("network-outbound", -1).length - 1, p);
        assertFalse(p.contains("network-bind") || p.contains("network-inbound"), "no listening: " + p);
        List<String> b = ChildSandbox.bubblewrapArgs(policy(), ws, new ChildSandbox.Grants(List.of(cache), true), route);
        assertTrue(b.contains("--unshare-all"), b.toString());
        assertFalse(b.contains("--share-net"), b.toString());
        assertTrue(String.join(" ", b).contains("--bind " + cache + " " + cache), b.toString());
        assertTrue(String.join(" ", b).contains("--ro-bind " + tmp + " " + tmp + " --bind " + route.socket() + " " + route.socket()),
                "the socket's folder, with Maven's settings, read-only under the private /tmp (spec 101): " + b);
        assertFalse(String.join(" ", ChildSandbox.bubblewrapArgs(policy(), ws, new ChildSandbox.Grants(List.of(cache), false), route))
                .contains("--ro-bind " + tmp + " "), "no network, no socket folder");
    }

    /** Spec 101 AC-02, AC-03: only a userTemp grant opens the user's temp folder in the Seatbelt profile. */
    @Test
    void onlyAUserTempGrantWritesTheUserTempFolder() throws Exception {
        Path userTemp = Files.createDirectories(tmp.resolve("var/folders/ab/xyz/T")).toRealPath();
        var route = new ChildSandbox.ProxyRoute(4321, tmp.resolve("proxy.sock"), "u", "p");
        var g = new ChildSandbox.Grants(List.of(), true);
        assertFalse(g.userTemp());
        assertTrue(g.withUserTemp().userTemp() && g.withUserTemp().serving(8080, tmp.resolve("s/s")).userTemp());
        String with = ChildSandbox.seatbeltProfile(policy(), g.withUserTemp(), route, java.util.Optional.of(userTemp));
        assertTrue(with.contains("(allow file-write* (subpath \"" + ws + "\") (subpath \"" + childTmp + "\") (subpath \"" + userTemp + "\")"),
                with);
        assertFalse(ChildSandbox.seatbeltProfile(policy(), g, route).contains(userTemp.toString()));
        assertEquals(ChildSandbox.bubblewrapArgs(policy(), ws, g, route), ChildSandbox.bubblewrapArgs(policy(), ws, g.withUserTemp(), route),
                "Linux has its private /tmp instead");
        var tool = ToolDefinitions.defaults();
        assertTrue(BuildOperations.grants(tool.get("maven"), "native", List.of()).userTemp());
        assertTrue(BuildOperations.grants(tool.get("gradle"), "nativeCompile", List.of()).userTemp());
        for (String op : List.of("compile", "test", "verify", "package", "install", "clean", "spring-boot:run", "quarkus:dev")) {
            assertFalse(BuildOperations.grants(tool.get("maven"), op, List.of()).userTemp(), op);
        }
        assertFalse(BuildOperations.grants(tool.get("npm"), "test", List.of()).userTemp());
    }

    /** Spec 101 AC-03: the user's temp folder never stands for the root, the home or the workspace. */
    @Test
    void theUserTempFolderIsNeverTheHomeOrRoot() throws Exception {
        Path t = Files.createDirectories(tmp.resolve("T")).toRealPath();
        assertEquals(java.util.Optional.of(t), ChildSandbox.userTemp(t, home, ws));
        assertEquals(java.util.Optional.of(t), ChildSandbox.userTemp(tmp.resolve("T/../T"), home, ws));
        assertTrue(ChildSandbox.userTemp(Path.of("/"), home, ws).isEmpty(), "the root");
        assertTrue(ChildSandbox.userTemp(home, home, ws).isEmpty(), "the home");
        assertTrue(ChildSandbox.userTemp(tmp, home, ws).isEmpty(), "a folder holding the home");
        assertTrue(ChildSandbox.userTemp(t, t.resolve("h"), t.resolve("w")).isEmpty(), "holding both");
        assertTrue(ChildSandbox.userTemp(ws, home, ws).isEmpty(), "the workspace");
        assertTrue(ChildSandbox.userTemp(tmp.resolve("missing"), home, ws).isEmpty(), "a missing folder");
    }

    /** Spec 101 AC-01: on Linux a child has its own empty /tmp; the host's /tmp is neither seen nor written. */
    @Test
    void aChildHasItsOwnTmpOnLinux() throws Exception {
        ChildSandbox s = sandbox();
        assumeTrue(s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP, "Linux only");
        Path hostFile = tmp.resolve("host-secret.txt");
        Files.writeString(hostFile, "HOST-TMP\n");
        String name = "jh-101-" + System.nanoTime();
        ProcessResult r = run(s, String.join("\n",
                "cat " + hostFile + " 2>/dev/null || echo host-tmp-unseen",
                "mkdir /tmp/" + name + " && echo ok > /tmp/" + name + "/f && echo tmp-written",
                "[ -d /tmp/" + name + " ] && echo tmp-kept",
                "echo ok > in-workspace.txt && echo ws-ok"));
        String o = r.output();
        for (String want : List.of("host-tmp-unseen", "tmp-written", "tmp-kept", "ws-ok")) {
            assertTrue(o.contains(want), want + " in: " + o);
        }
        assertFalse(o.contains("HOST-TMP"), o);
        assertFalse(Files.exists(Path.of("/tmp", name)), "the child's /tmp is not the host's");
        assertTrue(Files.exists(ws.resolve("in-workspace.txt")), "the workspace, under /tmp here, is still bound");
        // A path the host names in the arguments, such as a folder rg searches, stays readable and read-only.
        ProcessResult named = new ProcessRunner(new EventBus("s-named"), () -> Origin.main(1), 30_000, s).run(
                script("cat \"$1\"; echo bad > \"$1\" 2>/dev/null || echo named-read-only"), List.of(hostFile.toString()), ws,
                Duration.ofSeconds(20), Map.of());
        assertTrue(named.output().contains("HOST-TMP") && named.output().contains("named-read-only"), named.output());
        assertEquals("HOST-TMP\n", Files.readString(hostFile));
    }

    /**
     * Spec 101 AC-01, regression (CI's local reviewer): a path given through a link under /tmp, as a symlinked model
     * folder in a test home is, still leads to its file; a writable folder given that way stays writable.
     */
    @Test
    void pathsGivenThroughALinkUnderTmpStillWork() throws Exception {
        ChildSandbox s = sandbox();
        assumeTrue(s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP, "Linux only");
        Path models = Files.createDirectories(base.resolve("models"));
        Files.writeString(models.resolve("weights.bin"), "WEIGHTS\n");
        Path kernels = Files.createDirectories(base.resolve("kernels"));
        Path link = Files.createSymbolicLink(tmp.resolve("models-link"), models);
        Path kLink = Files.createSymbolicLink(tmp.resolve("kernels-link"), kernels);
        ProcessResult r = new ProcessRunner(new EventBus("s-link"), () -> Origin.main(1), 30_000, s).run(
                script("cat \"$1\" && echo k > \"$2/k.txt\" && echo kernel-written"),
                List.of(link.resolve("weights.bin").toString(), kLink.toString()), ws, Duration.ofSeconds(20), Map.of(),
                new ChildSandbox.Grants(List.of(kLink), false));
        assertTrue(r.output().contains("WEIGHTS") && r.output().contains("kernel-written"), r.output());
        assertEquals("k\n", Files.readString(kernels.resolve("k.txt")));
    }

    /** Spec 101 AC-01: the program's folder and existing argument paths under /tmp, never /tmp itself or missing ones. */
    @Test
    void pathsNamedUnderTmpAreBoundReadOnlyBeforeTheWorkspace() throws Exception {
        assertEquals(List.of(), ChildSandbox.namedUnderTmp(List.of("/usr/bin/git", "status", "/etc/hosts")));
        if (tmp.toRealPath().startsWith(ChildSandbox.TMP)) {
            // Linux: the test's folder is under /tmp (macOS keeps it in /var/folders, and bubblewrap is Linux only).
            Path prog = Files.writeString(tmp.resolve("tool"), "");
            Path file = Files.writeString(tmp.resolve("data.txt"), "x");
            assertEquals(List.of(tmp.toRealPath(), file.toRealPath()), ChildSandbox.namedUnderTmp(
                    List.of(prog.toString(), "-x", file.toString(), "/tmp", tmp.resolve("missing").toString(), "/usr/bin")));
        }
        String b = String.join(" ", ChildSandbox.bubblewrapArgs(policy(), ws, ChildSandbox.Grants.NONE, null, List.of(ws.resolve("sub"))));
        assertTrue(b.contains("--tmpfs /tmp --ro-bind " + ws.resolve("sub") + " " + ws.resolve("sub") + " --bind " + ws + " " + ws), b);
    }

    /** Spec 093 AC-03, AC-04: a served port adds only that port on macOS, and on Linux a private folder and the bridge. */
    @Test
    void aServedPortOpensOnlyThatPort() {
        var route = new ChildSandbox.ProxyRoute(4321, tmp.resolve("proxy.sock"), "u", "p");
        Path sock = tmp.resolve("serve-1/s");
        var g = new ChildSandbox.Grants(List.of(), true).serving(8080, sock);
        String p = ChildSandbox.seatbeltProfile(policy(), g, route);
        assertTrue(p.contains("(allow network-bind (local ip \"localhost:8080\"))"), p);
        assertTrue(p.contains("(allow network-inbound (local ip \"localhost:8080\"))"), p);
        assertEquals(1, p.split("network-outbound", -1).length - 1, "outbound still only to the proxy: " + p);
        assertFalse(p.contains("localhost:*"), p);
        String none = ChildSandbox.seatbeltProfile(policy(), new ChildSandbox.Grants(List.of(), false).serving(9000, sock), route);
        assertTrue(none.contains("localhost:9000") && !none.contains("network-outbound"), "a server with no network: " + none);
        List<String> b = ChildSandbox.bubblewrapArgs(policy(), ws, g, route);
        assertTrue(b.contains("--unshare-all") && !b.contains("--share-net"), b.toString());
        assertTrue(String.join(" ", b).contains("--bind " + sock.getParent() + " " + sock.getParent()), b.toString());
        assertThrows(IllegalArgumentException.class, () -> new ChildSandbox.Grants(List.of(), false).serving(80, sock));
        ChildSandbox s = sandbox();
        if (s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP) {
            ChildSandbox withBridge = s.withProxy(route, List.of("bridge"));
            String w = String.join(" ", withBridge.wrap(List.of("server"), ws, g));
            assertTrue(w.endsWith("-- bridge " + route.socket() + " 4321 --serve " + sock + " 8080 -- server"), w);
            String n = String.join(" ", withBridge.wrap(List.of("server"), ws, new ChildSandbox.Grants(List.of(), false).serving(8080, sock)));
            assertTrue(n.endsWith("-- bridge - 0 --serve " + sock + " 8080 -- server"), "no proxy, still the bridge: " + n);
        }
    }

    @Test
    void gradleAloneGetsLoopback() {
        var route = new ChildSandbox.ProxyRoute(4321, tmp.resolve("proxy.sock"), "u", "p");
        String p = ChildSandbox.seatbeltProfile(policy(), BuildOperations.grants(ToolDefinitions.defaults().get("gradle"), List.of()), route);
        assertTrue(p.contains("(allow network-outbound (remote ip \"localhost:4321\"))"), p);
        assertTrue(p.contains("(allow network-bind (local ip \"localhost:*\"))"), p);
        assertTrue(p.contains("(allow network-inbound (local ip \"localhost:*\"))"), p);
        assertTrue(p.contains("(allow network-outbound (remote ip \"localhost:*\"))"), p);
        assertFalse(p.contains("remote ip \"*:") || p.contains("(remote tcp") || p.contains("(allow network*"), "only loopback: " + p);
        for (var tool : List.of(ToolDefinitions.defaults().get("maven"), ToolDefinitions.defaults().get("npm"))) {
            String q = ChildSandbox.seatbeltProfile(policy(), BuildOperations.grants(tool, List.of()), route);
            assertFalse(q.contains("localhost:*"), tool.name() + ": " + q);
        }
        assertThrows(IllegalArgumentException.class, () -> new ChildSandbox.Grants(List.of(), false, true));
        List<String> b = ChildSandbox.bubblewrapArgs(policy(), ws, BuildOperations.grants(ToolDefinitions.defaults().get("gradle"), List.of()), route);
        assertTrue(b.contains("--unshare-all") && !b.contains("--share-net"), b.toString());
    }

    @Test
    void bubblewrapArguments() {
        List<String> a = ChildSandbox.bubblewrapArgs(policy(), ws);
        String s = String.join(" ", a);
        assertTrue(s.startsWith("/usr/bin/bwrap --die-with-parent --new-session --unshare-all --ro-bind / / --dev /dev --proc /proc"
                + " --tmpfs /tmp --bind " + ws + " "), "a private /tmp before every bind (spec 101): " + s);
        assertTrue(s.contains("--bind " + ws + " " + ws + " --ro-bind " + ws.resolve(".jharness") + " " + ws.resolve(".jharness")), s);
        assertTrue(s.contains("--bind " + childTmp + " " + childTmp), s);
        assertTrue(s.contains("--tmpfs " + home.resolve(".ssh")), "hidden folders become empty: " + s);
        assertTrue(s.contains("--ro-bind /dev/null " + home.resolve(".netrc")), "hidden files become empty: " + s);
        assertFalse(s.contains(home.resolve(".aws").toString()), "missing paths are skipped: " + s);
        assertTrue(s.endsWith("--chdir " + ws), s);
        assertTrue(a.contains("--unshare-all"), "includes the network namespace");
    }

    /** Spec 153, AC-07: the model helper's grants bind no workspace; it is hidden when nothing the helper needs is in it. */
    @Test
    void theModelHelperGetsNoWorkspace() {
        Path kernels = base.resolve("models/kernels");
        Path weights = base.resolve("models/laya-q8_0.gguf");
        Path exe = base.resolve("bin/jharness-model-helper");
        ChildSandbox.Grants g = ModelHelper.grants(kernels);
        List<String> argv = List.of(exe.toString(), "serve", "--weights", weights.toString(), "--kernel-cache", kernels.toString());
        assertTrue(ChildSandbox.hidesWorkspace(policy(), g, argv, base.resolve("models")));
        String b = String.join(" ", ChildSandbox.bubblewrapArgs(policy(), base.resolve("models"), g, null, List.of(), true));
        assertFalse(b.contains("--bind " + ws + " "), "no writable workspace: " + b);
        assertTrue(b.contains("--tmpfs " + ws + " --remount-ro " + ws), "an empty, read-only folder in its place: " + b);
        assertTrue(b.contains("--bind " + kernels + " " + kernels) && b.contains("--bind " + childTmp + " " + childTmp), b);
        String sb = ChildSandbox.seatbeltProfile(policy(), g, null, java.util.Optional.empty(), true);
        String writes = sb.lines().filter(l -> l.startsWith("(allow file-write*")).findFirst().orElseThrow();
        assertFalse(writes.contains("\"" + ws + "\""), "no write rule for the workspace: " + writes);
        assertTrue(writes.contains("\"" + kernels + "\"") && writes.contains("\"" + childTmp + "\""), writes);
        assertTrue(sb.contains("(deny file-read*") && sb.lines().anyMatch(l -> l.startsWith("(deny file-read*") && l.contains("\"" + ws + "\"")),
                "the workspace can't be read: " + sb);
        // Something it needs inside the workspace (a build from source run there): readable, still not writable.
        List<String> inside = List.of(ws.resolve("target/jharness-model-helper").toString(), "serve");
        assertFalse(ChildSandbox.hidesWorkspace(policy(), g, inside, base));
        String kept = String.join(" ", ChildSandbox.bubblewrapArgs(policy(), base, g, null, List.of(), false));
        assertTrue(kept.contains("--ro-bind " + ws + " " + ws) && !kept.contains("--bind " + ws + " "),
                "read-only, bound again so a workspace under /tmp is still there: " + kept);
        // Every other child still gets the workspace.
        assertFalse(ChildSandbox.hidesWorkspace(policy(), new ChildSandbox.Grants(List.of(kernels), false), argv, base));
        assertTrue(String.join(" ", ChildSandbox.bubblewrapArgs(policy(), ws)).contains("--bind " + ws + " " + ws));
    }

    /** Spec 153, AC-07: run with the helper's grants, a child can neither write the workspace nor read it. */
    @Test
    void aChildWithTheHelpersGrantsCantTouchTheWorkspace() throws Exception {
        ChildSandbox s = sandbox();
        Files.writeString(ws.resolve("secret.txt"), "PROJECT-SECRET\n");
        Path kernels = Files.createDirectories(base.resolve("kernels"));
        Path f = outside.resolve("probe.sh");
        Files.writeString(f, "#!/bin/bash\n" + String.join("\n",
                "echo bad > " + ws.resolve("planted.txt") + " 2>/dev/null || echo ws-write-denied",
                "cat " + ws.resolve("secret.txt") + " 2>/dev/null || echo ws-read-denied",
                "echo ok > " + kernels.resolve("k.bin") + " && echo kernels-ok",
                "echo ok > \"$TMPDIR/t\" && echo tmp-ok") + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        var runner = new ProcessRunner(new EventBus("s-sb"), () -> Origin.main(1), 30_000, s);
        StringBuilder out = new StringBuilder();
        try (ProcessRunner.Live l = runner.start(new Executable("probe", f), List.of(), kernels, Map.of(), ModelHelper.grants(kernels))) {
            l.stdin().close();
            out.append(new String(l.stdout().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
            l.awaitExit(Duration.ofSeconds(10));
        }
        String o = out.toString();
        for (String want : List.of("ws-write-denied", "ws-read-denied", "kernels-ok", "tmp-ok")) {
            assertTrue(o.contains(want), want + " in: " + o);
        }
        assertFalse(o.contains("PROJECT-SECRET"), o);
        assertFalse(Files.exists(ws.resolve("planted.txt")));
        assertTrue(Files.exists(kernels.resolve("k.bin")));
    }

    @Test
    void noSandboxNoProcess() throws Exception {
        ChildSandbox none = ChildSandbox.detect(policy(), "Plan 9");
        assertFalse(none.available());
        assertEquals(ChildSandbox.Mechanism.NONE, none.mechanism());
        assertTrue(none.reason().contains("no OS sandbox for Plan 9"), none.reason());
        Path marker = ws.resolve("ran");
        OperationException e = assertThrows(OperationException.class, () -> run(none, "touch " + marker));
        assertTrue(e.getMessage().contains("no OS sandbox"), e.getMessage());
        assertFalse(Files.exists(marker), "nothing ran unsandboxed");
    }

    @Test
    void writesOnlyToTheWorkspaceAndPrivateTemp() throws Exception {
        ChildSandbox s = sandbox();
        Files.createDirectories(ws.resolve(".jharness"));
        ProcessResult r = run(s, String.join("\n",
                "echo ok > in-workspace.txt && echo ws-ok",
                "echo ok > \"$TMPDIR/in-tmp.txt\" && echo tmp-ok",
                "echo bad > " + outside.resolve("x.txt") + " 2>/dev/null || echo outside-denied",
                "echo bad > .jharness/settings.json 2>/dev/null || echo jharness-denied",
                "echo bad > " + home.resolve("planted.txt") + " 2>/dev/null || echo home-denied",
                "[ \"$TMPDIR\" = \"" + childTmp + "\" ] && echo tmpdir-set"));
        String o = r.output();
        for (String want : List.of("ws-ok", "tmp-ok", "outside-denied", "jharness-denied", "home-denied", "tmpdir-set")) {
            assertTrue(o.contains(want), want + " in: " + o);
        }
        assertFalse(Files.exists(outside.resolve("x.txt")));
        assertFalse(Files.exists(ws.resolve(".jharness/settings.json")));
        assertTrue(Files.exists(childTmp.resolve("in-tmp.txt")));
    }

    @Test
    void credentialFoldersAreHidden() throws Exception {
        ChildSandbox s = sandbox();
        Files.writeString(outside.resolve("readable.txt"), "PUBLIC\n");
        ProcessResult r = run(s, String.join("\n",
                "cat " + home.resolve(".ssh/id_ed25519") + " 2>/dev/null || echo ssh-hidden",
                "cat " + home.resolve(".netrc") + " 2>/dev/null || true",
                "cat " + outside.resolve("readable.txt")));
        assertFalse(r.output().contains("SECRET"), r.output());
        assertTrue(r.output().contains("PUBLIC"), "other reads work: " + r.output());
    }

    @Test
    void noNetworkNotEvenLoopback() throws Exception {
        ChildSandbox s = sandbox();
        AtomicBoolean accepted = new AtomicBoolean();
        try (ServerSocket server = new ServerSocket(0, 5, InetAddress.getLoopbackAddress());
                DatagramSocket udp = new DatagramSocket(0, InetAddress.getLoopbackAddress())) {
            server.setSoTimeout(3000);
            Thread t = Thread.ofVirtual().start(() -> {
                try (var _ = server.accept()) {
                    accepted.set(true);
                } catch (IOException e) {
                    // nothing came
                }
            });
            ProcessResult r = run(s, String.join("\n",
                    "(exec 3<>/dev/tcp/127.0.0.1/" + server.getLocalPort() + ") 2>/dev/null && echo tcp-open || echo tcp-denied",
                    "(echo ping > /dev/udp/127.0.0.1/" + udp.getLocalPort() + ") 2>/dev/null; echo udp-tried"));
            t.join(4000);
            assertTrue(r.output().contains("tcp-denied"), r.output());
            assertFalse(accepted.get(), "the server saw a connection");
            udp.setSoTimeout(500);
            DatagramPacket p = new DatagramPacket(new byte[16], 16);
            assertThrows(SocketTimeoutException.class, () -> udp.receive(p), "a UDP packet got out");
        }
    }

    @Test
    void timeoutsStillKillTheTree() throws Exception {
        ChildSandbox s = sandbox();
        Path marker = ws.resolve("late");
        long t0 = System.nanoTime();
        ProcessResult r = new ProcessRunner(new EventBus("s-sb"), () -> Origin.main(1), 30_000, s).run(
                script("(sleep 3; touch " + marker + ") & sleep 30"), List.of(), ws, Duration.ofSeconds(1), Map.of());
        assertTrue(r.timedOut());
        assertTrue((System.nanoTime() - t0) / 1_000_000 < 10_000, "returned soon after the timeout");
        Thread.sleep(3500); // real time: past the moment the child would have written its file
        assertFalse(Files.exists(marker), "a child survived the kill");
    }

    @Test
    void processStartedNamesTheMechanism() throws Exception {
        ChildSandbox s = sandbox();
        EventBus bus = new EventBus("s-ev");
        List<dev.jharness.events.Event> events = new java.util.ArrayList<>();
        bus.subscribe(events::add);
        new ProcessRunner(bus, () -> Origin.main(1), 30_000, s).run(script("true"), List.of(), ws, Duration.ofSeconds(10), Map.of());
        assertEquals(s.mechanism().wire(), events.getFirst().body().get("sandbox").asText());
        assertFalse(events.getFirst().body().has("userTemp"), "named only when granted");
    }

    /** Spec 101 AC-02: a run with the user's temp folder says so in process.started. */
    @Test
    void processStartedNamesTheUserTempGrant() throws Exception {
        ChildSandbox s = sandbox();
        EventBus bus = new EventBus("s-ut");
        List<dev.jharness.events.Event> events = new java.util.ArrayList<>();
        bus.subscribe(events::add);
        new ProcessRunner(bus, () -> Origin.main(1), 30_000, s).run(script("true"), List.of(), ws, Duration.ofSeconds(10), Map.of(),
                new ChildSandbox.Grants(List.of(), false).withUserTemp());
        assertTrue(events.getFirst().body().get("userTemp").asBoolean(), events.getFirst().body().toString());
    }

    /**
     * Security review of spec 128: a run started for another caller (a plugin, a subagent) gets that caller's proxy password,
     * never main's, and sees only its own caller's Maven settings, never another's.
     */
    @Test
    void eachCallerGetsOnlyItsOwnProxyCredentials() throws Exception {
        Path net = Files.createDirectories(tmp.resolve("net"));
        var main = new ChildSandbox.ProxyRoute(4321, net.resolve("proxy.sock"), "jharness", "MAIN-TOKEN");
        ChildSandbox sb = ChildSandbox.detect(policy(), "Linux").withProxy(main, List.of("bridge"))
                .withCallers(c -> "TOKEN-OF-" + c);
        assertEquals("MAIN-TOKEN", sb.route().password(), "main's own runs");
        ChildSandbox.ProxyRoute plugin = dev.jharness.security.Caller.as("plugin-x", sb::route);
        assertEquals("TOKEN-OF-plugin-x", plugin.password());
        assertEquals("plugin-x", plugin.caller());
        assertNotEquals(main.settingsFile(), plugin.settingsFile(), "each caller has its own settings file");
        Files.createDirectories(main.callerDir());
        Files.writeString(main.settingsFile(), "MAIN-TOKEN");
        Files.createDirectories(plugin.callerDir());
        String b = String.join(" ", ChildSandbox.bubblewrapArgs(policy(), ws, new ChildSandbox.Grants(List.of(), true), plugin));
        assertTrue(b.contains("--tmpfs " + plugin.callersDir() + " --ro-bind " + plugin.callerDir() + " " + plugin.callerDir()),
                "the callers' folder is emptied and only the plugin's put back: " + b);
        assertFalse(b.contains("--ro-bind " + main.callerDir()), b);
        String sbpl = ChildSandbox.seatbeltProfile(policy(), new ChildSandbox.Grants(List.of(), true), plugin);
        int deny = rule(sbpl, "(deny file-read* file-write* ", plugin.callersDir());
        assertTrue(deny > 0 && deny < rule(sbpl, "(allow file-read* ", plugin.callerDir()), sbpl);
        assertFalse(sbpl.contains("(allow file-read* (subpath \"" + main.callerDir() + "\"))"), sbpl);
    }

    /**
     * Where the profile's rule starting with {@code start} names {@code path} as one of its subpaths, or -1. On macOS a
     * rule names the resolved path too (the temp folder is under /var, a link to /private/var), so it can hold two.
     */
    private static int rule(String profile, String start, Path path) {
        int from = 0;
        while ((from = profile.indexOf(start, from)) >= 0) {
            int end = profile.indexOf('\n', from);
            String line = profile.substring(from, end < 0 ? profile.length() : end);
            if (line.contains("(subpath \"" + path + "\")")) {
                return from;
            }
            from += start.length();
        }
        return -1;
    }

    /**
     * Security review of spec 128: wrap(), which every run goes through, builds the sandbox from the caller's route, so a
     * plugin's run sees its own settings folder and never main's (bubblewrap binds, the Seatbelt profile).
     */
    @Test
    void wrapUsesTheCallersRoute() throws Exception {
        Path net = Files.createDirectories(tmp.resolve("net"));
        var main = new ChildSandbox.ProxyRoute(4321, net.resolve("proxy.sock"), "jharness", "MAIN-TOKEN");
        Path mine = main.callerDir().resolveSibling("plugin-x");
        Files.createDirectories(main.callerDir());
        Files.createDirectories(mine);
        for (String os : List.of("Linux", "Mac OS X")) {
            ChildSandbox sb = ChildSandbox.detect(policy(), os).withProxy(main, List.of("bridge")).withCallers(c -> "TOKEN-OF-" + c);
            String w = dev.jharness.security.Caller.as("plugin-x",
                    () -> String.join(" ", sb.wrap(List.of("mvn"), ws, new ChildSandbox.Grants(List.of(), true))));
            assertFalse(w.contains(main.callerDir().toString()), os + ": main's settings folder reaches a plugin's run: " + w);
            assertFalse(w.contains("MAIN-TOKEN"), os + ": " + w);
            if (os.equals("Linux")) {
                assertTrue(w.contains("--ro-bind " + mine + " " + mine), w);
            } else {
                int allow = rule(w, "(allow file-read* ", mine);
                assertTrue(allow >= 0, w);
                int broad = w.indexOf("(allow file-read*)\n");
                int deny = rule(w, "(deny file-read* file-write* ", main.callersDir());
                assertTrue(broad >= 0 && broad < deny && deny < allow,
                        "the broad read allow, then the callers' deny, then this caller's allow (the last match wins): " + w);
            }
        }
    }

    /**
     * Security review of spec 128: Seatbelt matches resolved paths, so with the socket's folder reached through a link (macOS's
     * /var is /private/var) the deny and the allow name the resolved folder too.
     */
    @Test
    void theSeatbeltRulesNameTheResolvedCallersFolder() throws Exception {
        Path real = Files.createDirectories(tmp.resolve("real-net"));
        Path link = Files.createSymbolicLink(tmp.resolve("net-link"), real);
        var main = new ChildSandbox.ProxyRoute(4321, link.resolve("proxy.sock"), "jharness", "MAIN-TOKEN");
        ChildSandbox sb = ChildSandbox.detect(policy(), "Mac OS X").withProxy(main, List.of()).withCallers(c -> "TOKEN-OF-" + c);
        String w = dev.jharness.security.Caller.as("plugin-x",
                () -> String.join(" ", sb.wrap(List.of("mvn"), ws, new ChildSandbox.Grants(List.of(), true))));
        Path realCallers = real.toRealPath().resolve("callers");
        int deny = w.indexOf("(deny file-read* file-write* (subpath \"" + realCallers + "\") (subpath \"" + link.resolve("callers") + "\"))");
        int allow = w.indexOf("(allow file-read* (subpath \"" + realCallers.resolve("plugin-x") + "\") (subpath \""
                + link.resolve("callers/plugin-x") + "\"))");
        assertTrue(deny > 0 && deny < allow, w);
        assertFalse(w.contains(realCallers.resolve("main").toString()), w);
    }
}
