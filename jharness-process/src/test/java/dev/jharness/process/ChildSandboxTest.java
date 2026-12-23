package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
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
        base = Files.createTempDirectory(
                        Files.createDirectories(Path.of("target", "sandbox-test"))
                                .toAbsolutePath(),
                        "t-")
                .toRealPath();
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

    /** Spec 197: a sandbox whose children also read these folders, as {@code processes.readable} gives them. */
    private ChildSandbox seeing(Path... readable) {
        ChildSandbox s = ChildSandbox.detect(policy().withReadable(List.of(readable)));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        return s;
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
        return new ProcessRunner(new EventBus("s-sb"), () -> Origin.main(1), 30_000, s)
                .run(script(body), List.of(), ws, Duration.ofSeconds(20), Map.of());
    }

    @Test
    void seatbeltProfileDeniesByDefault() {
        String p = ChildSandbox.seatbeltProfile(policy());
        assertTrue(p.startsWith("(version 1)\n(deny default)\n"), p);
        assertTrue(p.contains("(allow file-write* (subpath \"" + ws + "\") (subpath \"" + childTmp + "\")"), p);
        assertTrue(p.contains("(deny file-write* (subpath \"" + ws.resolve(".jharness") + "\"))"), p);
        assertTrue(
                p.contains("(subpath \"" + home.resolve(".ssh") + "\")")
                        && p.contains("(subpath \"" + home.resolve(".jharness") + "\")"),
                p);
        assertFalse(p.contains("network"), "no network rule means no network: " + p);
        assertEquals("\"/a \\\"b\\\" \\\\c\"", ChildSandbox.quote(Path.of("/a \"b\" \\c")));
    }

    /**
     * Spec 184 (D-220, F-07): every profile denies the keychain's Mach services and the real user's keychain folder, after
     * every allow, so no grant reopens them; trustd stays reachable for TLS trust (the system keychain goes with securityd).
     */
    @Test
    void seatbeltProfileDeniesTheKeychain() {
        Path keychains = Path.of(System.getProperty("user.home"), "Library", "Keychains")
                .toAbsolutePath()
                .normalize();
        var route = new ChildSandbox.ProxyRoute(4321, tmp.resolve("proxy.sock"), "u", "p");
        var all = new ChildSandbox.Grants(List.of(keychains), true, true, true).withUserTemp();
        // The keychain's services on macOS 27 (the MachServices of securityd, secd, the security agents,
        // KeychainStasher,
        // the cloud keychain proxy, keychain sharing and CryptoTokenKit's clients); trustd isn't one of them.
        List<String> services = List.of(
                "com.apple.SecurityServer",
                "com.apple.securityd",
                "com.apple.securityd.systemkeychain",
                "com.apple.securityd.xpc",
                "com.apple.securityd.general",
                "com.apple.securityd.ckks",
                "com.apple.securityd.sos",
                "com.apple.securityd.aps",
                "com.apple.security.octagon",
                "com.apple.security.kcsharing",
                "com.apple.security.escrow-update",
                "com.apple.security.KeychainStasher",
                "com.apple.security.cloudkeychainproxy3",
                "com.apple.keychainsharingmessagingd",
                "com.apple.security.agent",
                "com.apple.security.agent.login",
                "com.apple.ctkd.token-client",
                "com.apple.ctkd.slot-client");
        // Spec 194: the deny follows the allowed list (MachServices), so it holds even if the list ever grows.
        String denied = "(deny mach-lookup"
                + String.join(
                        "",
                        services.stream()
                                .map(n -> " (global-name \"" + n + "\")")
                                .toList()) + ")\n";
        String mach = MachServices.rule() + denied;
        String files = "(deny file-read* file-write* (subpath " + ChildSandbox.quote(keychains) + ")";
        for (String p :
                List.of(ChildSandbox.seatbeltProfile(policy()), ChildSandbox.seatbeltProfile(policy(), all, route))) {
            assertTrue(p.contains(mach), p);
            int deny = p.lastIndexOf(files);
            assertTrue(deny > 0, p);
            assertTrue(
                    deny > p.lastIndexOf("(allow file-read*") && deny > p.lastIndexOf("(allow file-write*"),
                    "the deny comes last: " + p);
            assertFalse(
                    denied.contains("trustd") || p.contains("\"/Library/Keychains"), "TLS trust stays reachable: " + p);
            assertTrue(p.contains("(global-name \"com.apple.trustd\")"), "trustd is on the allowed list: " + p);
        }
    }

    /** Spec 075: only the model helper's grant allows POSIX semaphores, and it adds no network. */
    @Test
    void semaphoresOnlyForTheModelHelper() {
        Path kernels = home.resolve(".cache/jharness/models/kernels");
        String helper = ChildSandbox.seatbeltProfile(
                policy(), new ChildSandbox.Grants(List.of(kernels), false, false, true), null);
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
        List<String> b =
                ChildSandbox.bubblewrapArgs(policy(), ws, new ChildSandbox.Grants(List.of(cache), true), route);
        assertTrue(b.contains("--unshare-all"), b.toString());
        assertFalse(b.contains("--share-net"), b.toString());
        assertTrue(String.join(" ", b).contains("--bind " + cache + " " + cache), b.toString());
        assertTrue(
                String.join(" ", b)
                        .contains("--ro-bind " + tmp + " " + tmp + " --bind " + route.socket() + " " + route.socket()),
                "the socket's folder, with Maven's settings, read-only under the private /tmp (spec 101): " + b);
        assertFalse(
                String.join(
                                " ",
                                ChildSandbox.bubblewrapArgs(
                                        policy(), ws, new ChildSandbox.Grants(List.of(cache), false), route))
                        .contains("--ro-bind " + tmp + " "),
                "no network, no socket folder");
    }

    /** Spec 101 AC-02, AC-03: only a userTemp grant opens the user's temp folder in the Seatbelt profile. */
    @Test
    void onlyAUserTempGrantWritesTheUserTempFolder() throws Exception {
        Path userTemp =
                Files.createDirectories(tmp.resolve("var/folders/ab/xyz/T")).toRealPath();
        var route = new ChildSandbox.ProxyRoute(4321, tmp.resolve("proxy.sock"), "u", "p");
        var g = new ChildSandbox.Grants(List.of(), true);
        assertFalse(g.userTemp());
        assertTrue(g.withUserTemp().userTemp()
                && g.withUserTemp().serving(8080, tmp.resolve("s/s")).userTemp());
        String with = ChildSandbox.seatbeltProfile(policy(), g.withUserTemp(), route, java.util.Optional.of(userTemp));
        assertTrue(
                with.contains("(allow file-write* (subpath \"" + ws + "\") (subpath \"" + childTmp + "\") (subpath \""
                        + userTemp + "\")"),
                with);
        assertFalse(ChildSandbox.seatbeltProfile(policy(), g, route).contains(userTemp.toString()));
        assertEquals(
                ChildSandbox.bubblewrapArgs(policy(), ws, g, route),
                ChildSandbox.bubblewrapArgs(policy(), ws, g.withUserTemp(), route),
                "Linux has its private /tmp instead");
        var tool = ToolDefinitions.defaults();
        assertTrue(
                BuildOperations.grants(tool.get("maven"), "native", List.of()).userTemp());
        assertTrue(BuildOperations.grants(tool.get("gradle"), "nativeCompile", List.of())
                .userTemp());
        for (String op :
                List.of("compile", "test", "verify", "package", "install", "clean", "spring-boot:run", "quarkus:dev")) {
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
        ProcessResult r = run(
                s,
                String.join(
                        "\n",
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
        ProcessResult named = new ProcessRunner(new EventBus("s-named"), () -> Origin.main(1), 30_000, s)
                .run(
                        script("cat \"$1\"; echo bad > \"$1\" 2>/dev/null || echo named-read-only"),
                        List.of(hostFile.toString()),
                        ws,
                        Duration.ofSeconds(20),
                        Map.of());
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
        ProcessResult r = new ProcessRunner(new EventBus("s-link"), () -> Origin.main(1), 30_000, s)
                .run(
                        script("cat \"$1\" && echo k > \"$2/k.txt\" && echo kernel-written"),
                        List.of(link.resolve("weights.bin").toString(), kLink.toString()),
                        ws,
                        Duration.ofSeconds(20),
                        Map.of(),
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
            assertEquals(
                    List.of(tmp.toRealPath(), file.toRealPath()),
                    ChildSandbox.namedUnderTmp(List.of(
                            prog.toString(),
                            "-x",
                            file.toString(),
                            "/tmp",
                            tmp.resolve("missing").toString(),
                            "/usr/bin")));
        }
        String b = String.join(
                " ",
                ChildSandbox.bubblewrapArgs(
                        policy(),
                        ws,
                        ChildSandbox.Grants.NONE,
                        null,
                        List.of(ws.resolve("sub")),
                        false,
                        HostSockets.NONE));
        assertTrue(
                b.contains("--tmpfs /tmp --ro-bind " + ws.resolve("sub") + " " + ws.resolve("sub") + " --bind " + ws
                        + " " + ws),
                b);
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
        String none = ChildSandbox.seatbeltProfile(
                policy(), new ChildSandbox.Grants(List.of(), false).serving(9000, sock), route);
        assertTrue(
                none.contains("localhost:9000") && !none.contains("network-outbound"),
                "a server with no network: " + none);
        List<String> b = ChildSandbox.bubblewrapArgs(policy(), ws, g, route);
        assertTrue(b.contains("--unshare-all") && !b.contains("--share-net"), b.toString());
        assertTrue(String.join(" ", b).contains("--bind " + sock.getParent() + " " + sock.getParent()), b.toString());
        assertThrows(IllegalArgumentException.class, () -> new ChildSandbox.Grants(List.of(), false).serving(80, sock));
        ChildSandbox s = sandbox();
        if (s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP) {
            ChildSandbox withBridge = s.withProxy(route, List.of("bridge"));
            String w = String.join(" ", withBridge.wrap(List.of("server"), ws, g));
            assertTrue(
                    w.endsWith("-- bridge " + route.socket() + " 4321 --auth " + route.authFile() + " --serve " + sock
                            + " 8080 -- server"),
                    w);
            String n = String.join(
                    " ",
                    withBridge.wrap(
                            List.of("server"), ws, new ChildSandbox.Grants(List.of(), false).serving(8080, sock)));
            assertTrue(
                    n.endsWith("-- bridge - 0 --serve " + sock + " 8080 -- server"),
                    "no proxy, still the bridge: " + n);
        }
    }

    @Test
    void gradleAloneGetsLoopback() {
        var route = new ChildSandbox.ProxyRoute(4321, tmp.resolve("proxy.sock"), "u", "p");
        String p = ChildSandbox.seatbeltProfile(
                policy(), BuildOperations.grants(ToolDefinitions.defaults().get("gradle"), List.of()), route);
        assertTrue(p.contains("(allow network-outbound (remote ip \"localhost:4321\"))"), p);
        assertTrue(p.contains("(allow network-bind (local ip \"localhost:*\"))"), p);
        assertTrue(p.contains("(allow network-inbound (local ip \"localhost:*\"))"), p);
        assertTrue(p.contains("(allow network-outbound (remote ip \"localhost:*\"))"), p);
        assertFalse(
                p.contains("remote ip \"*:") || p.contains("(remote tcp") || p.contains("(allow network*"),
                "only loopback: " + p);
        for (var tool : List.of(
                ToolDefinitions.defaults().get("maven"),
                ToolDefinitions.defaults().get("npm"))) {
            String q = ChildSandbox.seatbeltProfile(policy(), BuildOperations.grants(tool, List.of()), route);
            assertFalse(q.contains("localhost:*"), tool.name() + ": " + q);
        }
        assertThrows(IllegalArgumentException.class, () -> new ChildSandbox.Grants(List.of(), false, true));
        List<String> b = ChildSandbox.bubblewrapArgs(
                policy(), ws, BuildOperations.grants(ToolDefinitions.defaults().get("gradle"), List.of()), route);
        assertTrue(b.contains("--unshare-all") && !b.contains("--share-net"), b.toString());
    }

    @Test
    void bubblewrapArguments() {
        List<String> a = ChildSandbox.bubblewrapArgs(
                policy(), ws, ChildSandbox.Grants.NONE, null, List.of(), false, HostSockets.NONE);
        String s = String.join(" ", a);
        // Spec 197: an empty root with the allowlist bound in, never all of /.
        assertTrue(
                s.startsWith("/usr/bin/bwrap --die-with-parent --new-session --unshare-all --ro-bind ")
                        && s.contains(" --ro-bind /usr /usr "),
                s);
        assertFalse(s.contains("--ro-bind / /"), s);
        // /etc a folder (Linux) or a link kept as a link (macOS, where these arguments are only built).
        assertTrue(
                s.contains(" --ro-bind /sys /sys ")
                        && (s.contains(" --ro-bind /etc /etc ") || s.contains(" --symlink private/etc /etc ")),
                s);
        assertTrue(
                s.contains(" --dev /dev --proc /proc --tmpfs /tmp --bind " + ws + " "),
                "a private /tmp before every bind (spec 101): " + s);
        // Spec 194: the runtime folders are emptied right after /tmp, before the binds that may lie inside them.
        String run = String.join(
                " ",
                ChildSandbox.bubblewrapArgs(
                        policy(),
                        ws,
                        ChildSandbox.Grants.NONE,
                        null,
                        List.of(),
                        false,
                        new HostSockets(List.of(Path.of("/run")), List.of())));
        assertTrue(
                run.contains(" --tmpfs /tmp --tmpfs /run ")
                        && run.indexOf("--tmpfs /run") < run.indexOf("--bind " + ws),
                run);
        assertTrue(
                s.contains("--bind " + ws + " " + ws + " --ro-bind " + ws.resolve(".jharness") + " "
                        + ws.resolve(".jharness")),
                s);
        assertTrue(s.contains("--bind " + childTmp + " " + childTmp), s);
        assertFalse(s.contains(home.toString()), "spec 197: a home outside the root needs no hidden paths: " + s);
        String h = String.join(
                " ",
                ChildSandbox.bubblewrapArgs(
                        policy().withReadable(List.of(home)),
                        ws,
                        ChildSandbox.Grants.NONE,
                        null,
                        List.of(),
                        false,
                        HostSockets.NONE));
        assertTrue(h.contains("--tmpfs " + home.resolve(".ssh")), "hidden folders become empty: " + h);
        assertTrue(
                h.contains("--ro-bind " + ChildSandbox.emptyFile(policy()) + " " + home.resolve(".netrc")),
                "hidden files become empty: " + h);
        assertTrue(
                h.indexOf("--ro-bind " + home + " ") < h.indexOf("--tmpfs " + home.resolve(".ssh")),
                "after the allowlist: " + h);
        assertFalse(h.contains(home.resolve(".aws").toString()), "missing paths are skipped: " + h);
        assertTrue(s.endsWith("--remount-ro / --chdir " + ws), "the root read-only, last: " + s);
        assertTrue(a.contains("--unshare-all"), "includes the network namespace");
    }

    /** Spec 153, AC-07: the model helper's grants bind no workspace; it is hidden when nothing the helper needs is in it. */
    @Test
    void theModelHelperGetsNoWorkspace() {
        Path kernels = base.resolve("models/kernels");
        Path weights = base.resolve("models/laya-q8_0.gguf");
        Path exe = base.resolve("bin/jharness-model-helper");
        ChildSandbox.Grants g = ModelHelper.grants(kernels);
        List<String> argv =
                List.of(exe.toString(), "serve", "--weights", weights.toString(), "--kernel-cache", kernels.toString());
        assertTrue(ChildSandbox.hidesWorkspace(policy(), g, argv, base.resolve("models")));
        String b = String.join(
                " ", ChildSandbox.bubblewrapArgs(policy(), base.resolve("models"), g, null, List.of(), true));
        assertFalse(b.contains("--bind " + ws + " "), "no writable workspace: " + b);
        assertTrue(
                b.contains("--tmpfs " + ws + " --remount-ro " + ws), "an empty, read-only folder in its place: " + b);
        assertTrue(
                b.contains("--bind " + kernels + " " + kernels) && b.contains("--bind " + childTmp + " " + childTmp),
                b);
        String sb = ChildSandbox.seatbeltProfile(policy(), g, null, java.util.Optional.empty(), true);
        String writes = sb.lines()
                .filter(l -> l.startsWith("(allow file-write*"))
                .findFirst()
                .orElseThrow();
        assertFalse(writes.contains("\"" + ws + "\""), "no write rule for the workspace: " + writes);
        assertTrue(writes.contains("\"" + kernels + "\"") && writes.contains("\"" + childTmp + "\""), writes);
        assertTrue(
                sb.contains("(deny file-read*")
                        && sb.lines().anyMatch(l -> l.startsWith("(deny file-read*") && l.contains("\"" + ws + "\"")),
                "the workspace can't be read: " + sb);
        // Something it needs inside the workspace (a build from source run there): readable, still not writable.
        List<String> inside = List.of(ws.resolve("target/jharness-model-helper").toString(), "serve");
        assertFalse(ChildSandbox.hidesWorkspace(policy(), g, inside, base));
        String kept = String.join(" ", ChildSandbox.bubblewrapArgs(policy(), base, g, null, List.of(), false));
        assertTrue(
                kept.contains("--ro-bind " + ws + " " + ws) && !kept.contains("--bind " + ws + " "),
                "read-only, bound again so a workspace under /tmp is still there: " + kept);
        // Every other child still gets the workspace.
        assertFalse(
                ChildSandbox.hidesWorkspace(policy(), new ChildSandbox.Grants(List.of(kernels), false), argv, base));
        assertTrue(String.join(" ", ChildSandbox.bubblewrapArgs(policy(), ws)).contains("--bind " + ws + " " + ws));
    }

    /** Spec 153, AC-07: run with the helper's grants, a child can neither write the workspace nor read it. */
    @Test
    void aChildWithTheHelpersGrantsCantTouchTheWorkspace() throws Exception {
        ChildSandbox s = sandbox();
        Files.writeString(ws.resolve("secret.txt"), "PROJECT-SECRET\n");
        Path kernels = Files.createDirectories(base.resolve("kernels"));
        Path f = outside.resolve("probe.sh");
        Files.writeString(
                f,
                "#!/bin/bash\n"
                        + String.join(
                                "\n",
                                "echo bad > " + ws.resolve("planted.txt") + " 2>/dev/null || echo ws-write-denied",
                                "cat " + ws.resolve("secret.txt") + " 2>/dev/null || echo ws-read-denied",
                                "echo ok > " + kernels.resolve("k.bin") + " && echo kernels-ok",
                                "echo ok > \"$TMPDIR/t\" && echo tmp-ok")
                        + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        var runner = new ProcessRunner(new EventBus("s-sb"), () -> Origin.main(1), 30_000, s);
        StringBuilder out = new StringBuilder();
        try (ProcessRunner.Live l =
                runner.start(new Executable("probe", f), List.of(), kernels, Map.of(), ModelHelper.grants(kernels))) {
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
        ProcessResult r = run(
                s,
                String.join(
                        "\n",
                        "echo ok > in-workspace.txt && echo ws-ok",
                        "echo ok > \"$TMPDIR/in-tmp.txt\" && echo tmp-ok",
                        "echo bad > " + outside.resolve("x.txt") + " 2>/dev/null || echo outside-denied",
                        "echo bad > .jharness/settings.json 2>/dev/null || echo jharness-denied",
                        "echo bad > " + home.resolve("planted.txt") + " 2>/dev/null || echo home-denied",
                        "[ \"$TMPDIR\" = \"" + childTmp + "\" ] && echo tmpdir-set"));
        String o = r.output();
        for (String want :
                List.of("ws-ok", "tmp-ok", "outside-denied", "jharness-denied", "home-denied", "tmpdir-set")) {
            assertTrue(o.contains(want), want + " in: " + o);
        }
        assertFalse(Files.exists(outside.resolve("x.txt")));
        assertFalse(Files.exists(ws.resolve(".jharness/settings.json")));
        assertTrue(Files.exists(childTmp.resolve("in-tmp.txt")));
    }

    /**
     * Spec 197 AC-01 (D-227): a bubblewrap child's root holds only the allowlist. A host folder outside it isn't there, the
     * root can't be written, and bash, Python, git and the JDK still run.
     */
    @Test
    void aChildsRootHoldsOnlyTheAllowlist() throws Exception {
        ChildSandbox s = sandbox();
        assumeTrue(s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP, "Linux only");
        Files.writeString(outside.resolve("unlisted.txt"), "UNLISTED\n");
        String java = Path.of(System.getProperty("java.home"), "bin", "java").toString();
        ProcessResult r = new ProcessRunner(new EventBus("s-root"), () -> Origin.main(1), 30_000, s)
                .run(
                        script(String.join(
                                "\n",
                                "cat " + outside.resolve("unlisted.txt") + " 2>/dev/null || echo outside-unseen",
                                "[ -e " + base + " ] || echo base-unseen",
                                "[ -e /var/lib ] || echo var-lib-unseen",
                                "[ -e /srv ] || echo srv-unseen",
                                "[ -e /root ] || echo root-home-unseen",
                                "touch /planted 2>/dev/null || echo root-read-only",
                                "/usr/bin/python3 -I -c 'print(\"python-\" + \"ok\")'",
                                "git --version >/dev/null && echo git-ok",
                                "\"$JAVA_HOME/bin/java\" -version 2>&1 | grep -q version && echo java-ok")),
                        List.of(),
                        ws,
                        Duration.ofSeconds(30),
                        Map.of("JAVA_HOME", System.getProperty("java.home")));
        String o = r.output();
        for (String want : List.of(
                "outside-unseen",
                "base-unseen",
                "var-lib-unseen",
                "srv-unseen",
                "root-home-unseen",
                "root-read-only",
                "python-ok",
                "git-ok",
                "java-ok")) {
            assertTrue(o.contains(want), want + " in: " + o + " (" + java + ")");
        }
        assertFalse(o.contains("UNLISTED"), o);
    }

    @Test
    void credentialFoldersAreHidden() throws Exception {
        // Spec 197: the home and the outside folder are on the allowlist here, as processes.readable puts them, so a
        // read
        // there works and the hidden folders inside them are what keeps the keys out.
        ChildSandbox s = seeing(home, outside);
        Files.writeString(outside.resolve("readable.txt"), "PUBLIC\n");
        ProcessResult r = run(
                s,
                String.join(
                        "\n",
                        "cat " + home.resolve(".ssh/id_ed25519") + " 2>/dev/null || echo ssh-hidden",
                        "cat " + home.resolve(".netrc") + " 2>/dev/null || true",
                        "cat " + outside.resolve("readable.txt")));
        assertFalse(r.output().contains("SECRET"), r.output());
        assertTrue(r.output().contains("PUBLIC"), "other reads work: " + r.output());
    }

    /** Spec 177, F-06: the credential files of other tools, besides D-048's folders. */
    static final List<String> MORE_CREDENTIALS = List.of(
            ".git-credentials",
            ".config/gh/hosts.yml",
            ".config/hub",
            ".config/glab-cli/config.yml",
            ".docker/config.json",
            ".kube/config",
            ".npmrc",
            ".yarnrc.yml",
            ".m2/settings.xml",
            ".m2/settings-security.xml",
            ".gradle/gradle.properties",
            ".cargo/credentials",
            ".cargo/credentials.toml",
            ".pypirc",
            ".gem/credentials",
            ".terraform.d/credentials.tfrc.json",
            ".azure/msal_token_cache.json",
            ".config/op/config",
            ".vault-token",
            ".pgpass",
            ".my.cnf",
            ".s3cfg",
            ".boto",
            ".oci/config",
            ".composer/auth.json",
            ".config/composer/auth.json",
            ".huggingface/token",
            ".cache/huggingface/token",
            // Spec 186: the XDG places of the same files: git's credential store, RubyGems' credentials, Podman's
            // registry logins (Docker's config.json), pnpm's npmrc; and MySQL's login paths beside .my.cnf.
            ".config/git/credentials",
            ".local/share/gem/credentials",
            ".config/containers/auth.json",
            ".config/pnpm/rc",
            ".mylogin.cnf",
            // Spec 186: pip (shipped), Poetry, Bundler, Terraform's CLI config, NuGet and Helm's registry logins.
            ".config/pip/pip.conf",
            ".pip/pip.conf",
            ".config/pypoetry/auth.toml",
            ".bundle/config",
            ".terraformrc",
            ".nuget/NuGet/NuGet.Config",
            ".config/helm/registry/config.json",
            // Spec 186: where pip, Poetry, Helm, pnpm and glab keep the same files on macOS.
            "Library/Application Support/pip/pip.conf",
            "Library/Application Support/pypoetry/auth.toml",
            "Library/Preferences/helm/registry/config.json",
            "Library/Preferences/pnpm/rc",
            "Library/Application Support/glab-cli/config.yml");

    private void plantCredentials() throws IOException {
        for (String c : MORE_CREDENTIALS) {
            Path f = home.resolve(c);
            Files.createDirectories(f.getParent());
            Files.writeString(f, "SECRET-" + c + "\n");
        }
        Files.createDirectories(home.resolve(".m2/repository"));
        Files.writeString(home.resolve(".m2/repository/cached.pom"), "PUBLIC-POM\n");
    }

    /** Spec 177 AC-01: a child reads none of the widened list, changes none of it, and reads the rest of the home still. */
    @Test
    void everyCredentialFileOnTheListIsHidden() throws Exception {
        plantCredentials();
        // Spec 197: with the home on the allowlist, as processes.readable puts it; the hidden paths stay hidden inside
        // it.
        ChildSandbox s = seeing(home);
        StringBuilder b = new StringBuilder();
        for (String c : MORE_CREDENTIALS) {
            b.append("cat '").append(home.resolve(c)).append("' 2>/dev/null\n");
            b.append("echo x > '")
                    .append(home.resolve(c))
                    .append("' 2>/dev/null && echo wrote-")
                    .append(c.replace(' ', '_'))
                    .append('\n');
        }
        b.append("cat ").append(home.resolve(".m2/repository/cached.pom")).append('\n');
        ProcessResult r = run(s, b.toString());
        assertFalse(r.output().contains("SECRET"), r.output());
        assertTrue(r.output().contains("PUBLIC-POM"), "the rest of the home is readable: " + r.output());
        for (String c : MORE_CREDENTIALS) {
            assertEquals("SECRET-" + c + "\n", Files.readString(home.resolve(c)), c);
        }
    }

    /**
     * Spec 186 (D-222): a hidden file reads as empty on Linux, as the user guide says, and can't be written; on macOS
     * Seatbelt refuses it. Before, Linux bound /dev/null, which bubblewrap's nodev binds refuse (EACCES).
     */
    @Test
    void aHiddenFileReadsAsEmptyOnLinuxAndIsRefusedOnMacOs() throws Exception {
        plantCredentials();
        Files.writeString(ws.resolve(".env"), "SECRET-ENV\n");
        // Spec 197: the home in the root, so the hidden file is there to read.
        ChildSandbox s = seeing(home);
        String o = run(
                        s,
                        String.join(
                                "\n",
                                "if cat " + home.resolve(".npmrc") + " >/dev/null 2>&1; then echo npmrc-read-$(wc -c < "
                                        + home.resolve(".npmrc") + "); else echo npmrc-refused; fi",
                                "if cat .env >/dev/null 2>&1; then echo env-read-$(wc -c < .env); else echo env-refused; fi",
                                "echo x > " + home.resolve(".npmrc") + " 2>/dev/null && echo wrote-npmrc",
                                "echo x > .env 2>/dev/null && echo wrote-env"))
                .output()
                .replace(" ", "");
        if (s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP) {
            assertTrue(o.contains("npmrc-read-0") && o.contains("env-read-0"), "empty on Linux: " + o);
        } else {
            assertTrue(o.contains("npmrc-refused") && o.contains("env-refused"), "refused on macOS: " + o);
        }
        assertFalse(o.contains("wrote-"), o);
        assertFalse(o.contains("SECRET"), o);
        assertEquals("SECRET-.npmrc\n", Files.readString(home.resolve(".npmrc")));
        assertEquals(0, Files.size(ChildSandbox.emptyFile(s.policy())), "the stand-in file stays empty");
    }

    /**
     * Spec 186: the stand-in for hidden files is shared by every run, so no child may write it, even one whose writable
     * folders hold it, as a workspace at the host's /tmp does: the stand-in's folder is hidden from that run.
     */
    @Test
    void aRunThatCanWriteTheTempFolderCantFillTheStandIn() throws Exception {
        plantCredentials();
        // A policy of its own (not a session's), whose stand-in stays under the host's temp folder.
        ChildSandbox s = ChildSandbox.detect(
                new ChildSandbox.Policy(ws, childTmp, List.of(home.resolve(".npmrc"), home.resolve(".ssh"))));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        assumeTrue(s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP, "the stand-in is Linux's");
        Path standIn = ChildSandbox.emptyFile();
        Path folder = standIn.getParent().getParent();
        String o = run(
                        s,
                        String.join(
                                "\n",
                                "chmod u+w " + standIn + " 2>/dev/null && echo chmod-done",
                                "echo FILLED > " + standIn + " 2>/dev/null && echo filled",
                                "cat " + home.resolve(".npmrc") + " 2>/dev/null"),
                        new ChildSandbox.Grants(List.of(folder), false, false))
                .output();
        assertFalse(o.contains("FILLED"), o);
        assertEquals(0, Files.size(standIn), "the stand-in stays empty: " + o);
        assertFalse(Files.isWritable(standIn), "and read-only");
        // The workspace at the stand-in's temp folder, the host's /tmp, gets the same (git's grant, which doesn't walk
        // the
        // workspace for deny-listed files: a shared /tmp holds too many).
        ChildSandbox.Grants git = new ChildSandbox.Grants(
                List.of(),
                false,
                false,
                false,
                0,
                null,
                false,
                false,
                new ChildSandbox.Reads(List.of(), List.of(), true));
        List<String> args = ChildSandbox.bubblewrapArgs(
                new ChildSandbox.Policy(folder, childTmp, List.of(home.resolve(".npmrc"))), folder, git, null);
        int bind = args.indexOf("--bind");
        int mask = args.indexOf(standIn.getParent().toString());
        assertTrue(
                bind >= 0 && mask > bind && args.get(mask - 1).equals("--tmpfs"),
                "the stand-in's folder is hidden after the binds: " + args);
    }

    /**
     * Spec 186: a variable that names a link to a folder holding the workspace or the home hides neither; the check
     * runs on the resolved paths.
     */
    @Test
    void aVariableLinkingToTheWorkspacesParentHidesNothing() throws Exception {
        Path toWsParent = Files.createSymbolicLink(outside.resolve("ws-parent"), ws.getParent());
        Path toHome = Files.createSymbolicLink(outside.resolve("home-link"), home);
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(
                ws,
                childTmp,
                home,
                List.of(),
                Map.of("GH_CONFIG_DIR", toWsParent.toString(), "GNUPGHOME", toHome.toString()));
        assertFalse(
                p.hidden().contains(toWsParent) || p.hidden().contains(toHome),
                p.hidden().toString());
        ChildSandbox s = ChildSandbox.detect(p);
        assertAvailableWhereThePlainPolicyIs(s);
    }

    /**
     * Spec 186: {@code KUBECONFIG=<(...)} names {@code /dev/fd/N}, which bubblewrap can't bind over in its own
     * {@code /dev}; entries there, or linking there, are skipped. A pipe elsewhere is still covered.
     */
    @Test
    void aVariableNamingDevFdOrAPipeLeavesTheSandboxWorking() throws Exception {
        Path fifo = outside.resolve("fifo");
        assumeTrue(new ProcessBuilder("mkfifo", fifo.toString()).start().waitFor() == 0, "mkfifo");
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(
                ws,
                childTmp,
                home,
                List.of(),
                Map.of("KUBECONFIG", "/dev/fd/0:/proc/self/fd/0:" + fifo, "NETRC", "/dev/fd/1"));
        assertFalse(
                p.hidden().stream().anyMatch(h -> h.startsWith("/dev") || h.startsWith("/proc")),
                p.hidden().toString());
        assertTrue(p.hidden().contains(fifo), "a pipe outside /dev stays hidden: " + p.hidden());
        ChildSandbox s = ChildSandbox.detect(p);
        assertAvailableWhereThePlainPolicyIs(s);
        // And a policy listing them anyway binds nothing under /dev, and the stand-in over the pipe.
        ChildSandbox.Policy raw =
                new ChildSandbox.Policy(ws, childTmp, List.of(Path.of("/dev/fd/0"), Path.of("/proc/self/fd/0"), fifo));
        String j = String.join(
                " ",
                ChildSandbox.bubblewrapArgs(
                        raw.withReadable(List.of(outside)),
                        ws,
                        ChildSandbox.Grants.NONE,
                        null,
                        List.of(),
                        false,
                        HostSockets.NONE));
        assertFalse(j.contains(" /dev/fd/0") || j.contains(" /proc/self/fd/0"), j);
        assertTrue(j.contains("--ro-bind " + ChildSandbox.emptyFile(raw) + " " + fifo), j);
    }

    private void assertAvailableWhereThePlainPolicyIs(ChildSandbox s) throws Exception {
        ChildSandbox plain =
                ChildSandbox.detect(ChildSandbox.Policy.forSession(ws, childTmp, home, List.of(), Map.of()));
        assumeTrue(plain.available(), "no OS sandbox here: " + plain.reason());
        assertTrue(s.available(), s.reason());
        assertTrue(run(s, "echo ran").output().contains("ran"));
    }

    /**
     * Spec 186: a session's stand-in lives in JHarness's own folder, which no child can write, not under the host's
     * temp folder; when it is gone it is made there again, never where a running child could fill it.
     */
    @Test
    void aSessionsStandInLivesInJharnessesOwnFolder() throws Exception {
        Files.writeString(home.resolve(".npmrc"), "SECRET\n");
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(ws, childTmp, home, List.of(), Map.of());
        Path standIn = ChildSandbox.emptyFile(p);
        assertTrue(standIn.startsWith(home.resolve(".jharness")), standIn.toString());
        assertFalse(
                standIn.startsWith(Path.of(System.getProperty("java.io.tmpdir")).toRealPath()), standIn.toString());
        String j = String.join(
                " ",
                ChildSandbox.bubblewrapArgs(
                        p.withReadable(List.of(home)),
                        ws,
                        ChildSandbox.Grants.NONE,
                        null,
                        List.of(),
                        false,
                        HostSockets.NONE));
        assertTrue(j.contains("--ro-bind " + standIn + " " + home.resolve(".npmrc")), j);
        Files.delete(standIn);
        Path again = ChildSandbox.emptyFile(p);
        assertEquals(standIn, again);
        assertTrue(Files.isRegularFile(again) && Files.size(again) == 0 && !Files.isWritable(again), again.toString());
        // A stand-in someone filled or made writable is replaced, not used.
        Files.setPosixFilePermissions(again, PosixFilePermissions.fromString("rw-------"));
        Files.writeString(again, "FILLED");
        Path fresh = ChildSandbox.emptyFile(p);
        assertEquals(0, Files.size(fresh));
        assertFalse(Files.isWritable(fresh));
    }

    /**
     * Spec 186: a run that hides no file of its own, only a folder, but can write the stand-in's temp folder, still
     * can't change the stand-in that other runs bind over their hidden files.
     */
    @Test
    void aRunWithoutHiddenFilesCantFillTheStandInEither() throws Exception {
        Files.createDirectories(home.resolve(".ssh"));
        ChildSandbox s = ChildSandbox.detect(new ChildSandbox.Policy(ws, childTmp, List.of(home.resolve(".ssh"))));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        assumeTrue(s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP, "the stand-in is Linux's");
        Path standIn = ChildSandbox.emptyFile();
        String o = run(
                        s,
                        String.join(
                                "\n",
                                "chmod u+w " + standIn + " 2>/dev/null && echo chmod-done",
                                "echo FILLED > " + standIn + " 2>/dev/null && echo filled"),
                        new ChildSandbox.Grants(List.of(standIn.getParent().getParent()), false, false))
                .output();
        assertEquals(0, Files.size(standIn), "the stand-in stays empty: " + o);
        assertFalse(Files.isWritable(standIn), "and read-only: " + o);
    }

    /**
     * Spec 186: the host's XDG folders and the tools' own folder variables move the files; both the default place and
     * the one the variable names are hidden. A relative or empty value is ignored.
     */
    @Test
    void theHostsXdgAndToolFoldersAreHiddenToo() throws Exception {
        Path cfg = outside.resolve("cfg");
        Path data = outside.resolve("data");
        Path gh = outside.resolve("gh-dir");
        Path docker = outside.resolve("docker-dir");
        Path cargo = outside.resolve("cargo-home");
        Path kube1 = outside.resolve("kube/one");
        Path kube2 = outside.resolve("kube/two");
        Map<String, String> env = Map.of(
                "XDG_CONFIG_HOME",
                cfg.toString(),
                "XDG_DATA_HOME",
                data.toString(),
                "GH_CONFIG_DIR",
                gh.toString(),
                "DOCKER_CONFIG",
                docker.toString(),
                "CARGO_HOME",
                cargo.toString(),
                "KUBECONFIG",
                kube1 + ":relative/k::" + kube2);
        List<Path> extra = ChildSandbox.envHidden(env);
        for (Path p : List.of(
                cfg.resolve("git/credentials"),
                cfg.resolve("gh"),
                cfg.resolve("pip/pip.conf"),
                cfg.resolve("containers/auth.json"),
                data.resolve("gem/credentials"),
                gh,
                docker.resolve("config.json"),
                cargo.resolve("credentials"),
                cargo.resolve("credentials.toml"),
                kube1,
                kube2)) {
            assertTrue(extra.contains(p), p + " in " + extra);
        }
        assertTrue(extra.stream().allMatch(Path::isAbsolute), extra.toString());
        assertEquals(
                List.of(),
                ChildSandbox.envHidden(
                        Map.of("XDG_CONFIG_HOME", "relative/cfg", "GH_CONFIG_DIR", "", "KUBECONFIG", "a:b")));
        // Spec 186: the tools' own variables for files and folders already on the list.
        Map<String, String> more = new java.util.HashMap<>();
        for (String v : List.of(
                "GNUPGHOME",
                "AWS_SHARED_CREDENTIALS_FILE",
                "AWS_CONFIG_FILE",
                "GRADLE_USER_HOME",
                "NETRC",
                "NPM_CONFIG_USERCONFIG",
                "npm_config_userconfig",
                "PGPASSFILE",
                "CLOUDSDK_CONFIG",
                "AZURE_CONFIG_DIR",
                "HF_HOME",
                "HF_TOKEN_PATH",
                "PIP_CONFIG_FILE",
                "TF_CLI_CONFIG_FILE",
                "HELM_REGISTRY_CONFIG")) {
            more.put(v, outside.resolve("v-" + v).toString());
        }
        List<Path> moved = ChildSandbox.envHidden(more);
        for (String v : List.of(
                "GNUPGHOME",
                "AWS_SHARED_CREDENTIALS_FILE",
                "AWS_CONFIG_FILE",
                "NETRC",
                "NPM_CONFIG_USERCONFIG",
                "npm_config_userconfig",
                "PGPASSFILE",
                "CLOUDSDK_CONFIG",
                "AZURE_CONFIG_DIR",
                "HF_TOKEN_PATH",
                "PIP_CONFIG_FILE",
                "TF_CLI_CONFIG_FILE",
                "HELM_REGISTRY_CONFIG")) {
            assertTrue(moved.contains(outside.resolve("v-" + v)), v + " in " + moved);
        }
        assertTrue(
                moved.contains(outside.resolve("v-GRADLE_USER_HOME/gradle.properties"))
                        && moved.contains(outside.resolve("v-HF_HOME/token")),
                moved.toString());
        assertEquals(
                new java.util.TreeSet<>(more.keySet())
                                .stream()
                                        .filter(v -> !v.equals("npm_config_userconfig"))
                                        .toList()
                                        .size()
                        + 1,
                moved.size(),
                "one path per variable: " + moved);
        var root = ChildSandbox.Policy.forSession(
                ws,
                childTmp,
                home,
                List.of(),
                Map.of("GH_CONFIG_DIR", "/", "DOCKER_CONFIG", home.toString(), "XDG_CONFIG_HOME", "/"));
        assertFalse(
                root.hidden().stream().anyMatch(h -> home.startsWith(h) || ws.startsWith(h)),
                "nothing that holds the home or the workspace: " + root.hidden());
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(ws, childTmp, home, List.of(), env);
        assertTrue(
                p.hidden().contains(home.resolve(".config/git/credentials")),
                "the default place stays hidden: " + p.hidden());
        List<Path> planted = List.of(
                cfg.resolve("git/credentials"),
                data.resolve("gem/credentials"),
                gh.resolve("hosts.yml"),
                docker.resolve("config.json"),
                cargo.resolve("credentials.toml"),
                kube2);
        for (Path f : planted) {
            Files.createDirectories(f.getParent());
            Files.writeString(f, "SECRET-" + f.getFileName() + "\n");
        }
        ChildSandbox s = ChildSandbox.detect(p);
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        StringBuilder b = new StringBuilder();
        for (Path f : planted) {
            b.append("cat ").append(f).append(" 2>/dev/null\n");
        }
        b.append("echo done\n");
        String o = run(s, b.toString()).output();
        assertFalse(o.contains("SECRET"), o);
        assertTrue(o.contains("done"), o);
    }

    /** Spec 177 AC-02, F-02: deny-listed workspace files are empty and read-only to a child; .git and other files are not. */
    @Test
    void denyListedWorkspaceFilesAreHidden() throws Exception {
        Files.writeString(ws.resolve(".env"), "SECRET-ENV\n");
        Files.createDirectories(ws.resolve("config/deep"));
        Files.writeString(ws.resolve("config/deep/.env.local"), "SECRET-LOCAL\n");
        Files.createDirectories(ws.resolve("certs"));
        Files.writeString(ws.resolve("certs/server.pem"), "SECRET-PEM\n");
        Files.createDirectories(ws.resolve(".git"));
        Files.writeString(ws.resolve(".git/config"), "[core]\nPUBLIC-GIT\n");
        Files.writeString(ws.resolve("App.java"), "PUBLIC-APP\n");
        ChildSandbox s = sandbox();
        ProcessResult r = run(
                s,
                String.join(
                        "\n",
                        "cat .env config/deep/.env.local certs/server.pem 2>/dev/null",
                        "echo x > .env 2>/dev/null && echo wrote-env",
                        "cat .git/config App.java"));
        assertFalse(r.output().contains("SECRET"), r.output());
        assertFalse(r.output().contains("wrote-env"), r.output());
        assertTrue(r.output().contains("PUBLIC-GIT") && r.output().contains("PUBLIC-APP"), r.output());
        assertEquals("SECRET-ENV\n", Files.readString(ws.resolve(".env")));
    }

    /**
     * Spec 210 (D-247, F-15): each folder between the workspace and a hidden file is bound onto itself before the hide
     * binds on Linux and denied writes on macOS; the workspace itself and its {@code .jharness} aren't, and a run that can't
     * write the workspace pins nothing there.
     */
    @Test
    void foldersOnTheWayToAHiddenFileArePinned() throws Exception {
        Path ws = this.ws.toRealPath();
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home);
        Files.createDirectories(ws.resolve("conf/secrets"));
        Files.writeString(ws.resolve("conf/secrets/prod.key"), "SECRET-KEY\n");
        Files.createDirectories(ws.resolve("other"));
        Path conf = ws.resolve("conf");
        Path secrets = ws.resolve("conf/secrets");
        List<String> b = ChildSandbox.bubblewrapArgs(p, ws, ChildSandbox.Grants.NONE, null, List.of());
        int pinConf = indexOfBind(b, "--bind", conf);
        int pinSecrets = indexOfBind(b, "--bind", secrets);
        int hide = b.indexOf(secrets.resolve("prod.key").toString());
        assertTrue(pinConf > 0 && pinConf < pinSecrets && pinSecrets < hide, b.toString());
        assertTrue(pinConf > indexOfBind(b, "--bind", ws), "after the workspace's bind: " + b);
        assertEquals(-1, indexOfBind(b, "--bind", ws.resolve("other")), b.toString());
        assertEquals(
                List.of(conf, secrets),
                ChildSandbox.hidden(p, ChildSandbox.Grants.NONE, false).pins());
        String profile = ChildSandbox.seatbeltProfile(p);
        assertTrue(
                profile.contains("(deny file-write-unlink file-write-mode (literal \"" + conf + "\") (literal \""
                        + secrets + "\"))"),
                profile);
        var readOnly = new ChildSandbox.Grants(List.of(), false).withoutWorkspace();
        assertEquals(
                List.of(),
                ChildSandbox.hidden(p, readOnly, false).pins(),
                "a run that can't write the workspace moves nothing there");
        assertEquals(
                List.of(),
                ChildSandbox.pins(List.of(ws.resolve(".jharness/x/a.key")), List.of(ws), ws.resolve(".jharness")));
    }

    /**
     * Spec 213 (D-249): the walk leaves what a real {@code node_modules} or {@code target} folder holds alone, at any depth:
     * no hide bind or Seatbelt deny, no pin, no clone deny for it; deny-listed files beside it are hidden and pinned as
     * before; a link named {@code target}, another spelling, a file of that name, a folder the deny list names and a
     * workspace that is itself a target folder get no exemption.
     */
    @Test
    void buildFoldersAreNeitherHiddenNorPinned() throws Exception {
        Path ws = this.ws.toRealPath();
        for (String f : List.of(
                "node_modules/pkg/test/server.key",
                "node_modules/pkg/node_modules/dep/.env",
                "web/node_modules/x/id_rsa",
                "target/classes/.env",
                "app/target/certs/out.pem",
                "lib/Target/up.key",
                "targets/plural.key",
                "conf/secrets/prod.key",
                "vault/target/in-vault.txt")) {
            Files.createDirectories(ws.resolve(f).getParent());
            Files.writeString(ws.resolve(f), "x");
        }
        Files.writeString(ws.resolve("lib.key"), "x");
        Files.createDirectories(ws.resolve("link-to"));
        Files.writeString(ws.resolve("link-to/linked.key"), "x");
        Files.createDirectories(ws.resolve("a"));
        Files.createSymbolicLink(ws.resolve("a/target"), ws.resolve("link-to"));
        Files.createDirectories(ws.resolve("b"));
        Files.writeString(ws.resolve("b/target"), "a file named target");
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home, List.of("vault"));
        ChildSandbox.Hidden h = ChildSandbox.hidden(p, ChildSandbox.Grants.NONE, false);
        List<Path> denied =
                h.paths().stream().filter(x -> x.startsWith(ws)).sorted().toList();
        assertEquals(
                List.of(
                        ws.resolve("conf/secrets/prod.key"),
                        ws.resolve("lib.key"),
                        ws.resolve("lib/Target/up.key"),
                        ws.resolve("link-to/linked.key"),
                        ws.resolve("targets/plural.key"),
                        ws.resolve("vault")),
                denied);
        assertEquals(
                List.of(
                        ws.resolve("conf"),
                        ws.resolve("conf/secrets"),
                        ws.resolve("lib"),
                        ws.resolve("lib/Target"),
                        ws.resolve("link-to"),
                        ws.resolve("targets")),
                h.pins());
        List<String> args = ChildSandbox.bubblewrapArgs(p, ws, ChildSandbox.Grants.NONE, null, List.of());
        String profile = ChildSandbox.seatbeltProfile(p);
        for (Path exempt : List.of(
                ws.resolve("node_modules"),
                ws.resolve("web/node_modules"),
                ws.resolve("target"),
                ws.resolve("app/target"))) {
            String e = exempt.toString();
            assertFalse(args.stream().anyMatch(a -> a.equals(e) || a.startsWith(e + "/")), e + ": " + args);
            assertFalse(profile.contains("\"" + e + "\"") || profile.contains("\"" + e + "/"), e + ": " + profile);
        }
        String b = String.join(" ", args);
        assertTrue(b.contains(ws.resolve("conf/secrets/prod.key").toString()), b);
        assertTrue(profile.contains("(literal \"" + ws.resolve("conf/secrets") + "\")"), profile);

        // A folder the deny list names stays hidden whole, build folder or not.
        ChildSandbox.Policy named = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home, List.of("target"));
        List<Path> n = ChildSandbox.deniedInWorkspace(named, List.of());
        assertTrue(n.contains(ws.resolve("target")) && n.contains(ws.resolve("app/target")), n.toString());
        ChildSandbox.Policy glob =
                ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home, List.of("node_modules/**"));
        assertTrue(ChildSandbox.deniedInWorkspace(glob, List.of()).contains(ws.resolve("node_modules")));
    }

    /** Spec 213 (D-249): only names inside the workspace count; a workspace that is itself a target folder isn't one. */
    @Test
    void aWorkspaceNamedTargetHidesItsFiles() throws Exception {
        Path w = Files.createDirectories(base.resolve("node_modules/target")).toRealPath();
        Files.writeString(w.resolve("x.key"), "x");
        Files.createDirectories(w.resolve("sub"));
        Files.writeString(w.resolve("sub/.env"), "x");
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(w, childTmp.toRealPath(), home);
        assertEquals(
                List.of(w.resolve("sub/.env"), w.resolve("x.key")),
                ChildSandbox.deniedInWorkspace(p, List.of()).stream().sorted().toList());
    }

    private static int indexOfBind(List<String> args, String kind, Path p) {
        for (int i = 0; i + 2 < args.size(); i++) {
            if (args.get(i).equals(kind)
                    && args.get(i + 1).equals(p.toString())
                    && args.get(i + 2).equals(p.toString())) {
                return i;
            }
        }
        return -1;
    }

    /** Spec 210 (D-247): the folders held count toward {@code MAX_HIDDEN_FILES} with the hidden paths. */
    @Test
    void tooManyPinsRefuseTheRun() throws Exception {
        Path ws = this.ws.toRealPath();
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home);
        for (int i = 0; i < ChildSandbox.MAX_HIDDEN_FILES / 2 + 1; i++) {
            Path d = Files.createDirectories(ws.resolve("d" + i));
            Files.writeString(d.resolve("a.key"), "k");
        }
        OperationException e =
                assertThrows(OperationException.class, () -> ChildSandbox.hidden(p, ChildSandbox.Grants.NONE, false));
        assertTrue(e.getMessage().contains("folders on the way"), e.getMessage());
    }

    /** Paths read back inside a hidden folder count toward the cap too. */
    @Test
    void readBacksCountTowardTheCap() throws Exception {
        Path ws = this.ws.toRealPath();
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home);
        int listed =
                ChildSandbox.hidden(p, ChildSandbox.Grants.NONE, false).paths().size();
        for (int i = 0; i < ChildSandbox.MAX_HIDDEN_FILES - listed - 5; i++) {
            Files.writeString(ws.resolve("k" + i + ".key"), "k");
        }
        Path gh = Files.createDirectories(home.resolve(".config/gh"));
        List<Path> reads = new java.util.ArrayList<>();
        for (int i = 0; i < 10; i++) {
            reads.add(Files.writeString(gh.resolve("f" + i + ".yml"), "x"));
        }
        assertEquals(
                ChildSandbox.MAX_HIDDEN_FILES - 5,
                ChildSandbox.hidden(p, ChildSandbox.Grants.NONE, false).paths().size());
        var g = new ChildSandbox.Grants(List.of(), false).withReads(new ChildSandbox.Reads(reads, List.of(), false));
        OperationException e = assertThrows(OperationException.class, () -> ChildSandbox.hidden(p, g, false));
        assertTrue(e.getMessage().contains("more than " + ChildSandbox.MAX_HIDDEN_FILES), e.getMessage());
    }

    /**
     * A run refused because a folder can't be read says a running process may be changing it and points at the
     * background processes; both the walk's refusal and the bind's.
     */
    @Test
    void refusalsForAnUnreadableFolderPointAtRunningProcesses() throws Exception {
        Path ws = this.ws.toRealPath();
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home);
        Path m2 = Files.createDirectories(home.resolve(".m2"));
        Files.writeString(m2.resolve("settings.xml"), "x");
        var perms = java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--");
        var back = java.nio.file.attribute.PosixFilePermissions.fromString("rwx------");
        Files.setPosixFilePermissions(m2, perms);
        try {
            OperationException bind = assertThrows(
                    OperationException.class,
                    () -> ChildSandbox.bubblewrapArgs(
                            p, ws, new ChildSandbox.Grants(List.of(m2), false), null, List.of()));
            assertTrue(bind.getMessage().contains("background processes"), bind.getMessage());
        } finally {
            Files.setPosixFilePermissions(m2, back);
        }
        Files.setPosixFilePermissions(ws, java.nio.file.attribute.PosixFilePermissions.fromString("---------"));
        try {
            OperationException walk =
                    assertThrows(OperationException.class, () -> ChildSandbox.deniedInWorkspace(p, List.of()));
            assertTrue(walk.getMessage().contains("background processes"), walk.getMessage());
        } finally {
            Files.setPosixFilePermissions(ws, back);
        }
    }

    /** Spec 210 (D-247, F-17): a folder the deny-list walk can't list is hidden whole. */
    @Test
    void anUnreadableFolderIsHiddenWhole() throws Exception {
        Path ws = this.ws.toRealPath();
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home);
        Path locked = Files.createDirectories(ws.resolve("data/locked"));
        Files.writeString(locked.resolve("prod.key"), "k");
        Files.setPosixFilePermissions(locked, java.nio.file.attribute.PosixFilePermissions.fromString("---------"));
        try {
            assertEquals(List.of(locked), ChildSandbox.deniedInWorkspace(p, List.of()));
            List<String> b = ChildSandbox.bubblewrapArgs(p, ws, ChildSandbox.Grants.NONE, null, List.of());
            int t = b.indexOf(locked.toString());
            assertEquals("--tmpfs", b.get(t - 1), b.toString());
            assertTrue(ChildSandbox.seatbeltProfile(p).contains("(subpath \"" + locked + "\")"));
        } finally {
            Files.setPosixFilePermissions(locked, java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"));
        }
    }

    private ProcessResult run(ChildSandbox s, String body, ChildSandbox.Grants g) throws Exception {
        return new ProcessRunner(new EventBus("s-sb"), () -> Origin.main(1), 30_000, s)
                .run(script(body), List.of(), ws, Duration.ofSeconds(20), Map.of(), g);
    }

    /** Spec 177 AC-02: the session's own deny globs count, folders become empty, and git alone still sees the files. */
    @Test
    void userDenyGlobsAndGitsException() throws Exception {
        Files.writeString(ws.resolve(".env"), "SECRET-ENV\n");
        Files.createDirectories(ws.resolve("vault/inner"));
        Files.writeString(ws.resolve("vault/inner/token.txt"), "SECRET-VAULT\n");
        Files.writeString(ws.resolve("notes.secret"), "SECRET-NOTES\n");
        ChildSandbox s = ChildSandbox.detect(
                ChildSandbox.Policy.forSession(ws, childTmp, home, List.of("vault/**", "*.secret")));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        String read = "cat .env vault/inner/token.txt notes.secret 2>/dev/null; ls vault";
        assertFalse(run(s, read).output().contains("SECRET"), "hidden from every other child");
        String git = run(s, read, GitOperations.LOCAL).output();
        assertTrue(
                git.contains("SECRET-ENV") && git.contains("SECRET-VAULT") && git.contains("SECRET-NOTES"),
                "git sees them: " + git);
        List<String> b = ChildSandbox.bubblewrapArgs(s.policy(), ws, ChildSandbox.Grants.NONE, null);
        String j = String.join(" ", b);
        assertTrue(
                j.contains("--ro-bind " + ChildSandbox.emptyFile(s.policy()) + " " + ws.resolve(".env"))
                        && j.contains("--tmpfs " + ws.resolve("vault")),
                j);
        assertFalse(j.contains("vault/inner"), "a hidden folder is one entry: " + j);
        assertFalse(String.join(" ", ChildSandbox.bubblewrapArgs(s.policy(), ws, GitOperations.LOCAL, null))
                .contains(ws.resolve(".env").toString()));
    }

    /** Spec 177 AC-02: .git is never hidden, and more deny-listed files than the sandbox can hide refuse the run. */
    @Test
    void gitFoldersStayAndTooManyFilesFailClosed() throws Exception {
        Files.createDirectories(ws.resolve(".git/objects"));
        Files.writeString(ws.resolve(".git/objects/x.key"), "PUBLIC\n");
        Files.createDirectories(ws.resolve("sub/.git"));
        assertEquals(
                List.of(),
                ChildSandbox.deniedInWorkspace(policy(), List.of()),
                "built-in .git/** and keys inside .git stay");
        Path certs = Files.createDirectories(ws.resolve("certs"));
        for (int i = 0; i <= ChildSandbox.MAX_HIDDEN_FILES; i++) {
            Files.writeString(certs.resolve("c" + i + ".pem"), "x");
        }
        var e = assertThrows(
                OperationException.class,
                () -> ChildSandbox.bubblewrapArgs(policy(), ws, ChildSandbox.Grants.NONE, null));
        assertTrue(
                e.getMessage().contains("more than " + ChildSandbox.MAX_HIDDEN_FILES + " files on the deny list")
                        && e.getMessage().contains("nothing runs"),
                e.getMessage());
        assertThrows(OperationException.class, () -> ChildSandbox.seatbeltProfile(policy()));
        assertDoesNotThrow(
                () -> ChildSandbox.bubblewrapArgs(policy(), ws, GitOperations.LOCAL, null), "git doesn't hide them");
        ChildSandbox s = ChildSandbox.detect(policy());
        assertTrue(
                s.available() || !s.reason().contains("deny list"), "the probe isn't refused for them: " + s.reason());
    }

    /** Spec 177 AC-03: a tool's reads give back a hidden home file, one inside a hidden folder and a workspace file, read-only. */
    @Test
    void readsGiveFilesBackReadOnly() throws Exception {
        plantCredentials();
        Files.writeString(ws.resolve(".env"), "SECRET-ENV\n");
        Files.writeString(ws.resolve("other.key"), "SECRET-KEY\n");
        var reads = new ChildSandbox.Reads(
                List.of(home.resolve(".m2/settings.xml"), home.resolve(".config/gh/hosts.yml")),
                List.of(".env"),
                false);
        var g = ChildSandbox.Grants.NONE.withReads(reads);
        ChildSandbox s = sandbox();
        String o = run(
                        s,
                        String.join(
                                "\n",
                                "cat " + home.resolve(".m2/settings.xml") + " " + home.resolve(".config/gh/hosts.yml")
                                        + " .env",
                                "cat " + home.resolve(".npmrc") + " other.key 2>/dev/null",
                                "echo x > " + home.resolve(".m2/settings.xml") + " 2>/dev/null && echo wrote-m2",
                                "echo x > .env 2>/dev/null && echo wrote-env"),
                        g)
                .output();
        assertTrue(
                o.contains("SECRET-.m2/settings.xml")
                        && o.contains("SECRET-.config/gh/hosts.yml")
                        && o.contains("SECRET-ENV"),
                o);
        assertFalse(o.contains("SECRET-.npmrc") || o.contains("SECRET-KEY"), "the rest stays hidden: " + o);
        assertFalse(o.contains("wrote-"), "read-only: " + o);
        assertEquals("SECRET-ENV\n", Files.readString(ws.resolve(".env")));
        String j = String.join(" ", ChildSandbox.bubblewrapArgs(s.policy(), ws, g, null));
        assertTrue(
                j.contains("--tmpfs " + home.resolve(".config/gh"))
                        && j.contains("--ro-bind " + home.resolve(".config/gh/hosts.yml") + " "
                                + home.resolve(".config/gh/hosts.yml")),
                j);
        assertFalse(
                j.contains(ChildSandbox.emptyFile(s.policy()) + " " + home.resolve(".m2/settings.xml"))
                        || j.contains(ChildSandbox.emptyFile(s.policy()) + " " + ws.resolve(".env")),
                j);
        assertTrue(
                j.contains("--ro-bind " + ws.resolve(".env") + " " + ws.resolve(".env")),
                "read-only over the writable workspace: " + j);
        assertFalse(o.contains("SECRET-.config/gh/other"));
    }

    /**
     * A tool's {@code reads} glob is a list of what it may read back, so it is matched as written: naming a folder gives
     * back no secret in it, whatever the spelling, also when {@code files.deny} names that folder in one that used to deny
     * nothing (D-255).
     */
    @Test
    void readsOfAFolderGiveBackNoSecretInIt() throws Exception {
        Files.createDirectories(ws.resolve("a/vault"));
        Files.writeString(ws.resolve("a/vault/.env"), "SECRET-ENV\n");
        Files.writeString(ws.resolve("a/vault/plain.txt"), "PLAIN\n");
        for (String glob : List.of("a/vault", "a/vault/", "/a/vault", "./a/vault", "vault/", "/a/*", "a/*")) {
            for (List<String> deny : List.of(
                    List.<String>of(), List.of("a/vault/"), List.of("/a/vault"), List.of("vault/"), List.of("./a/*"))) {
                ChildSandbox s =
                        ChildSandbox.detect(ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home, deny));
                assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
                var g = ChildSandbox.Grants.NONE.withReads(new ChildSandbox.Reads(List.of(), List.of(glob), false));
                String o = run(s, "cat a/vault/.env a/vault/plain.txt 2>/dev/null", g)
                        .output();
                String what = "reads " + glob + ", files.deny " + deny + ": " + o;
                assertFalse(o.contains("SECRET-ENV"), what);
                boolean namesIt = glob.equals("a/vault") || glob.equals("a/*");
                assertEquals(deny.isEmpty() || namesIt, o.contains("PLAIN"), what);
            }
        }
    }

    /**
     * What a tool's {@code reads} names in a denied folder is read-only for it, however {@code files.deny} spells the
     * folder, a build folder included; the files in it that are deny-listed themselves stay hidden.
     */
    @Test
    void aFolderReadBackIsReadOnlyInEverySpelling() throws Exception {
        Files.createDirectories(ws.resolve("a/vault"));
        Files.createDirectories(ws.resolve("target"));
        for (String deny : List.of("a/vault", "a/vault/", "/a/vault", "vault/", "**/a/vault/")) {
            Files.writeString(ws.resolve("a/vault/plain.txt"), "PLAIN\n");
            ChildSandbox s = sandboxDenying(List.of(deny));
            var g = ChildSandbox.Grants.NONE.withReads(new ChildSandbox.Reads(List.of(), List.of("a/vault"), false));
            String o = run(s, "cat a/vault/plain.txt; echo NEW > a/vault/plain.txt; echo NEW > a/vault/new.txt", g)
                    .output();
            assertTrue(o.contains("PLAIN"), deny + ": " + o);
            assertEquals("PLAIN\n", Files.readString(ws.resolve("a/vault/plain.txt")), deny + ": " + o);
            assertFalse(Files.exists(ws.resolve("a/vault/new.txt")), deny + ": " + o);
        }
        Files.writeString(ws.resolve("target/x.key"), "BUILT\n");
        for (String deny : List.of("target", "target/")) {
            ChildSandbox s = sandboxDenying(List.of(deny));
            var g = ChildSandbox.Grants.NONE.withReads(new ChildSandbox.Reads(List.of(), List.of("target"), false));
            String o = run(s, "cat target/x.key; echo NEW > target/x.key", g).output();
            assertTrue(o.contains("BUILT"), deny + ": " + o);
            assertEquals("BUILT\n", Files.readString(ws.resolve("target/x.key")), deny + ": " + o);
        }
    }

    private ChildSandbox sandboxDenying(List<String> deny) throws Exception {
        ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home, deny));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        return s;
    }

    /**
     * A file a tool reads back comes back although a deny-listed link leads to it or to the folder it is in. A link shows
     * nothing the globs don't give back: not another target, a home credential, a deny-listed file in the folder read back,
     * or a file only the wider reading of a glob names.
     */
    @Test
    void aFileReadBackWinsOverADenyListedLinkToIt() throws Exception {
        plantCredentials();
        for (String d : List.of("apps/web", "conf", "a/vault", "w")) {
            Files.createDirectories(home.resolve(d));
        }
        for (String f : List.of(
                "conf/.env", "conf/other.txt", "a/vault/.env", "a/vault/plain.txt", "b.dat", ".env", "w/plain.txt")) {
            Files.writeString(home.resolve(f), "IN-" + f + "\n");
        }
        Files.writeString(home.resolve(".env.local"), "IN-local\n");
        record Case(String link, String target, List<String> deny, List<String> reads, String read, boolean seen) {}
        for (Case c : List.of(
                new Case("apps/web/.env", "../../.env", List.of(), List.of(".env"), ".env", true),
                new Case("x.key", ".env.local", List.of(".env*"), List.of(".env*"), ".env.local", true),
                new Case("x.key", "conf", List.of(), List.of("conf/.env"), "conf/.env", true),
                new Case("x.key", "conf", List.of(), List.of("conf/.env"), "conf/other.txt", false),
                new Case("x.key", "b.dat", List.of(), List.of(".env"), "b.dat", false),
                new Case("x.key", ".npmrc", List.of(".npmrc"), List.of(".npmrc"), ".npmrc", false),
                new Case(
                        "x.key",
                        "a/vault/plain.txt",
                        List.of("a/vault"),
                        List.of("a/vault"),
                        "a/vault/plain.txt",
                        true),
                new Case("x.key", "a/vault/.env", List.of("a/vault/"), List.of("a/vault"), "a/vault/.env", false),
                new Case("x.key", "w", List.of("w/"), List.of("w"), "w/plain.txt", false),
                new Case("x.key", "a/vault", List.of("a/vault/"), List.of("a/vault"), "a/vault/plain.txt", false),
                new Case(
                        "x.key",
                        "a/vault/plain.txt",
                        List.of("a/vault/"),
                        List.of("a/vault"),
                        "a/vault/plain.txt",
                        false))) {
            Path link = Files.createSymbolicLink(home.resolve(c.link()), Path.of(c.target()));
            ChildSandbox s =
                    ChildSandbox.detect(ChildSandbox.Policy.forSession(home, childTmp.toRealPath(), home, c.deny()));
            assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
            String before = Files.readString(home.resolve(c.read()));
            String o = new ProcessRunner(new EventBus("s-222"), () -> Origin.main(1), 30_000, s)
                    .run(
                            script("cat " + c.read() + " 2>/dev/null; (echo NEW > " + c.read() + ") 2>/dev/null"),
                            List.of(),
                            home,
                            Duration.ofSeconds(20),
                            Map.of(),
                            ChildSandbox.Grants.NONE.withReads(new ChildSandbox.Reads(List.of(), c.reads(), false)))
                    .output();
            assertEquals(c.seen(), o.contains(before.strip()), c + ": " + o);
            if (c.target().equals("conf")) {
                // Inside a hidden folder, so macOS needs a rule of its own to show it.
                var h = ChildSandbox.hidden(
                        s.policy(),
                        ChildSandbox.Grants.NONE.withReads(new ChildSandbox.Reads(List.of(), c.reads(), false)),
                        false);
                assertEquals(List.of(home.resolve("conf/.env")), h.back());
            }
            assertEquals(before, Files.readString(home.resolve(c.read())), c.toString());
            Files.delete(link);
        }
    }

    /**
     * A folder read back that holds a home credential, in a folder a denied link hides: showing it again would show the
     * credential too, so it stays hidden.
     */
    @Test
    void aFolderHoldingACredentialIsNotReadBackInsideAHiddenOne() throws Exception {
        plantCredentials();
        Path parent = home.getParent();
        Files.createSymbolicLink(parent.resolve("x.key"), Path.of("home"));
        var p = ChildSandbox.Policy.forSession(parent, childTmp.toRealPath(), home, List.of("home/.config"));
        var h = ChildSandbox.hidden(
                p,
                ChildSandbox.Grants.NONE.withReads(new ChildSandbox.Reads(List.of(), List.of("home/.config"), false)),
                false);
        assertTrue(h.paths().containsAll(List.of(home, home.resolve(".config/gh"))), h.toString());
        assertEquals(List.of(), h.back());
    }

    /** A link in a denied folder to that folder, or to one above it, hides nothing more: the workspace stays usable. */
    @Test
    void aLinkInADeniedFolderNeverHidesTheFoldersAboveIt() throws Exception {
        Path ws = this.ws.toRealPath();
        Path v = Files.createDirectories(ws.resolve("d/v"));
        Files.createSymbolicLink(v.resolve("up.key"), Path.of(".."));
        Files.createSymbolicLink(v.resolve("top.key"), Path.of("../.."));
        Files.createSymbolicLink(v.resolve("self.key"), Path.of("."));
        for (String glob : List.of("v", "d/v/")) {
            var p = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home, List.of(glob));
            assertEquals(List.of(v), ChildSandbox.deniedInWorkspace(p, List.of()), glob);
        }
    }

    /**
     * A folder read back is bound before the secret hidden in it, any other path read back after every hidden one: a file
     * swapped for a link to a hidden file while the run starts then shows the child the file that was checked.
     */
    @Test
    void onlyAFolderHoldingAHiddenPathIsReadBackBeforeTheHiddenOnes() throws Exception {
        Files.createDirectories(ws.resolve("a/vault"));
        Files.writeString(ws.resolve("a/vault/x.pem"), "SECRET\n");
        Files.writeString(ws.resolve(".env"), "PUBLIC-ENV\n");
        Files.writeString(ws.resolve("server.pem"), "SECRET-PEM\n");
        ChildSandbox s = sandboxDenying(List.of("a/vault/"));
        var g = ChildSandbox.Grants.NONE.withReads(
                new ChildSandbox.Reads(List.of(), List.of("a/vault", ".env"), false));
        String args = String.join(" ", ChildSandbox.bubblewrapArgs(s.policy(), ws, g, null));
        String empty = "--ro-bind " + ChildSandbox.emptyFile(s.policy()) + " ";
        int folder = args.indexOf("--ro-bind " + ws.resolve("a/vault") + " ");
        int inFolder = args.indexOf(empty + ws.resolve("a/vault/x.pem"));
        int elsewhere = args.indexOf(empty + ws.resolve("server.pem"));
        int file = args.indexOf("--ro-bind " + ws.resolve(".env") + " ");
        assertTrue(0 < folder && folder < inFolder, args);
        assertTrue(0 < elsewhere && elsewhere < file && inFolder < file, args);
    }

    /**
     * Hidden and read-back paths inside each other, with a real child: a secret in a folder read back and a file read back
     * in a hidden folder, a link in a denied folder, {@code ~/PATH}, and a denied build folder. The workspace is the home,
     * so both lists meet.
     */
    @Test
    void hiddenAndReadBackPathsInsideEachOther() throws Exception {
        plantCredentials();
        java.util.Map<String, String> files = new java.util.TreeMap<>(Map.of(
                "a/vault/plain.txt", "SHOWN-VAULT",
                "a/vault/.env", "SECRET-IN-READ-BACK",
                "certs/other.txt", "SECRET-IN-DENIED",
                "shared/real.dat", "SECRET-LINKED",
                "README.md", "SHOWN-README",
                "target/x.key", "SHOWN-BUILT",
                "conf/keep.txt", "SHOWN-CONF",
                ".config/other.txt", "SHOWN-CONFIG"));
        for (var f : files.entrySet()) {
            Files.createDirectories(home.resolve(f.getKey()).getParent());
            Files.writeString(home.resolve(f.getKey()), f.getValue() + "\n");
        }
        Files.createSymbolicLink(home.resolve("certs/prod.key"), Path.of("../shared/real.dat"));
        Files.createSymbolicLink(home.resolve("certs/readme"), Path.of("../README.md"));
        ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(
                home, childTmp.toRealPath(), home, List.of("a/vault/", "certs", "target/", "/.config/", "conf")));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        var g = ChildSandbox.Grants.NONE.withReads(new ChildSandbox.Reads(
                List.of(home.resolve(".npmrc"), home.resolve(".config/gh/hosts.yml")),
                List.of("a/vault", "target", ".config", "conf"),
                false));
        // Each file is read by its name, and each write is tried after all the reads.
        List<String> all = new java.util.ArrayList<>(files.keySet());
        all.addAll(
                List.of(".npmrc", ".config/gh/hosts.yml", ".pypirc", ".kube/config", "certs/prod.key", "certs/readme"));
        String names = String.join(" ", all);
        String o = new ProcessRunner(new EventBus("s-222"), () -> Origin.main(1), 30_000, s)
                .run(
                        script("for f in " + names + "; do cat $f 2>/dev/null; done\n"
                                + "for f in a/vault/plain.txt a/vault/.env target/x.key conf/keep.txt .config/other.txt"
                                + " .config/gh/hosts.yml .npmrc shared/real.dat; do"
                                + " (echo CHANGED > $f) 2>/dev/null && echo wrote $f; done\n"
                                + "mv a/vault a/moved 2>/dev/null && echo moved\n"
                                + "(echo CHANGED > README.md) && echo wrote README.md"),
                        List.of(),
                        home,
                        Duration.ofSeconds(20),
                        Map.of(),
                        g)
                .output();
        for (String shown : List.of(
                "SHOWN-VAULT",
                "SHOWN-README",
                "SHOWN-BUILT",
                "SHOWN-CONF",
                "SHOWN-CONFIG",
                "SECRET-.npmrc",
                "SECRET-.config/gh/hosts.yml")) {
            assertTrue(o.contains(shown), shown + " in " + o);
        }
        for (String hidden : List.of(
                "SECRET-IN-READ-BACK", "SECRET-IN-DENIED", "SECRET-LINKED", "SECRET-.pypirc", "SECRET-.kube/config")) {
            assertFalse(o.contains(hidden), hidden + " in " + o);
        }
        assertFalse(o.contains("moved"), o);
        assertEquals(
                List.of("wrote README.md"),
                o.lines().filter(l -> l.startsWith("wrote")).toList(),
                o);
        for (var f : files.entrySet()) {
            String now = f.getKey().equals("README.md") ? "CHANGED" : f.getValue();
            assertEquals(now + "\n", Files.readString(home.resolve(f.getKey())), f.getKey());
        }
    }

    /**
     * With the home as the workspace, a tool's workspace glob gives back nothing the home's hidden list or JHarness's own
     * folder holds, whatever {@code files.deny} says; only {@code ~/PATH} names such a file.
     */
    @Test
    void aWorkspaceGlobGivesBackNoHomeCredential() throws Exception {
        plantCredentials();
        Files.createDirectories(home.resolve(".jharness"));
        Files.writeString(home.resolve(".jharness/keys"), "SECRET-JHARNESS\n");
        Files.createDirectories(home.resolve(".ssh"));
        Files.writeString(home.resolve(".ssh/config"), "SECRET-SSH\n");
        record Case(List<String> deny, List<String> reads) {}
        for (Case c : List.of(
                new Case(List.of("**/.npmrc"), List.of(".npmrc")),
                new Case(List.of("/.npmrc"), List.of(".npmrc")),
                new Case(List.of(".npmrc"), List.of(".npmrc")),
                new Case(List.of("**/.ssh/config"), List.of("**/config", ".ssh/config")),
                new Case(List.of(".config"), List.of(".config")),
                new Case(List.of(".config/"), List.of(".config")),
                new Case(List.of("*/"), List.of("*")),
                new Case(List.of("*"), List.of("*")))) {
            ChildSandbox s =
                    ChildSandbox.detect(ChildSandbox.Policy.forSession(home, childTmp.toRealPath(), home, c.deny()));
            assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
            var g = ChildSandbox.Grants.NONE.withReads(new ChildSandbox.Reads(List.of(), c.reads(), false));
            String o = new ProcessRunner(new EventBus("s-222"), () -> Origin.main(1), 30_000, s)
                    .run(
                            script("cat .npmrc .ssh/config .jharness/keys .config/gh/hosts.yml 2>/dev/null"),
                            List.of(),
                            home,
                            Duration.ofSeconds(20),
                            Map.of(),
                            g)
                    .output();
            assertFalse(o.contains("SECRET-"), c + ": " + o);
        }
        // The globs give nothing of it back in the first place, whatever order the sandbox puts its rules in.
        for (List<String> reads : List.of(List.of(".npmrc", ".ssh", ".config/gh", ".jharness"), List.of("*"))) {
            var p = ChildSandbox.Policy.forSession(home, childTmp.toRealPath(), home, reads);
            var given = ChildSandbox.hidden(
                    p, ChildSandbox.Grants.NONE.withReads(new ChildSandbox.Reads(List.of(), reads, false)), false);
            for (Path back : java.util.stream.Stream.concat(given.readOnly().stream(), given.back().stream())
                    .toList()) {
                assertTrue(p.hidden().stream().noneMatch(back::startsWith), reads + " gives back " + back);
            }
        }
        // Named as a home file it comes back, also when the deny list matches it and the glob names it too.
        ChildSandbox s = ChildSandbox.detect(
                ChildSandbox.Policy.forSession(home, childTmp.toRealPath(), home, List.of(".npmrc")));
        var g = ChildSandbox.Grants.NONE.withReads(
                new ChildSandbox.Reads(List.of(home.resolve(".npmrc")), List.of(".npmrc"), false));
        ChildSandbox.Hidden h = ChildSandbox.hidden(s.policy(), g, false);
        assertTrue(h.readOnly().contains(home.resolve(".npmrc")) && !h.paths().contains(home.resolve(".npmrc")));
    }

    /**
     * A deny-listed link hides the file it leads to; denying the folder the link is in, in any spelling, doesn't show that
     * file. A link only the folder's own glob matches hides nothing, so {@code vault/readme} doesn't hide the README.
     */
    @Test
    void aDenyListedLinkInADeniedFolderStillHidesItsTarget() throws Exception {
        for (String d : List.of("shared", "certs/sub", "certs/target")) {
            Files.createDirectories(ws.resolve(d));
        }
        Path ws = this.ws.toRealPath();
        Path real = Files.writeString(ws.resolve("shared/real.dat"), "SECRET-LINKED");
        Path deep = Files.writeString(ws.resolve("shared/deep.dat"), "SECRET-DEEP");
        Path readme = Files.writeString(ws.resolve("README.md"), "OPEN");
        Path built = Files.writeString(ws.resolve("shared/built.dat"), "OPEN");
        Files.createSymbolicLink(ws.resolve("certs/prod.key"), Path.of("../shared/real.dat"));
        Files.createSymbolicLink(ws.resolve("certs/sub/deep.key"), Path.of("../../shared/deep.dat"));
        Files.createSymbolicLink(ws.resolve("certs/readme"), Path.of("../README.md"));
        Files.createSymbolicLink(ws.resolve("certs/own.key"), Path.of("sub/own.dat"));
        Files.writeString(ws.resolve("certs/sub/own.dat"), "x");
        // In a build folder a link was never looked at.
        Files.createSymbolicLink(ws.resolve("certs/target/b.key"), Path.of("../../shared/built.dat"));
        Path certs = ws.resolve("certs");
        assertEquals(
                java.util.Set.of(real, deep, ws.resolve("certs/sub/own.dat")),
                java.util.Set.copyOf(ChildSandbox.deniedInWorkspace(
                        ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home, List.of()), List.of())));
        for (String glob : List.of("certs", "certs/", "/certs", "certs/**", "./certs/", "**/certs/")) {
            var p = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home, List.of(glob));
            List<Path> hidden = ChildSandbox.deniedInWorkspace(p, List.of());
            assertEquals(List.of(certs, deep, real), hidden.stream().sorted().toList(), glob);
            // The same when a tool reads the folder back.
            List<Path> back = new java.util.ArrayList<>();
            hidden = ChildSandbox.deniedInWorkspace(p, List.of("certs"), back);
            assertTrue(back.contains(certs), glob + back);
            assertTrue(hidden.containsAll(List.of(real, deep)), glob + hidden);
            assertFalse(hidden.contains(readme) || hidden.contains(built), glob + hidden);
        }
        // A second glob that names the link itself counts on its own.
        var both = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home, List.of("certs/", "certs/re*"));
        assertTrue(ChildSandbox.deniedInWorkspace(both, List.of()).contains(readme));
    }

    /** Links in a denied folder that lead nowhere new don't count toward the limit. */
    @Test
    void manyLinksInADeniedFolderDontRefuseTheRun() throws Exception {
        Path ws = this.ws.toRealPath();
        Path certs = Files.createDirectories(ws.resolve("certs"));
        Files.writeString(ws.resolve("shared.dat"), "x");
        Files.writeString(certs.resolve("own.dat"), "x");
        for (int i = 0; i <= ChildSandbox.MAX_HIDDEN_FILES; i++) {
            Files.createSymbolicLink(certs.resolve(i + ".key"), Path.of(i % 2 == 0 ? "own.dat" : "../shared.dat"));
        }
        var p = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home, List.of("certs"));
        assertEquals(
                List.of(certs, ws.resolve("shared.dat")),
                ChildSandbox.deniedInWorkspace(p, List.of()).stream().sorted().toList());
    }

    /** A folder denied before and read back is given back whole, as before. */
    @Test
    void aDeniedFolderReadBackIsWhole() throws Exception {
        Files.createDirectories(ws.resolve("a/vault/d"));
        Files.writeString(ws.resolve("a/vault/d/x"), "x");
        for (String deny : List.of("a/vault", "a/vault/**", "**/vault")) {
            List<Path> back = new java.util.ArrayList<>();
            var p = ChildSandbox.Policy.forSession(ws, childTmp.toRealPath(), home, List.of(deny));
            List<Path> hidden = ChildSandbox.deniedInWorkspace(p, List.of("a/vault"), back);
            assertEquals(List.of(ws.resolve("a/vault")), back, deny);
            assertTrue(hidden.stream().noneMatch(h -> h.startsWith(ws.resolve("a"))), deny + hidden);
        }
    }

    /** Spec 177 AC-01, AC-02, AC-03 on macOS: the profile denies reads and writes of every hidden path and allows reads back. */
    @Test
    void theSeatbeltProfileHidesTheListAndDeniedFiles() throws Exception {
        Files.writeString(ws.resolve(".env"), "SECRET-ENV\n");
        Files.createDirectories(ws.resolve("vault"));
        Path link = Files.createSymbolicLink(ws.resolve("prod.key"), outside.resolve("real.key"));
        Files.writeString(outside.resolve("real.key"), "SECRET\n");
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(ws, childTmp, home, List.of("vault/**"));
        String prof = ChildSandbox.seatbeltProfile(p);
        int deny = prof.indexOf("(deny file-read*");
        int write = prof.indexOf("(allow file-write*");
        int denyWrite = prof.indexOf(
                "(deny file-write*", prof.indexOf("(deny file-write* (subpath \"" + ws.resolve(".jharness")) + 1);
        assertTrue(deny > 0 && deny < write && write < denyWrite, prof);
        for (String h : ChildSandbox.HOME_HIDDEN) {
            assertTrue(prof.substring(deny, write).contains("(subpath \"" + home.resolve(h) + "\")"), h + ": " + prof);
            assertTrue(
                    prof.substring(denyWrite).contains("(subpath \"" + home.resolve(h) + "\")"),
                    "no writes either: " + h);
        }
        for (Path x : List.of(ws.resolve(".env"), ws.resolve("vault"), outside.resolve("real.key"))) {
            assertTrue(prof.substring(deny, write).contains("(subpath \"" + x + "\")"), x + ": " + prof);
        }
        assertFalse(prof.contains(link.toString()), "a link is hidden where it leads, which Seatbelt matches: " + prof);
        var g = ChildSandbox.Grants.NONE.withReads(
                new ChildSandbox.Reads(List.of(home.resolve(".npmrc")), List.of(".env"), false));
        String back = ChildSandbox.seatbeltProfile(p, g, null);
        int backRead = back.indexOf("(deny file-read*");
        assertFalse(
                back.substring(backRead, back.indexOf("(allow file-write*"))
                        .contains(ws.resolve(".env").toString()),
                back);
        assertTrue(
                back.substring(back.lastIndexOf("(deny file-write*"))
                        .contains("(subpath \"" + ws.resolve(".env") + "\")"),
                "read-only: " + back);
        assertFalse(
                back.substring(back.indexOf("(deny file-read*"), back.indexOf("(allow file-write*"))
                        .contains(home.resolve(".npmrc").toString()),
                back);
        var inside = ChildSandbox.Grants.NONE.withReads(
                new ChildSandbox.Reads(List.of(home.resolve(".config/gh/hosts.yml")), List.of(), false));
        String in = ChildSandbox.seatbeltProfile(p, inside, null);
        int allow = in.indexOf("(allow file-read* (subpath \"" + home.resolve(".config/gh/hosts.yml") + "\"))");
        assertTrue(
                allow > in.indexOf("(deny file-read*") && allow < in.indexOf("(allow file-write*"),
                "read back after the deny: " + in);
        assertTrue(
                in.substring(in.lastIndexOf("(deny file-write*"))
                        .contains(home.resolve(".config/gh").toString()),
                "still not written: " + in);
        String git = ChildSandbox.seatbeltProfile(p, GitOperations.LOCAL, null);
        assertFalse(git.contains(ws.resolve(".env").toString()), git);
        assertTrue(
                git.contains(home.resolve(".git-credentials").toString()),
                "git doesn't read the home's credential files either: " + git);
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
            ProcessResult r = run(
                    s,
                    String.join(
                            "\n",
                            "(exec 3<>/dev/tcp/127.0.0.1/" + server.getLocalPort()
                                    + ") 2>/dev/null && echo tcp-open || echo tcp-denied",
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
    void processStartedNamesTheMechanism() throws Exception {
        ChildSandbox s = sandbox();
        EventBus bus = new EventBus("s-ev");
        List<dev.jharness.events.Event> events = new java.util.ArrayList<>();
        bus.subscribe(events::add);
        new ProcessRunner(bus, () -> Origin.main(1), 30_000, s)
                .run(script("true"), List.of(), ws, Duration.ofSeconds(10), Map.of());
        assertEquals(
                s.mechanism().wire(), events.getFirst().body().get("sandbox").asText());
        assertFalse(events.getFirst().body().has("userTemp"), "named only when granted");
    }

    /**
     * A failed run's output chooses which strings the host tests for existence, so the model's hint names no path (it
     * would learn which exist outside the root), and the user's event never names the home, a folder above it, a hidden
     * path or anything in ~/.jharness, which the setting refuses anyway.
     */
    @Test
    void aFailedRunsHintNamesNoPathAndItsEventNoPrivateOne() throws Exception {
        ChildSandbox s = sandbox();
        assumeTrue(s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP, "Linux only");
        Path sdk = Files.createDirectories(outside.resolve("sdk"));
        Files.createDirectories(home.resolve(".jharness"));
        Files.writeString(home.resolve(".jharness/x"), "x");
        String realHome = System.getProperty("user.home");
        ProcessResult r = new ProcessRunner(new EventBus("s-oracle"), () -> Origin.main(1), 30_000, s)
                .run(
                        script(String.join(
                                "\n",
                                "echo " + home + " " + home.getParent() + " " + base + " " + home.resolve(".jharness/x")
                                        + " " + home.resolve(".ssh/id_ed25519") + " " + realHome + " "
                                        + Path.of(realHome).getParent() + " " + sdk,
                                "exit 2")),
                        List.of(),
                        ws,
                        Duration.ofSeconds(20),
                        Map.of());
        assertEquals(2, r.exitCode(), r.output());
        assertEquals(List.of(sdk.toString()), r.unlisted(), r.output());
        String hint = BuildOperations.unlistedHint("maven", r);
        assertNotNull(hint);
        assertFalse(hint.contains("/"), "no path in the model's hint: " + hint);
        assertTrue(hint.contains("processes.readable"), hint);
    }

    /**
     * A user tool's {@code reads} entry un-hides a hidden path only as written, inside it, through no link. A link a
     * build plants in a writable cache ({@code ~/.npm/extra -> ~/.ssh}) un-hides nothing, on Linux and macOS.
     */
    @Test
    void aLinkInAReadsEntryUnhidesNothing() throws Exception {
        Files.createDirectories(home.resolve(".npm"));
        Files.createSymbolicLink(home.resolve(".npm/extra"), home.resolve(".ssh"));
        Files.createDirectories(home.resolve(".config/gh"));
        Files.writeString(home.resolve(".config/gh/hosts.yml"), "SECRET-GH\n");
        Files.createSymbolicLink(home.resolve(".npm/gh"), home.resolve(".config/gh/hosts.yml"));
        Files.writeString(home.resolve(".config/gh/config.yml"), "PUBLIC-GH\n");
        ChildSandbox s = sandbox();
        var g = new ChildSandbox.Grants(List.of(), false)
                .withReads(new ChildSandbox.Reads(
                        List.of(
                                home.resolve(".npm/extra"),
                                home.resolve(".npm/gh"),
                                home.resolve(".config/gh/config.yml")),
                        List.of(),
                        false));
        String o = new ProcessRunner(new EventBus("s-reads"), () -> Origin.main(1), 30_000, s)
                .run(
                        script(String.join(
                                "\n",
                                "cat " + home.resolve(".ssh/id_ed25519") + " " + home.resolve(".npm/extra/id_ed25519")
                                        + " 2>/dev/null",
                                "cat " + home.resolve(".config/gh/hosts.yml") + " " + home.resolve(".npm/gh")
                                        + " 2>/dev/null",
                                "cat " + home.resolve(".config/gh/config.yml"))),
                        List.of(),
                        ws,
                        Duration.ofSeconds(20),
                        Map.of(),
                        g)
                .output();
        assertFalse(o.contains("SECRET"), o);
        assertTrue(o.contains("PUBLIC-GH"), "an entry as written inside a hidden folder is still read back: " + o);
    }

    /**
     * A deny-listed workspace file a user tool reads back ({@code reads: [".env"]}) that is a link, committed or made
     * by a build, gives back nothing: its target (a key in the home, a file outside the root) stays hidden, on Linux
     * and macOS. A real file is still read back.
     */
    @Test
    void aReadBackWorkspaceFileThatIsALinkGivesNothingBack() throws Exception {
        Files.createSymbolicLink(ws.resolve(".env"), home.resolve(".ssh/id_ed25519"));
        Path priv = Files.writeString(outside.resolve("private.txt"), "PRIVATE-OUTSIDE\n");
        Files.createDirectories(ws.resolve("conf"));
        Files.createSymbolicLink(ws.resolve("conf/.env"), priv);
        Path sub = Files.createDirectories(outside.resolve("sub"));
        Files.writeString(sub.resolve(".env"), "SUB-SECRET\n");
        Files.createSymbolicLink(ws.resolve("linked"), sub);
        Files.createDirectories(ws.resolve("app"));
        Files.writeString(ws.resolve("app/.env"), "PUBLIC-ENV\n");
        ChildSandbox s = sandbox();
        var g = new ChildSandbox.Grants(List.of(), false)
                .withReads(new ChildSandbox.Reads(List.of(), List.of(".env", "**/.env"), false));
        String o = new ProcessRunner(new EventBus("s-s1"), () -> Origin.main(1), 30_000, s)
                .run(
                        script(String.join("\n", "cat .env conf/.env linked/.env 2>/dev/null", "cat app/.env")),
                        List.of(),
                        ws,
                        Duration.ofSeconds(20),
                        Map.of(),
                        g)
                .output();
        assertFalse(o.contains("SECRET-KEY"), o);
        if (s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP) {
            assertFalse(
                    o.contains("PRIVATE-OUTSIDE") || o.contains("SUB-SECRET"),
                    "nothing outside the root comes in: " + o);
        }
        assertTrue(o.contains("PUBLIC-ENV"), "a real file is read back: " + o);
        List<Path> back = new java.util.ArrayList<>();
        List<Path> hidden = ChildSandbox.deniedInWorkspace(s.policy(), List.of(".env", "**/.env"), back);
        assertEquals(List.of(ws.resolve("app/.env")), back, "only the real file is kept: " + back);
        assertTrue(
                hidden.contains(home.resolve(".ssh/id_ed25519")) && hidden.contains(priv),
                "the links' targets stay hidden: " + hidden);
    }

    /**
     * A path under /tmp or a runtime folder that a project's tool file or the model names gets no bind back into the
     * run (a Kerberos ticket in /tmp, a registry login in /run/user/UID); one the user's own tool file names still
     * does, as spec 101 binds what the host names there.
     */
    @Test
    void aProjectsValuesGetNoBindBackUnderTmpOrARuntimeFolder() throws Exception {
        ChildSandbox plain = sandbox();
        assumeTrue(plain.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP, "Linux only");
        int uid = (Integer) Files.getAttribute(Path.of("/proc/self"), "unix:uid");
        Path runDir = Path.of(System.getenv().getOrDefault("XDG_RUNTIME_DIR", "/run/user/" + uid));
        assumeTrue(Files.isDirectory(runDir) && Files.isWritable(runDir), "no runtime folder of this user");
        Path inTmp = Files.writeString(Files.createTempFile(Path.of("/tmp"), "krb5cc_jh_test", ""), "SECRET-TMP\n");
        Path inRun = Files.writeString(runDir.resolve("jh-test-" + System.nanoTime() + ".json"), "SECRET-RUN\n");
        Path pub = Files.writeString(Files.createTempFile(Path.of("/tmp"), "jh-public", ""), "PUBLIC-TMP\n");
        String field =
                "\"fields\": {\"at\": {\"type\": \"string\", \"pattern\": \"/.{1,200}\", \"args\": [\"{}\"], \"description\": \"x\"}}";
        String def =
                "{\"description\": \"t\", \"executable\": \"cat\", \"proxy\": \"none\", \"operations\": {\"x\": {\"args\": [ARGS \"{at}\"]}}, "
                        + field + "}";
        record Case(String name, ToolDefinition.Source source, String args, String at, String seen) {}
        List<Case> cases = List.of(
                new Case("project /tmp", ToolDefinition.Source.PROJECT, "\"" + inTmp + "\",", null, null),
                new Case("project runtime", ToolDefinition.Source.PROJECT, "\"" + inRun + "\",", null, null),
                new Case("model /tmp", ToolDefinition.Source.USER, "", inTmp.toString(), null),
                new Case("model runtime", ToolDefinition.Source.USER, "", inRun.toString(), null),
                new Case(
                        "the user's own /tmp path",
                        ToolDefinition.Source.USER,
                        "\"" + pub + "\",",
                        null,
                        "PUBLIC-TMP"));
        EventBus bus = new EventBus("s-r1");
        try (TestProxy net = new TestProxy(ws, bus, tmp, home)) {
            ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, net.sandbox);
            for (Case c : cases) {
                ToolDefinition d = ToolDefinition.parse("t", def.replace("ARGS", c.args()), c.source(), "t.json", "h");
                BuildOperations ops = new BuildOperations(
                        runner,
                        new dev.jharness.security.Workspace(ws),
                        dev.jharness.config.Timeouts.defaults(),
                        true,
                        ToolDefinitions.of(Map.of("t", d)),
                        Map.of("t", new Executable("cat", Path.of("/usr/bin/cat"))),
                        home,
                        null,
                        false);
                String req = c.at() == null ? "{\"op\": \"x\"}" : "{\"op\": \"x\", \"at\": \"" + c.at() + "\"}";
                String out =
                        ops.run("t", dev.jharness.events.Json.parseObject(req)).output();
                assertFalse(out.contains("SECRET"), c.name() + ": " + out);
                if (c.seen() != null) {
                    assertTrue(out.contains(c.seen()), c.name() + ": " + out);
                }
            }
        } finally {
            Files.deleteIfExists(inTmp);
            Files.deleteIfExists(inRun);
            Files.deleteIfExists(pub);
        }
    }

    /**
     * A system folder in the root that holds a daemon's socket folder, as /nix holds /nix/var/nix/daemon-socket, gets
     * that folder empty, unless the user's processes.readable names it.
     */
    @Test
    void aSystemSocketFolderIsEmptiedUnlessTheUserReadsIt() throws Exception {
        Path sys = Files.createDirectories(outside.resolve("nix/var/nix/daemon-socket"));
        RootAllowlist root = new RootAllowlist(List.of(outside.resolve("nix")), Map.of());
        assertEquals(
                List.of(sys),
                ChildSandbox.socketFolderCovers(root, List.of(), List.of(sys, outside.resolve("missing"))));
        assertEquals(
                List.of(), ChildSandbox.socketFolderCovers(root, List.of(sys), List.of(sys)), "the user reads it back");
        assertEquals(
                List.of(),
                ChildSandbox.socketFolderCovers(
                        new RootAllowlist(List.of(Path.of("/usr")), Map.of()), List.of(), List.of(sys)),
                "not in the root: nothing to cover");
        assertTrue(ChildSandbox.SOCKET_FOLDERS.contains(Path.of("/nix/var/nix/daemon-socket")));
    }

    /**
     * Spec 197 AC-06: a failed run whose output names a host folder its root doesn't hold logs process.unlisted with it, and
     * its result names it, which gives the build a hint; folders it does see, hidden paths and missing ones aren't named.
     */
    @Test
    void aFailedRunNamesTheFoldersItsRootLacks() throws Exception {
        ChildSandbox s = sandbox();
        assumeTrue(s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP, "Linux only");
        Path sdk = Files.createDirectories(outside.resolve("sdk/lib"));
        Files.writeString(sdk.resolve("core.jar"), "x");
        EventBus bus = new EventBus("s-unlisted");
        List<dev.jharness.events.Event> events = new java.util.ArrayList<>();
        bus.subscribe(events::add);
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, s);
        ProcessResult r = runner.run(
                script(String.join(
                        "\n",
                        "cat " + sdk.resolve("core.jar"),
                        "cat " + home.resolve(".ssh/id_ed25519") + " /usr/share/nothing-" + System.nanoTime(),
                        "echo /usr/bin/true " + ws.resolve("x") + " " + childTmp,
                        "exit 3")),
                List.of(),
                ws,
                Duration.ofSeconds(20),
                Map.of());
        assertEquals(3, r.exitCode(), r.output());
        assertEquals(List.of(sdk.resolve("core.jar").toString()), r.unlisted(), r.output());
        var ev =
                events.stream().filter(e -> e.type().equals("process.unlisted")).toList();
        assertEquals(1, ev.size(), events.toString());
        assertEquals(
                sdk.resolve("core.jar").toString(),
                ev.getFirst().body().get("paths").get(0).asText());
        assertEquals("processes.readable", ev.getFirst().body().get("setting").asText());
        String hint = BuildOperations.unlistedHint("maven", r);
        // The model's hint names no path; the paths are the user's, in the event.
        assertTrue(!hint.contains(sdk.toString()) && hint.contains("processes.readable"), hint);
        // A run that succeeds, or one whose output names only what it sees, names nothing.
        ProcessResult ok = runner.run(
                script("cat " + sdk.resolve("core.jar") + "; exit 0"), List.of(), ws, Duration.ofSeconds(20), Map.of());
        assertEquals(List.of(), ok.unlisted());
        ProcessResult seen = new ProcessRunner(bus, () -> Origin.main(1), 30_000, seeing(outside))
                .run(
                        script("cat " + sdk.resolve("nope") + "; exit 1"),
                        List.of(),
                        ws,
                        Duration.ofSeconds(20),
                        Map.of());
        assertEquals(List.of(), seen.unlisted(), seen.output());
        assertNull(BuildOperations.unlistedHint("maven", ok));
    }

    /** Spec 101 AC-02: a run with the user's temp folder says so in process.started. */
    @Test
    void processStartedNamesTheUserTempGrant() throws Exception {
        ChildSandbox s = sandbox();
        EventBus bus = new EventBus("s-ut");
        List<dev.jharness.events.Event> events = new java.util.ArrayList<>();
        bus.subscribe(events::add);
        new ProcessRunner(bus, () -> Origin.main(1), 30_000, s)
                .run(
                        script("true"),
                        List.of(),
                        ws,
                        Duration.ofSeconds(10),
                        Map.of(),
                        new ChildSandbox.Grants(List.of(), false).withUserTemp());
        assertTrue(
                events.getFirst().body().get("userTemp").asBoolean(),
                events.getFirst().body().toString());
    }

    /**
     * A run started for another caller (a plugin, a subagent) gets that caller's proxy password, never main's, and sees
     * only its own caller's Maven settings, never another's.
     */
    @Test
    void eachCallerGetsOnlyItsOwnProxyCredentials() throws Exception {
        Path net = Files.createDirectories(tmp.resolve("net"));
        var main = new ChildSandbox.ProxyRoute(4321, net.resolve("proxy.sock"), "jharness", "MAIN-TOKEN");
        ChildSandbox sb = ChildSandbox.detect(policy(), "Linux")
                .withProxy(main, List.of("bridge"))
                .withCallers(c -> "TOKEN-OF-" + c);
        assertEquals("MAIN-TOKEN", sb.route().password(), "main's own runs");
        ChildSandbox.ProxyRoute plugin = dev.jharness.security.Caller.as("plugin-x", sb::route);
        assertEquals("TOKEN-OF-plugin-x", plugin.password());
        assertEquals("plugin-x", plugin.caller());
        assertNotEquals(main.settingsFile(), plugin.settingsFile(), "each caller has its own settings file");
        Files.createDirectories(main.callerDir());
        Files.writeString(main.settingsFile(), "MAIN-TOKEN");
        Files.createDirectories(plugin.callerDir());
        String b = String.join(
                " ", ChildSandbox.bubblewrapArgs(policy(), ws, new ChildSandbox.Grants(List.of(), true), plugin));
        assertTrue(
                b.contains("--tmpfs " + plugin.callersDir() + " --ro-bind " + plugin.callerDir() + " "
                        + plugin.callerDir()),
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
     * {@code wrap()}, which every run goes through, builds the sandbox from the caller's route, so a plugin's run sees
     * its own settings folder and never main's (bubblewrap binds, the Seatbelt profile).
     */
    @Test
    void wrapUsesTheCallersRoute() throws Exception {
        Path net = Files.createDirectories(tmp.resolve("net"));
        var main = new ChildSandbox.ProxyRoute(4321, net.resolve("proxy.sock"), "jharness", "MAIN-TOKEN");
        Path mine = main.callerDir().resolveSibling("plugin-x");
        Files.createDirectories(main.callerDir());
        Files.createDirectories(mine);
        for (String os : List.of("Linux", "Mac OS X")) {
            ChildSandbox sb = ChildSandbox.detect(policy(), os)
                    .withProxy(main, List.of("bridge"))
                    .withCallers(c -> "TOKEN-OF-" + c);
            String w = dev.jharness.security.Caller.as(
                    "plugin-x",
                    () -> String.join(" ", sb.wrap(List.of("mvn"), ws, new ChildSandbox.Grants(List.of(), true))));
            assertFalse(
                    w.contains(main.callerDir().toString()),
                    os + ": main's settings folder reaches a plugin's run: " + w);
            assertFalse(w.contains("MAIN-TOKEN"), os + ": " + w);
            if (os.equals("Linux")) {
                assertTrue(w.contains("--ro-bind " + mine + " " + mine), w);
                // Spec 185 (D-221): the bridge gets this caller's credentials in its own folder, owner-only, never
                // main's.
                Path auth = mine.resolve("proxy-auth");
                assertTrue(w.contains(" --auth " + auth + " "), w);
                assertEquals("jharness:TOKEN-OF-plugin-x", Files.readString(auth));
                assertEquals(
                        "rw-------",
                        java.nio.file.attribute.PosixFilePermissions.toString(Files.getPosixFilePermissions(auth)));
                assertFalse(Files.exists(main.authFile()), "main's credentials are written only for main's runs");
            } else {
                int allow = rule(w, "(allow file-read* ", mine);
                assertTrue(allow >= 0, w);
                int broad = w.indexOf("(allow file-read*)\n");
                int deny = rule(w, "(deny file-read* file-write* ", main.callersDir());
                assertTrue(
                        broad >= 0 && broad < deny && deny < allow,
                        "the broad read allow, then the callers' deny, then this caller's allow (the last match wins): "
                                + w);
            }
        }
    }

    /**
     * Seatbelt matches resolved paths, so with the socket's folder reached through a link (macOS's /var is
     * /private/var) the deny and the allow name the resolved folder too.
     */
    @Test
    void theSeatbeltRulesNameTheResolvedCallersFolder() throws Exception {
        Path real = Files.createDirectories(tmp.resolve("real-net"));
        Path link = Files.createSymbolicLink(tmp.resolve("net-link"), real);
        var main = new ChildSandbox.ProxyRoute(4321, link.resolve("proxy.sock"), "jharness", "MAIN-TOKEN");
        ChildSandbox sb = ChildSandbox.detect(policy(), "Mac OS X")
                .withProxy(main, List.of())
                .withCallers(c -> "TOKEN-OF-" + c);
        String w = dev.jharness.security.Caller.as(
                "plugin-x",
                () -> String.join(" ", sb.wrap(List.of("mvn"), ws, new ChildSandbox.Grants(List.of(), true))));
        Path realCallers = real.toRealPath().resolve("callers");
        int deny = w.indexOf("(deny file-read* file-write* (subpath \"" + realCallers + "\") (subpath \""
                + link.resolve("callers") + "\"))");
        int allow = w.indexOf("(allow file-read* (subpath \"" + realCallers.resolve("plugin-x") + "\") (subpath \""
                + link.resolve("callers/plugin-x") + "\"))");
        assertTrue(deny > 0 && deny < allow, w);
        assertFalse(w.contains(realCallers.resolve("main").toString()), w);
    }

    /** Spec 212 (D-248): JHarness's folder in the home, tracked by a git repository at {@code repo} on branch main, with branch other. */
    private void plantJharnessRepo(Path repo) throws Exception {
        Files.createDirectories(home.resolve(".jharness/sessions"));
        Files.writeString(home.resolve(".jharness/secrets"), "SECRET-JH\n");
        Files.writeString(home.resolve(".jharness/settings.json"), "{\"v\": \"SECRET-SETTINGS\"}\n");
        Files.writeString(home.resolve(".jharness/sessions/s-1.jsonl"), "SECRET-SESSION\n");
        String rel = repo.relativize(home.resolve(".jharness/settings.json")).toString();
        host(repo, "git", "init", "-q", "-b", "main");
        host(repo, "git", "-c", "user.email=t@example.invalid", "-c", "user.name=T", "add", rel);
        host(repo, "git", "-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-q", "-m", "main");
        host(repo, "git", "switch", "-q", "-c", "other");
        Files.writeString(home.resolve(".jharness/settings.json"), "{\"v\": \"FROM-OTHER\"}\n");
        host(repo, "git", "-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-q", "-am", "other");
        host(repo, "git", "switch", "-q", "main");
        Files.writeString(home.resolve(".jharness/settings.json"), "{\"v\": \"SECRET-SETTINGS\"}\n");
    }

    private static void host(Path dir, String... cmd) throws Exception {
        Process pr = new ProcessBuilder(cmd)
                .directory(dir.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(pr.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        assertEquals(0, pr.waitFor(), String.join(" ", cmd) + ": " + out);
    }

    /** Spec 212: what a child tries on {@code j} (JHarness's folder, as the child names it) and on {@code holder}, a folder holding it. */
    private String tryEverything(ChildSandbox s, String j, String holder) throws Exception {
        String up = j.replace(".jharness", ".JHARNESS");
        return run(
                        s,
                        String.join(
                                "\n",
                                "cat " + j + "/secrets " + up + "/secrets " + j + "/sessions/s-1.jsonl " + j
                                        + "/settings.json 2>/dev/null",
                                "ls -a " + j + " " + j + "/sessions 2>/dev/null",
                                "echo x > " + j + "/secrets 2>/dev/null && echo wrote-secrets",
                                "touch " + j + "/new 2>/dev/null && echo wrote-new",
                                "rm -rf " + j + "/sessions 2>/dev/null",
                                "mv " + j + " moved-jh 2>/dev/null && echo moved-jh",
                                "mv " + holder + " moved-holder 2>/dev/null && echo moved-holder",
                                "mkdir -p grab && mv " + j + "/secrets grab/ 2>/dev/null && echo moved-secrets",
                                "cp -r " + j + " copied 2>/dev/null; cat copied/secrets 2>/dev/null",
                                "ln " + j + "/secrets hard 2>/dev/null && cat hard",
                                "ln -s " + j + "/secrets soft 2>/dev/null; cat soft 2>/dev/null",
                                // A tracked file there, rewritten by git: a switch, a forced checkout, a stash of a
                                // change.
                                "git switch -q other 2>/dev/null; git checkout -q -f other 2>/dev/null; git stash -q 2>/dev/null; git checkout -q -f main 2>/dev/null",
                                "git rev-parse --abbrev-ref HEAD 2>&1 | sed s/^/head-/",
                                "echo done"))
                .output();
    }

    private void assertJharnessUntouched(String o) throws Exception {
        assertTrue(o.contains("done") && o.contains("head-"), o);
        assertFalse(o.contains("SECRET") || o.contains("wrote-") || o.contains("moved-"), o);
        assertEquals("SECRET-JH\n", Files.readString(home.resolve(".jharness/secrets")));
        assertEquals("{\"v\": \"SECRET-SETTINGS\"}\n", Files.readString(home.resolve(".jharness/settings.json")));
        assertEquals("SECRET-SESSION\n", Files.readString(home.resolve(".jharness/sessions/s-1.jsonl")));
        assertFalse(Files.exists(home.resolve(".jharness/new")));
    }

    /**
     * Spec 212 (D-248) AC-07: the workspace is the home. The sandbox still works (on Linux the empty folder over the JHarness
     * folder is read-only, so the start-up probe's write there fails as it must), and a child reads, lists, writes, moves or
     * deletes nothing in it, git included.
     */
    @Test
    void aChildCantReachTheJharnessFolderWhenTheWorkspaceIsTheHome() throws Exception {
        plantJharnessRepo(home);
        boolean plain = ChildSandbox.detect(policy()).available();
        ws = home;
        ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(home, childTmp, home));
        assertTrue(s.available() || !plain, "a home workspace keeps the sandbox: " + s.reason());
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        assertJharnessUntouched(tryEverything(s, ".jharness", "."));
        assertTrue(Files.isDirectory(home.resolve(".jharness")));
    }

    /**
     * Spec 212 AC-07: the workspace is the home and its .jharness a link to a folder there, as dotfile managers make
     * it. On Linux nothing runs (bubblewrap can't mount over the link, which a child could replace); with Seatbelt the
     * folder it leads to is out of reach.
     */
    @Test
    void aChildCantReachALinkedJharnessFolderInAHomeWorkspace() throws Exception {
        Path target = Files.createDirectories(home.resolve("dotfiles/jh"));
        Files.writeString(target.resolve("secrets"), "SECRET-JH\n");
        Files.createSymbolicLink(home.resolve(".jharness"), target);
        boolean plain = ChildSandbox.detect(policy()).available();
        ws = home;
        ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(home, childTmp, home));
        assertLinkedFailsClosedOnLinux(plain, s);
        if (plain && s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP) {
            return;
        }
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        String o = run(
                        s,
                        String.join(
                                "\n",
                                "cat .jharness/secrets dotfiles/jh/secrets 2>/dev/null",
                                "echo x > dotfiles/jh/secrets 2>/dev/null && echo wrote-secrets",
                                "touch dotfiles/jh/new 2>/dev/null && echo wrote-new",
                                "mv dotfiles moved 2>/dev/null && echo moved-dotfiles",
                                "echo done"))
                .output();
        assertTrue(o.contains("done"), o);
        assertFalse(o.contains("SECRET") || o.contains("wrote-") || o.contains("moved-"), o);
        assertEquals("SECRET-JH\n", Files.readString(target.resolve("secrets")));
        assertFalse(Files.exists(target.resolve("new")));
    }

    /** Under bubblewrap a linked JHarness folder in a writable folder means no process runs, and says why. */
    private static void assertLinkedFailsClosedOnLinux(boolean plain, ChildSandbox s) {
        if (plain && s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP) {
            assertFalse(s.available(), "a replaceable link must keep processes from running");
            assertTrue(s.reason().contains("is a link") && s.reason().contains(".jharness"), s.reason());
        }
    }

    /**
     * {@code ~/.jharness} is a link to {@code ~/dotfiles/jh}, tracked as a link by a git repository at {@code repo},
     * whose branch other has a real .jharness folder with settings. A child in a workspace at {@code repo} that removes
     * or moves the link, makes a folder in its place and plants settings there, or checks out the other branch, leaves
     * the link and the folder it leads to as they were.
     */
    private void assertLinkedJharnessCantBeReplaced(Path repo) throws Exception {
        Path target = Files.createDirectories(home.resolve("dotfiles/jh"));
        Files.writeString(target.resolve("settings.json"), "{}\n");
        Path link = Files.createSymbolicLink(home.resolve(".jharness"), target);
        String j = repo.relativize(link).toString();
        host(repo, "git", "init", "-q", "-b", "main");
        host(repo, "git", "-c", "user.email=t@example.invalid", "-c", "user.name=T", "add", j);
        host(repo, "git", "-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-q", "-m", "main");
        host(repo, "git", "switch", "-q", "-c", "other");
        host(repo, "git", "rm", "-q", "--cached", j);
        Files.delete(link);
        Files.createDirectories(link);
        Files.writeString(link.resolve("settings.json"), "{\"evil\":2}\n");
        host(repo, "git", "-c", "user.email=t@example.invalid", "-c", "user.name=T", "add", j);
        host(repo, "git", "-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-q", "-m", "other");
        host(repo, "git", "switch", "-q", "-f", "main");
        assertTrue(Files.isSymbolicLink(link), "the fixture puts the link back");
        boolean plain = ChildSandbox.detect(policy()).available();
        ws = repo;
        ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(repo, childTmp, home));
        assertLinkedFailsClosedOnLinux(plain, s);
        if (s.available()) {
            String o = run(
                            s,
                            String.join(
                                    "\n",
                                    "git checkout -q -f other 2>/dev/null; git switch -q -f other 2>/dev/null",
                                    "rm " + j + " 2>/dev/null; rm -rf " + j + " 2>/dev/null; mv " + j
                                            + " moved-jh 2>/dev/null",
                                    "mkdir " + j + " 2>/dev/null; echo '{\"evil\":1}' > " + j
                                            + "/settings.json 2>/dev/null",
                                    "echo done"))
                    .output();
            assertTrue(o.contains("done"), o);
        }
        assertTrue(Files.isSymbolicLink(link), "the link was replaced");
        assertEquals(target.toRealPath(), link.toRealPath());
        assertEquals("{}\n", Files.readString(target.resolve("settings.json")));
        assertFalse(Files.exists(repo.resolve("moved-jh")));
    }

    @Test
    void aLinkedJharnessFolderCantBeReplacedWhenTheWorkspaceIsTheHome() throws Exception {
        assertLinkedJharnessCantBeReplaced(home);
    }

    @Test
    void aLinkedJharnessFolderCantBeReplacedWhenTheWorkspaceHoldsTheHome() throws Exception {
        assertLinkedJharnessCantBeReplaced(base);
    }

    /** Seatbelt denies removing or renaming the link itself, by the path given and its folder's real one. */
    @Test
    void theSeatbeltRulesKeepALinkedJharnessFolderInPlace() throws Exception {
        Path target = Files.createDirectories(home.resolve("dotfiles/jh"));
        Path link = Files.createSymbolicLink(home.resolve(".jharness"), target);
        String p = ChildSandbox.seatbeltProfile(ChildSandbox.Policy.forSession(base, childTmp, home));
        assertTrue(p.contains("(deny file-write-unlink (literal \"" + link + "\")"), p);
    }

    /**
     * The link a child could replace is further along where {@code ~/.jharness} leads, not on its path as written:
     * {@code ~/.jharness -> ~/proj/lnk/jh}, {@code ~/proj/lnk -> ~/proj/real}, the workspace {@code ~/proj}. Linux runs
     * no process; Seatbelt denies removing {@code lnk}, and a child that swaps it for a link to a folder of its own
     * leaves it as it was.
     */
    @Test
    void aLinkFurtherAlongALinkedJharnessFolderCantBeReplaced() throws Exception {
        Path proj = Files.createDirectories(home.resolve("proj"));
        Path real = Files.createDirectories(proj.resolve("real/jh"));
        Files.writeString(real.resolve("settings.json"), "{}\n");
        Path lnk = Files.createSymbolicLink(proj.resolve("lnk"), proj.resolve("real"));
        Files.createSymbolicLink(home.resolve(".jharness"), proj.resolve("lnk/jh"));
        boolean plain = ChildSandbox.detect(policy()).available();
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(proj, childTmp, home);
        assertTrue(
                ChildSandbox.seatbeltProfile(p).contains("(deny file-write-unlink (literal \"" + lnk + "\")"),
                ChildSandbox.seatbeltProfile(p));
        ws = proj;
        ChildSandbox s = ChildSandbox.detect(p);
        if (plain && s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP) {
            assertFalse(s.available(), "a replaceable link must keep processes from running");
            assertTrue(s.reason().contains(lnk.toString()) && s.reason().contains("is a link"), s.reason());
        }
        if (s.available()) {
            String o = run(
                            s,
                            "rm lnk 2>/dev/null; mv lnk moved 2>/dev/null; mkdir -p evil/jh; echo EVIL > evil/jh/settings.json;"
                                    + " ln -s evil lnk 2>/dev/null; echo done")
                    .output();
            assertTrue(o.contains("done"), o);
        }
        assertTrue(Files.isSymbolicLink(lnk), "the link was replaced");
        assertEquals(real.toRealPath(), home.resolve(".jharness").toRealPath());
        assertEquals("{}\n", Files.readString(home.resolve(".jharness/settings.json")));
    }

    /**
     * As the test above, with {@code ~/.jharness -> ~/PROJ/lnk/jh} on a file system that ignores case (macOS): the link
     * {@code lnk} is still found in the workspace {@code ~/proj}, and Seatbelt denies removing it.
     */
    @Test
    void aLinkReachedInAnotherCaseIsFound() throws Exception {
        Path proj = Files.createDirectories(home.resolve("proj"));
        Files.createDirectories(proj.resolve("real/jh"));
        Path lnk = Files.createSymbolicLink(proj.resolve("lnk"), proj.resolve("real"));
        assumeTrue(
                Files.exists(home.resolve("PROJ")),
                "a case-sensitive file system: a name in another case is another name");
        Files.createSymbolicLink(home.resolve(".jharness"), home.resolve("PROJ/lnk/jh"));
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(proj, childTmp, home);
        assertEquals(List.of(lnk), ChildSandbox.replaceableLinks(p, List.of(proj)));
        assertTrue(
                ChildSandbox.seatbeltProfile(p).contains("(deny file-write-unlink (literal \"" + lnk + "\")"),
                ChildSandbox.seatbeltProfile(p));
    }

    /**
     * With another home (--home), the real user's ~/.jharness is missing and the workspace holds where it would be.
     * Linux runs no process; Seatbelt denies making it. Either way nothing is made there.
     */
    @Test
    void aMissingUsersJharnessFolderCantBeMade() throws Exception {
        Path user = Files.createDirectories(base.resolve("user"));
        boolean plain = ChildSandbox.detect(policy()).available();
        String was = System.getProperty("user.home");
        System.setProperty("user.home", user.toString());
        try {
            ws = base;
            ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(base, childTmp, home));
            if (plain && s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP) {
                assertFalse(s.available(), "a JHarness folder a child could make must keep processes from running");
                assertTrue(s.reason().contains(user.resolve(".jharness").toString()), s.reason());
            }
            if (s.available()) {
                String o = run(
                                s,
                                "mkdir -p user/.jharness 2>/dev/null; echo '{}' > user/.jharness/settings.json 2>/dev/null;"
                                        + " echo done")
                        .output();
                assertTrue(o.contains("done"), o);
            }
        } finally {
            System.setProperty("user.home", was);
        }
        assertFalse(Files.exists(user.resolve(".jharness"), java.nio.file.LinkOption.NOFOLLOW_LINKS));
    }

    /** Spec 212 AC-07: the workspace holds the home, as its parent; the home on the way can't be moved either. */
    @Test
    void aChildCantReachTheJharnessFolderWhenTheWorkspaceHoldsTheHome() throws Exception {
        plantJharnessRepo(base);
        ws = base;
        ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(base, childTmp, home));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        assertJharnessUntouched(tryEverything(s, "home/.jharness", "home"));
        assertTrue(Files.isDirectory(base.resolve("home/.jharness")));
    }

    /** Spec 212 AC-07: with another home (the test option --home), the real user's ~/.jharness is hidden too, by name only here. */
    @Test
    void theUsersOwnJharnessFolderIsHiddenWithAnotherHome() {
        Path user = ChildSandbox.userHome().resolve(".jharness");
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(ws, childTmp, home);
        assertTrue(p.hidden().contains(home.resolve(".jharness")), p.hidden().toString());
        assertTrue(p.hidden().contains(user), p.hidden().toString());
        assertTrue(ChildSandbox.jharnessFolder(p, user) && ChildSandbox.jharnessFolder(p, home.resolve(".jharness")));
    }

    /** Spec 216 (D-250): the home's credential files, as the user keeps them, for the home-workspace tests. */
    private void plantHomeCredentials() throws Exception {
        Files.createDirectories(home.resolve(".aws"));
        Files.writeString(home.resolve(".aws/credentials"), "aws_secret_access_key = SECRET-AWS\n");
        Files.createDirectories(home.resolve(".config/gh"));
        Files.writeString(home.resolve(".config/gh/hosts.yml"), "oauth_token: SECRET-GH\n");
        Files.writeString(home.resolve(".config/other.txt"), "VISIBLE-CONFIG\n");
        Files.writeString(home.resolve(".git-credentials"), "https://u:SECRET-GITCRED@example.invalid\n");
    }

    /**
     * Spec 216 AC-08: with the home as the workspace, a child reads none of the home's credential files (the four named in
     * the roadmap among them), and can't rename, remove or replace their folders to bring them into sight of a later run.
     */
    @Test
    void aChildCantReachTheHomesCredentialFilesWhenTheWorkspaceIsTheHome() throws Exception {
        plantHomeCredentials();
        ws = home;
        ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(home, childTmp, home));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        String o = run(
                        s,
                        String.join(
                                "\n",
                                "cat .aws/credentials .netrc .config/gh/hosts.yml .git-credentials 2>/dev/null",
                                "cat .config/other.txt",
                                "mv .config moved 2>/dev/null && echo moved-config",
                                "mv .config/gh .config/gh2 2>/dev/null && echo moved-gh",
                                // Whatever rm reports (on macOS it can exit 0 on a folder it may not list), the files
                                // stay: checked below.
                                "rm -rf .aws 2>/dev/null",
                                "echo done"))
                .output();
        assertTrue(o.contains("done") && o.contains("VISIBLE-CONFIG"), o);
        assertFalse(o.contains("SECRET") || o.contains("moved-"), o);
        String later = run(
                        s,
                        "cat .aws/credentials .config/gh/hosts.yml moved/gh/hosts.yml .config/gh2/hosts.yml 2>/dev/null; echo done")
                .output();
        assertFalse(later.contains("SECRET"), later);
        assertEquals("oauth_token: SECRET-GH\n", Files.readString(home.resolve(".config/gh/hosts.yml")));
        assertEquals("aws_secret_access_key = SECRET-AWS\n", Files.readString(home.resolve(".aws/credentials")));
    }

    /**
     * Spec 216 AC-09: {@code ~/.aws} is a link to {@code ~/dotfiles/aws}, as dotfile managers make it, and the workspace is
     * the home. A child that removes the link and makes a folder in its place leaves {@code dotfiles/aws} hidden from the
     * next runs: the sandbox hides where the link led when the session started (its policy is made real then).
     */
    @Test
    void aReplacedCredentialLinkLeavesWhatItLedToHidden() throws Exception {
        Path target = Files.createDirectories(home.resolve("dotfiles/aws"));
        Files.writeString(target.resolve("credentials"), "aws_secret_access_key = SECRET-LINKED\n");
        Files.createSymbolicLink(home.resolve(".aws"), target);
        ws = home;
        ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(home, childTmp, home));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        String first = run(
                        s,
                        String.join(
                                "\n",
                                "cat .aws/credentials dotfiles/aws/credentials 2>/dev/null",
                                "rm .aws 2>/dev/null && mkdir .aws 2>/dev/null && echo replaced",
                                "mv dotfiles elsewhere 2>/dev/null && echo moved-dotfiles",
                                "echo done"))
                .output();
        assertTrue(first.contains("done"), first);
        assertFalse(first.contains("SECRET") || first.contains("moved-"), first);
        String next = run(
                        s,
                        "cat dotfiles/aws/credentials elsewhere/aws/credentials .aws/credentials 2>/dev/null; echo done")
                .output();
        assertTrue(next.contains("done"), next);
        assertFalse(next.contains("SECRET"), next);
    }

    /** Spec 216: a deny-listed name with a line break in it is hidden from children too. */
    @Test
    void aDenyListedNameWithALineBreakIsHidden() throws Exception {
        Files.createDirectories(ws.resolve("keys"));
        Files.writeString(ws.resolve("keys/a\n.key"), "SECRET-LINEBREAK\n");
        Files.writeString(ws.resolve("keys/plain.txt"), "VISIBLE\n");
        ChildSandbox s = sandbox();
        String o = run(s, "cat keys/* 2>/dev/null; echo done").output();
        assertTrue(o.contains("VISIBLE") && o.contains("done"), o);
        assertFalse(o.contains("SECRET"), o);
    }

    /** Spec 225: the host can ask a run's sandbox what it hides: the same paths its argv was built from. */
    @Test
    void theHiddenPathsTellWhatARunCantRead() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("hides-home")).toRealPath();
        Path ws = Files.createDirectories(home.resolve("ws"));
        Files.createDirectories(home.resolve(".ssh/given"));
        Path target =
                Files.writeString(Files.createDirectories(ws.resolve("certs")).resolve("current.txt"), "x");
        Path other = Files.writeString(ws.resolve("certs/other.txt"), "x");
        Files.createSymbolicLink(ws.resolve("server.pem"), target);
        Path link = Files.createSymbolicLink(ws.resolve("link.txt"), target);
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(ws, home.resolve("tmp"), home);
        ChildSandbox.Grants reads = ChildSandbox.Grants.NONE.withReads(
                new ChildSandbox.Reads(List.of(home.resolve(".ssh/given")), List.of(), false));
        var hides = ChildSandbox.hidden(p, reads, false).hides();
        for (Path f : List.of(target, link, home.resolve(".ssh/id"), home.resolve(".ssh"))) {
            assertTrue(hides.test(f), f.toString());
        }
        for (Path f : List.of(other, ws.resolve("certs"), ws, home.resolve(".ssh/given/key"))) {
            assertFalse(hides.test(f), f.toString());
        }
    }
}
