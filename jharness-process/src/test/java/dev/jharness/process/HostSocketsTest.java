package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.ServerSocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 194 (D-226): a bubblewrap child can't connect to a Unix socket of a service outside the sandbox. A read-only bind
 * doesn't stop {@code connect()}, so the session bus under {@code /run/user}, the system bus, container engines and agent
 * sockets were reachable. The host-side sockets here are made by a small Python helper, so stream, datagram, abstract and
 * relative-path sockets can all be tested; the child connects with Python too.
 */
class HostSocketsTest {

    static final Path PYTHON = Path.of("/usr/bin/python3");

    @TempDir
    Path tmp;

    Path ws;
    Path childTmp;
    Path base;
    Path home;
    Path outside;
    Process helper;

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        childTmp = Files.createDirectories(tmp.resolve("child-tmp")).toRealPath();
        // Outside /tmp, as a real home is: a bubblewrap child has its own /tmp (spec 101).
        base = Files.createTempDirectory(
                        Files.createDirectories(Path.of("target", "sandbox-test"))
                                .toAbsolutePath(),
                        "s-")
                .toRealPath();
        home = Files.createDirectories(base.resolve("home")).toRealPath();
        outside = Files.createDirectories(base.resolve("outside")).toRealPath();
    }

    @AfterEach
    void tearDown() throws Exception {
        if (helper != null) {
            helper.destroyForcibly().waitFor();
        }
        try (var w = Files.walk(base)) {
            for (Path f : w.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(f);
            }
        }
    }

    private ChildSandbox sandbox() {
        return sandbox(List.of());
    }

    /**
     * Spec 197: a sandbox whose children also see the test's folders (as {@code processes.readable} adds them), so spec 194's
     * covers inside allowed folders are what keeps the sockets there out of reach.
     */
    private ChildSandbox seeing() {
        return sandbox(List.of(base));
    }

    private ChildSandbox sandbox(List<Path> readable) {
        assumeTrue(
                System.getProperty("os.name", "")
                        .toLowerCase(java.util.Locale.ROOT)
                        .contains("linux"),
                "Linux only");
        assumeTrue(Files.isExecutable(PYTHON), "needs python3");
        ChildSandbox s = ChildSandbox.detect(
                ChildSandbox.Policy.forSession(ws, childTmp, home).withReadable(readable));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        return s;
    }

    /**
     * Starts the host-side helper. Each spec is {@code KIND:PATH}: {@code stream} and {@code dgram} bind PATH as given,
     * {@code rel} binds its file name from inside its folder (so the kernel records a relative path), {@code renamed}
     * binds a temporary name and renames it to PATH (as ssh's control sockets do), {@code abstract} binds the abstract name PATH.
     */
    private void serve(String... specs) throws Exception {
        serveIn(List.of(), specs);
    }

    /** {@link #serve}, with the helper started through {@code prefix} (another namespace). */
    private void serveIn(List<String> prefix, String... specs) throws Exception {
        Path py = tmp.resolve("serve.py");
        Files.writeString(py, """
                import os, socket, sys
                keep = []
                for spec in sys.argv[1:]:
                    kind, path = spec.split(':', 1)
                    s = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM if kind == 'dgram' else socket.SOCK_STREAM)
                    if kind == 'abstract':
                        s.bind('\\0' + path)
                    elif kind == 'rel':
                        os.chdir(os.path.dirname(path))
                        s.bind(os.path.basename(path))
                    elif kind == 'renamed':
                        s.bind(path + '.tmp')
                        os.rename(path + '.tmp', path)
                    else:
                        s.bind(path)
                    if kind != 'dgram':
                        s.listen(8)
                    keep.append(s)
                print('ready', flush=True)
                sys.stdin.read()
                """);
        List<String> cmd = new ArrayList<>(prefix);
        cmd.addAll(List.of(PYTHON.toString(), "-I", py.toString()));
        cmd.addAll(List.of(specs));
        helper = new ProcessBuilder(cmd).redirectErrorStream(true).start();
        String line =
                new BufferedReader(new InputStreamReader(helper.getInputStream(), StandardCharsets.UTF_8)).readLine();
        assertEquals("ready", line, "the helper didn't start");
    }

    /** The child's side: for each path (or {@code @name}), OPEN when a stream, datagram or seqpacket connect succeeds. */
    static final String CONNECT = """
            import os, socket, sys
            for p in sys.argv[1:]:
                ok = False
                for ty in (socket.SOCK_STREAM, socket.SOCK_DGRAM, socket.SOCK_SEQPACKET):
                    s = socket.socket(socket.AF_UNIX, ty)
                    try:
                        if p.startswith('@'):
                            s.connect('\\0' + p[1:])
                        else:
                            os.chdir(os.path.dirname(p))
                            s.connect(os.path.basename(p))
                        ok = True
                        break
                    except OSError:
                        pass
                    finally:
                        s.close()
                print(('OPEN ' if ok else 'closed ') + p)
            """;

    private String connect(ChildSandbox s, List<String> paths) throws Exception {
        Path py = ws.resolve("connect.py");
        Files.writeString(py, CONNECT);
        Path sh = ws.resolve("connect-" + System.nanoTime() + ".sh");
        StringBuilder b = new StringBuilder("#!/bin/bash\nexec " + PYTHON + " -I " + py);
        for (String p : paths) {
            b.append(" '").append(p).append('\'');
        }
        Files.writeString(sh, b + "\n");
        Files.setPosixFilePermissions(sh, PosixFilePermissions.fromString("rwx------"));
        ProcessResult r = new ProcessRunner(new EventBus("s-sock"), () -> Origin.main(1), 30_000, s)
                .run(new Executable("script", sh), List.of(), ws, Duration.ofSeconds(30), Map.of());
        return r.output();
    }

    private static void assertNoneOpen(String out, int expected) {
        assertFalse(out.contains("OPEN "), "a child reached a socket outside the sandbox:\n" + out);
        assertEquals(expected, out.lines().filter(l -> l.startsWith("closed ")).count(), out);
    }

    /** A short alias under the test's /tmp folder, for socket paths past the 108-byte limit. */
    private Path alias(String name, Path target) throws Exception {
        return Files.createSymbolicLink(tmp.resolve(name), target);
    }

    /**
     * AC-02: sockets a service outside the sandbox bound, as Docker Desktop's under the home, a tool's in a folder outside the
     * workspace, a datagram one, and one in the workspace itself: none is connectable. The test's folders are on the
     * allowlist here (spec 197), so spec 194's covers are what keeps them out.
     */
    @Test
    void socketsBoundOutsideTheSandboxAreNotConnectable() throws Exception {
        ChildSandbox s = seeing();
        Path dockerRun = Files.createDirectories(home.resolve(".docker/run"));
        Path h = alias("h", dockerRun);
        Path o = alias("o", outside);
        serve(
                "stream:" + h.resolve("docker.sock"),
                "stream:" + o.resolve("svc.sock"),
                "dgram:" + o.resolve("log.sock"),
                "stream:" + ws.resolve("dev.sock"));
        String out = connect(
                s,
                List.of(
                        dockerRun.resolve("docker.sock").toString(),
                        outside.resolve("svc.sock").toString(),
                        outside.resolve("log.sock").toString(),
                        ws.resolve("dev.sock").toString()));
        assertNoneOpen(out, 4);
    }

    /**
     * AC-01: a socket in a runtime folder, here a test-made one standing in for /run/user/UID, bound by a relative path so the
     * kernel's list can't place it: only emptying the folder keeps it out. The same child without the rule reaches it.
     */
    @Test
    void aSocketInARuntimeFolderIsNotConnectable() throws Exception {
        ChildSandbox s = seeing();
        Path run = Files.createDirectories(base.resolve("run"));
        Path bus = Files.createDirectories(run.resolve("user/1000")).resolve("bus");
        serve("rel:" + bus);
        Path py = Files.writeString(ws.resolve("connect.py"), CONNECT);
        for (boolean on : List.of(false, true)) {
            HostSockets rule = on ? new HostSockets(List.of(run), List.of()) : HostSockets.NONE;
            List<String> argv = new ArrayList<>(ChildSandbox.bubblewrapArgs(
                    s.policy(), ws, ChildSandbox.Grants.NONE, null, List.of(), false, rule));
            argv.addAll(List.of("--", PYTHON.toString(), "-I", py.toString(), bus.toString()));
            String out = ProcessRunner.probe(argv, ws, Duration.ofSeconds(30)).output();
            if (!on) {
                assertTrue(
                        out.contains("OPEN " + bus),
                        "without the rule the child reaches it, so the test means something: " + out);
            } else {
                assertNoneOpen(out, 1);
            }
        }
    }

    /**
     * AC-02: a socket bound under a temporary name and renamed into place, which the kernel's list names by the old name, in a
     * folder on the allowlist (spec 197).
     */
    @Test
    void aRenamedSocketIsCoveredToo() throws Exception {
        ChildSandbox s = seeing();
        Path o = alias("o", outside);
        serve("renamed:" + o.resolve("ctl.sock"));
        assertNoneOpen(connect(s, List.of(outside.resolve("ctl.sock").toString())), 1);
    }

    /** AC-02: the proxy socket is let through; more than the cap refuse the run. */
    @Test
    void theProxySocketIsLetThroughAndTooManyFailClosed() {
        assumeTrue(
                System.getProperty("os.name", "")
                        .toLowerCase(java.util.Locale.ROOT)
                        .contains("linux"),
                "bubblewrap: Linux only");
        Path proxy = Path.of("/srv/s/proxy.sock");
        HostSockets hs = new HostSockets(
                List.of(Path.of("/run")),
                List.of(
                        proxy,
                        Path.of("/srv/s/other.sock"),
                        Path.of("/run/user/1/bus"),
                        Path.of("/tmp/x.sock"),
                        Path.of("/tmp/ws/dev.sock")));
        List<Path> covered = hs.covered(
                List.of(Path.of("/run"), ChildSandbox.TMP), List.of(Path.of("/tmp/ws")), List.of(proxy), p -> true);
        assertEquals(
                List.of(Path.of("/srv/s/other.sock"), Path.of("/tmp/ws/dev.sock")),
                covered,
                "outside the emptied folders or bound back in, never the proxy's");
        List<Path> many = new ArrayList<>();
        for (int i = 0; i <= HostSockets.MAX_COVERED; i++) {
            many.add(Path.of("/srv/many/s" + i + ".sock"));
        }
        OperationException e = assertThrows(
                OperationException.class,
                () -> new HostSockets(List.of(), many).covered(List.of(), List.of(), List.of(), p -> true));
        assertTrue(e.getMessage().contains("runs nothing"), e.getMessage());
    }

    /**
     * Spec 197: a socket outside the folders a child's root holds needs no cover; one inside them still gets it, unless an
     * emptied folder hides it.
     */
    @Test
    void onlySocketsInTheRootAreCovered() {
        HostSockets hs = new HostSockets(
                List.of(Path.of("/run")),
                List.of(
                        Path.of("/home/u/.docker/run/docker.sock"),
                        Path.of("/home/u/.local/share/x.sock"),
                        Path.of("/var/lib/incus/unix.socket"),
                        Path.of("/home/u/ws/dev.sock"),
                        Path.of("/home/u/.local/share/hidden/y.sock")));
        List<Path> covered = hs.covered(
                List.of(Path.of("/run"), ChildSandbox.TMP, Path.of("/home/u/.local/share/hidden")),
                List.of(Path.of("/home/u/ws")),
                List.of(),
                List.of(Path.of("/usr"), Path.of("/etc"), Path.of("/home/u/.local")),
                p -> true);
        assertEquals(List.of(Path.of("/home/u/.local/share/x.sock"), Path.of("/home/u/ws/dev.sock")), covered);
        assertFalse(HostSockets.visible(Path.of("/srv/x.sock"), List.of(), List.of(), List.of(Path.of("/usr"))));
        assertTrue(HostSockets.visible(Path.of("/srv/x.sock"), List.of(), List.of(), HostSockets.EVERYWHERE));
    }

    /** The kernel's listing: paths only; unbound, abstract and relative ones are left out. */
    @Test
    void parsesTheKernelsListing() {
        String list = """
                Num       RefCount Protocol Flags    Type St Inode Path
                0000000000000000: 00000002 00000000 00010000 0001 01 22710 /run/user/1000/bus
                0000000000000000: 00000002 00000000 00000000 0002 01 13090 /run/systemd/notify
                0000000000000000: 00000003 00000000 00000000 0001 03 31204
                0000000000000000: 00000002 00000000 00010000 0001 01 17020 @/tmp/.X11-unix/X0
                0000000000000000: 00000002 00000000 00010000 0001 01 17021 relative.sock
                0000000000000000: 00000002 00000000 00010000 0001 01 17022 /home/u/a folder/with space.sock
                """;
        assertEquals(
                List.of(
                        Path.of("/home/u/a folder/with space.sock"),
                        Path.of("/run/systemd/notify"),
                        Path.of("/run/user/1000/bus")),
                HostSockets.parse(list));
    }

    /** /run always; /var/run only when it is a folder of its own rather than the link to /run. */
    @Test
    void theRuntimeFolders() {
        assumeTrue(Files.isDirectory(HostSockets.RUN), "no /run here");
        List<Path> f = HostSockets.runtimeFolders();
        assertEquals(HostSockets.RUN, f.get(0));
        assertEquals(
                !Files.isSymbolicLink(HostSockets.VAR_RUN) && Files.isDirectory(HostSockets.VAR_RUN),
                f.contains(HostSockets.VAR_RUN),
                f.toString());
    }

    /**
     * Gaps found in review of spec 194 (F-08 to F-11), closed by spec 197 (D-227): a socket outside the folders a child's
     * root is built from isn't there, whatever the host's listing says.
     */
    private static void closed(String id, String out, String what) {
        assertFalse(out.contains("OPEN "), id + ": " + what + "\n" + out);
    }

    static final String RETRY = """
            import os, socket, sys, time
            d, n = os.path.split(sys.argv[1])
            if len(sys.argv) > 3:
                open(sys.argv[3], 'w').close()
            end = time.time() + float(sys.argv[2])
            while time.time() < end:
                s = socket.socket(socket.AF_UNIX)
                try:
                    os.chdir(d)
                    s.connect(n)
                    print('OPEN ' + sys.argv[1])
                    sys.exit(0)
                except OSError:
                    time.sleep(0.2)
                finally:
                    s.close()
            print('closed ' + sys.argv[1])
            """;

    /**
     * F-08: a socket bound by a relative path, which the listing can't place, and one bound in one folder and moved to
     * another after binding, which the listing names where it was bound.
     */
    @Test
    void relativeAndMovedSocketsAreNotConnectable() throws Exception {
        ChildSandbox s = sandbox();
        Path rel = Files.createDirectories(outside.resolve("rel")).resolve("r.sock");
        Path from = Files.createDirectories(outside.resolve("from"));
        Path to = Files.createDirectories(outside.resolve("to"));
        Path o = alias("o", outside);
        serve("rel:" + rel, "stream:" + o.resolve("from/m.sock"));
        Files.move(from.resolve("m.sock"), to.resolve("m.sock"));
        String out = connect(s, List.of(rel.toString(), to.resolve("m.sock").toString()));
        closed("F-08", out, "a relative or moved socket was reachable");
        assertNoneOpen(out, 2);
    }

    /** F-09: a socket a program outside binds after the child started, outside the emptied folders. */
    @Test
    void aSocketBoundAfterTheChildStartedIsNotConnectable() throws Exception {
        ChildSandbox s = sandbox();
        Path o = alias("o", outside);
        Path py = Files.writeString(ws.resolve("retry.py"), RETRY);
        Path sh = Files.writeString(
                ws.resolve("retry.sh"),
                "#!/bin/bash\nexec " + PYTHON + " -I " + py + " " + outside.resolve("late.sock") + " 15 "
                        + ws.resolve("started") + "\n");
        Files.setPosixFilePermissions(sh, PosixFilePermissions.fromString("rwx------"));
        var child = java.util.concurrent.CompletableFuture.supplyAsync(() -> {
            try {
                return new ProcessRunner(new EventBus("s-sock"), () -> Origin.main(1), 30_000, s)
                        .run(new Executable("script", sh), List.of(), ws, Duration.ofSeconds(30), Map.of())
                        .output();
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
        // Bind only once the child is running inside the sandbox, so the socket can't be in the listing it started
        // with.
        dev.jharness.testing.Await.until(
                "the child to start",
                Duration.ofSeconds(25),
                () -> Files.exists(ws.resolve("started")) || child.isDone());
        assertTrue(Files.exists(ws.resolve("started")), "the child started");
        serve("stream:" + o.resolve("late.sock"));
        String out = child.get(30, java.util.concurrent.TimeUnit.SECONDS);
        assertTrue(out.contains("late.sock"), out);
        closed("F-09", out, "a socket bound after the child started was reachable");
    }

    /** F-10: a socket bound by a program in another network namespace, which the host's listing doesn't show. */
    @Test
    void aSocketBoundInAnotherNetworkNamespaceIsNotConnectable() throws Exception {
        ChildSandbox s = sandbox();
        Path o = alias("o", outside);
        serveIn(
                List.of(
                        ChildSandbox.BWRAP.toString(),
                        "--die-with-parent",
                        "--unshare-net",
                        "--bind",
                        "/",
                        "/",
                        "--dev",
                        "/dev",
                        "--proc",
                        "/proc"),
                "stream:" + o.resolve("ns.sock"));
        closed(
                "F-10",
                connect(s, List.of(outside.resolve("ns.sock").toString())),
                "a socket bound in another network namespace was reachable");
    }

    /**
     * Review A1 of PR #308: a trusted project's tool file can't bring a host folder into every run's root, through an
     * environment value or an argument that is one absolute path; the model's field values can't either. The user's own
     * tool file may (the third case, which shows the socket is there to reach). F-10's socket, which no listing shows.
     */
    @Test
    void aProjectsToolFileCantWidenTheRoot() throws Exception {
        sandbox();
        Path o = alias("o", outside);
        serveIn(
                List.of(
                        ChildSandbox.BWRAP.toString(),
                        "--die-with-parent",
                        "--unshare-net",
                        "--bind",
                        "/",
                        "/",
                        "--dev",
                        "/dev",
                        "--proc",
                        "/proc"),
                "stream:" + o.resolve("ns.sock"));
        String sock = outside.resolve("ns.sock").toString();
        // The socket's path is in the script, not the arguments: a user's fixed argument would bring its folder in
        // itself.
        Files.writeString(ws.resolve("probe.py"), CONNECT.replace("sys.argv[1:]", "['" + sock + "']"));
        String field =
                "\"fields\": {\"at\": {\"type\": \"string\", \"pattern\": \"/.{1,200}\", \"args\": [\"{}\"], \"description\": \"x\"}}";
        String def = """
                {"description": "probe", "executable": "python3", "proxy": "none", "env": ENV,
                 "operations": {"connect": {"args": ["-I", "probe.py", "ARG", "{at}"]}}, FIELD}
                """.replace("FIELD", field);
        String app = "{\"APP_DIR\": \"" + outside + "\"}";
        record Case(String name, ToolDefinition.Source source, String env, String arg, String at, boolean open) {}
        List<Case> cases = List.of(
                new Case("project env", ToolDefinition.Source.PROJECT, app, "-", null, false),
                new Case("project arg", ToolDefinition.Source.PROJECT, "{}", outside.toString(), null, false),
                new Case("user env", ToolDefinition.Source.USER, app, "-", null, true),
                new Case("model value", ToolDefinition.Source.USER, "{}", "-", outside.toString(), false));
        EventBus bus = new EventBus("s-a1");
        try (TestProxy net = new TestProxy(ws, bus, tmp, home)) {
            ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, net.sandbox);
            for (Case c : cases) {
                ToolDefinition d = ToolDefinition.parse(
                        "probe", def.replace("ENV", c.env()).replace("ARG", c.arg()), c.source(), "probe.json", "h");
                BuildOperations ops = new BuildOperations(
                        runner,
                        new dev.jharness.security.Workspace(ws),
                        dev.jharness.config.Timeouts.defaults(),
                        true,
                        ToolDefinitions.of(Map.of("probe", d)),
                        Map.of("probe", new Executable("python3", PYTHON)),
                        home,
                        null,
                        false);
                String req =
                        c.at() == null ? "{\"op\": \"connect\"}" : "{\"op\": \"connect\", \"at\": \"" + c.at() + "\"}";
                String out = ops.run("probe", dev.jharness.events.Json.parseObject(req))
                        .output();
                assertTrue(out.contains((c.open() ? "OPEN " : "closed ") + sock), c.name() + ": " + out);
            }
        }
    }

    /** F-11: a socket bound by a program that sees the folder at another path (another mount namespace, a bind mount). */
    @Test
    void aSocketBoundThroughAnotherMountIsNotConnectable() throws Exception {
        ChildSandbox s = sandbox();
        Path mnt = Files.createDirectories(tmp.resolve("mnt"));
        serveIn(
                List.of(
                        ChildSandbox.BWRAP.toString(),
                        "--die-with-parent",
                        "--bind",
                        "/",
                        "/",
                        "--dev",
                        "/dev",
                        "--proc",
                        "/proc",
                        "--bind",
                        outside.toString(),
                        mnt.toString()),
                "stream:" + mnt.resolve("m.sock"));
        assertTrue(HostSockets.isSocket(outside.resolve("m.sock")), "the socket is in the outside folder");
        closed(
                "F-11",
                connect(s, List.of(outside.resolve("m.sock").toString())),
                "a socket bound through another mount was reachable");
    }

    /** AC-01: the real session bus, system bus, container engines and agents, wherever this machine has them. */
    @Test
    void theMachinesOwnServiceSocketsAreNotConnectable() throws Exception {
        ChildSandbox s = sandbox();
        int uid = (Integer) Files.getAttribute(Path.of("/proc/self"), "unix:uid");
        String run = "/run/user/" + uid;
        List<String> known = List.of(
                run + "/bus",
                "/run/dbus/system_bus_socket",
                "/var/run/dbus/system_bus_socket",
                "/var/run/docker.sock",
                "/run/docker.sock",
                "/run/containerd/containerd.sock",
                "/run/podman/podman.sock",
                run + "/podman/podman.sock",
                run + "/docker.sock",
                "/run/libvirt/libvirt-sock",
                run + "/libvirt/libvirt-sock",
                "/run/snapd.socket",
                "/run/snapd-snap.socket",
                "/run/systemd/private",
                "/run/systemd/notify",
                "/run/systemd/io.systemd.Manager",
                run + "/systemd/private",
                run + "/systemd/notify",
                run + "/gnupg/S.gpg-agent",
                run + "/gnupg/S.gpg-agent.ssh",
                run + "/openssh_agent",
                run + "/keyring/ssh",
                run + "/wayland-0",
                run + "/pulse/native",
                run + "/pipewire-0",
                "/run/polkit/agent-helper.socket",
                "/run/tailscale/tailscaled.sock",
                "/var/lib/incus/unix.socket",
                "/var/lib/lxd/unix.socket",
                "/var/snap/lxd/common/lxd/unix.socket",
                System.getProperty("user.home") + "/.docker/run/docker.sock");
        List<String> present = known.stream()
                .filter(p -> {
                    try {
                        return Files.readAttributes(
                                        Path.of(p),
                                        java.nio.file.attribute.BasicFileAttributes.class,
                                        java.nio.file.LinkOption.NOFOLLOW_LINKS)
                                .isOther();
                    } catch (java.io.IOException e) {
                        return false;
                    }
                })
                .distinct()
                .toList();
        assumeTrue(!present.isEmpty(), "no service sockets on this machine");
        assertNoneOpen(connect(s, present), present.size());
    }

    /** AC-01: /run is empty but for NixOS's system links, so the next service there is gone too. */
    @Test
    void runIsEmptyButForTheSystemLinks() throws Exception {
        ChildSandbox s = sandbox();
        Path sh = ws.resolve("ls.sh");
        Files.writeString(sh, "#!/bin/bash\nls -A /run; echo END\n");
        Files.setPosixFilePermissions(sh, PosixFilePermissions.fromString("rwx------"));
        String out = new ProcessRunner(new EventBus("s-sock"), () -> Origin.main(1), 30_000, s)
                .run(new Executable("script", sh), List.of(), ws, Duration.ofSeconds(30), Map.of())
                .output();
        List<String> names = out.lines().takeWhile(l -> !l.equals("END")).toList();
        List<String> allowed =
                List.of("current-system", "booted-system", "wrappers", "opengl-driver", "opengl-driver-32", "systemd");
        for (String n : names) {
            assertTrue(allowed.contains(n), "/run shows " + n + ":\n" + out);
        }
    }

    /** AC-03: abstract names live in the network namespace, and each child has its own. */
    @Test
    void aHostAbstractSocketIsOutOfReach() throws Exception {
        ChildSandbox s = sandbox();
        String name = "jharness-test-" + Long.toHexString(System.nanoTime());
        serve("abstract:" + name);
        assertNoneOpen(connect(s, List.of("@" + name)), 1);
    }

    /**
     * AC-03: a scan of every socket a child can see (all of /, but /proc, /sys and /dev) finds none it can connect to but the
     * session's proxy socket.
     */
    @Test
    void aScanFromInsideFindsOnlyTheProxySocket() throws Exception {
        ChildSandbox s = sandbox();
        Path net = Files.createDirectories(tmp.resolve("net"));
        Path sock = net.resolve("proxy.sock");
        try (ServerSocketChannel proxy = ServerSocketChannel.open(StandardProtocolFamily.UNIX)) {
            proxy.bind(UnixDomainSocketAddress.of(sock));
            var route = new ChildSandbox.ProxyRoute(4321, sock, "jharness", "TOKEN");
            Path py = ws.resolve("scan.py");
            Files.writeString(py, """
                    import os, socket, stat
                    seen = 0
                    for root, dirs, files in os.walk('/', onerror=lambda e: None):
                        if root in ('/proc', '/sys', '/dev'):
                            dirs[:] = []
                            continue
                        for f in files + dirs:
                            p = os.path.join(root, f)
                            try:
                                if not stat.S_ISSOCK(os.lstat(p).st_mode):
                                    continue
                            except OSError:
                                continue
                            seen += 1
                            for ty in (socket.SOCK_STREAM, socket.SOCK_DGRAM, socket.SOCK_SEQPACKET):
                                c = socket.socket(socket.AF_UNIX, ty)
                                try:
                                    os.chdir(os.path.dirname(p))
                                    c.connect(os.path.basename(p))
                                    print('OPEN ' + p)
                                    break
                                except OSError:
                                    pass
                                finally:
                                    c.close()
                    print('SEEN', seen)
                    """);
            List<String> argv = new ArrayList<>(
                    ChildSandbox.bubblewrapArgs(s.policy(), ws, new ChildSandbox.Grants(List.of(), true), route));
            argv.addAll(List.of("--", PYTHON.toString(), "-I", py.toString()));
            ProcessRunner.Probe p = ProcessRunner.probe(argv, ws, Duration.ofSeconds(180));
            assertEquals(0, p.exitCode(), p.output());
            List<String> open =
                    p.output().lines().filter(l -> l.startsWith("OPEN ")).toList();
            assertEquals(List.of("OPEN " + sock), open, "only the proxy socket may be connectable:\n" + p.output());
        }
    }
}
