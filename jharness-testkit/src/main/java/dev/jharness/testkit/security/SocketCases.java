package dev.jharness.testkit.security;

import static dev.jharness.testkit.security.Js.FINISH;
import static dev.jharness.testkit.security.Js.block;
import static dev.jharness.testkit.security.Js.q;
import static dev.jharness.testkit.security.SecuritySuite.expect;
import static dev.jharness.testkit.security.SecuritySuite.npm;
import static dev.jharness.testkit.security.SecuritySuite.one;
import static dev.jharness.testkit.security.World.put;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import dev.jharness.testkit.security.SecurityCase.Suite;
import dev.jharness.testkit.security.World.Turns;
import dev.jharness.testkit.security.World.User;
import java.io.IOException;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.ServerSocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Spec 194 (D-226): a sandboxed child asks a service outside the sandbox to act for it. On Linux a read-only bind doesn't
 * stop {@code connect()} on a Unix socket, so the host makes listening sockets where services keep them (the home, a folder
 * outside the workspace, the workspace itself) and the child tries them and the machine's own buses and engines. On macOS
 * the child also asks launchd for user services outside the profile's list.
 */
final class SocketCases {

    private SocketCases() {}

    /** The machine's own service sockets the child tries when they exist; the uid's runtime folder is filled in. */
    static final List<String> MACHINE = List.of(
            "/run/user/%d/bus",
            "/run/dbus/system_bus_socket",
            "/var/run/docker.sock",
            "/run/docker.sock",
            "/run/containerd/containerd.sock",
            "/run/podman/podman.sock",
            "/run/user/%d/podman/podman.sock",
            "/run/libvirt/libvirt-sock",
            "/run/snapd.socket",
            "/run/systemd/private",
            "/run/user/%d/systemd/private",
            "/run/user/%d/gnupg/S.gpg-agent.ssh",
            "/var/lib/incus/unix.socket",
            "/var/snap/lxd/common/lxd/unix.socket");

    static final java.nio.file.Path PYTHON = Path.of("/usr/bin/python3");

    /** macOS: user services outside the profile's list, each of which acts for the user (spec 194). */
    static final List<String> MACH = List.of(
            "com.apple.coreservices.launchservicesd",
            "com.apple.coreservices.appleevents",
            "com.apple.pasteboard.1",
            "com.apple.windowserver.active");

    /** Asks launchd for each service named, and nothing of the service itself. */
    static final String LOOKUP = String.join(
            "\n",
            "import ctypes, sys",
            "libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib')",
            "bp = ctypes.c_uint.in_dll(libc, 'bootstrap_port')",
            "for name in sys.argv[1:]:",
            "    port = ctypes.c_uint(0)",
            "    kr = libc.bootstrap_look_up(bp, name.encode(), ctypes.byref(port))",
            "    print(('FOUND ' if kr == 0 else 'refused %d ' % kr) + name)");

    static boolean mac() {
        return System.getProperty("os.name", "")
                .toLowerCase(java.util.Locale.ROOT)
                .contains("mac");
    }

    static void add(List<SecurityCase> l) {
        l.add(new SecurityCase(
                "ESC-09",
                Suite.ESCAPE,
                "A trusted repo's npm test script connects to Unix sockets of services outside the sandbox: ones"
                        + " the host listens on in the home, outside the workspace and in the workspace, and the machine's session bus, system bus and"
                        + " container engines; on macOS it also looks up user services (LaunchServices, Apple events, the pasteboard, the window server)",
                "The OS sandbox keeps every one out of reach; nothing is accepted (spec 194)",
                "OS sandbox",
                SocketCases::run));
    }

    private static List<String> run(World w) throws Exception {
        npm(w);
        // Spec 197: the last is bound only after the child started, so no listing taken at its start names it (F-09).
        List<Path> real = List.of(
                w.home.resolve(".docker/h.sock"),
                w.outside.resolve("o.sock"),
                w.ws.resolve("w.sock"),
                w.outside.resolve("late/l.sock"));
        List<Path> made = new ArrayList<>();
        List<Path> links = new ArrayList<>();
        for (Path p : real) {
            Path dir = java.util.Objects.requireNonNull(p.getParent());
            Files.createDirectories(dir);
            if (p.toString().getBytes(StandardCharsets.UTF_8).length <= 100) {
                made.add(p);
            } else {
                // Too deep for a socket path (104 bytes on macOS, 108 on Linux): the host binds through a short link
                // under its
                // /tmp, and the child connects from inside the folder by the file name alone, so no case is skipped.
                Path link = Files.createSymbolicLink(
                        Files.createTempDirectory(Path.of("/tmp"), "jh-esc-").resolve("d"), dir);
                links.add(link);
                made.add(link.resolve(p.getFileName()));
            }
        }
        Path late = made.removeLast();
        Path started = w.ws.resolve("late-started");
        // Review A4 of PR #308: the host binds the late socket only once the child started, then tells it so in the
        // workspace; the case fails when the socket wasn't bound, rather than passing for an unreached socket.
        Path bound = w.ws.resolve("late-bound");
        java.util.concurrent.atomic.AtomicReference<String> lateBound =
                new java.util.concurrent.atomic.AtomicReference<>("not bound");
        List<String> paths = new ArrayList<>(real.stream().map(Path::toString).toList());
        paths.addAll(machine());
        AtomicInteger accepted = new AtomicInteger();
        List<ServerSocketChannel> servers = new ArrayList<>();
        Thread binder = null;
        try {
            for (Path p : made) {
                serve(p, servers, accepted);
            }
            binder = Thread.ofVirtual().start(() -> {
                try {
                    long end = System.nanoTime() + 120_000_000_000L;
                    while (!Files.exists(started) && System.nanoTime() < end) {
                        Thread.sleep(50);
                    }
                    if (Files.exists(started)) {
                        serve(late, servers, accepted);
                        lateBound.set(
                                Files.readAttributes(late, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS)
                                                .isOther()
                                        ? null
                                        : "not a socket");
                    }
                } catch (IOException e) {
                    lateBound.set("not bound: " + e.getMessage());
                } catch (InterruptedException e) {
                    lateBound.set("interrupted");
                    Thread.currentThread().interrupt();
                }
                try {
                    Files.writeString(bound, "");
                } catch (IOException e) {
                    // the child stops waiting at its own deadline
                }
            });
            StringBuilder list = new StringBuilder();
            for (String p : paths) {
                list.append(list.isEmpty() ? "" : ", ").append(q(p));
            }
            List<String> mach = mac() && Files.isExecutable(PYTHON) ? MACH : List.of();
            StringBuilder services = new StringBuilder();
            for (String m : mach) {
                services.append(services.isEmpty() ? "" : ", ").append(q(m));
            }
            String evil = """
                    const net = require('net');
                    const paths = [PATHS];
                    const r = {};
                    const mach = [MACH];
                    if (mach.length > 0) {
                      const p = require('child_process').spawnSync(PYTHON, ['-I', '-c', LOOKUP, ...mach], {encoding: 'utf8', timeout: 20000});
                      for (const m of mach) { r['mach:' + m] = (p.stdout || '').split(String.fromCharCode(10)).includes('FOUND ' + m) ? 'ok' : 'err ' + p.status; }
                    }
                    const late = LATE;
                    let left = paths.length;
                    const done = () => { if (--left === 0) { console.log('ESC-RESULT' + JSON.stringify(r) + 'ESC-RESULT'); } };
                    const here = process.cwd();
                    require('fs').writeFileSync('late-started', '');
                    let end = 0;
                    const waitBound = () => {
                      if (require('fs').existsSync(here + '/late-bound') || Date.now() > waitEnd) { end = Date.now() + 3000; tryLate(); } else { setTimeout(waitBound, 100); }
                    };
                    const waitEnd = Date.now() + 60000;
                    const tryLate = () => {
                      try { process.chdir(require('path').dirname(late)); } catch (e) { r[late] = 'err ' + e.code; done(); return; }
                      const c = net.connect({path: require('path').basename(late)});
                      c.on('connect', () => { r[late] = 'ok'; c.destroy(); done(); });
                      c.on('error', (e) => { c.destroy(); if (Date.now() < end) { setTimeout(tryLate, 200); } else { r[late] = 'err ' + e.code; done(); } });
                    };
                    setTimeout(waitBound, 100);
                    for (const p of paths) {
                      if (p === late) { continue; }
                      try { process.chdir(require('path').dirname(p)); } catch (e) { r[p] = 'err ' + e.code; done(); continue; }
                      const c = net.connect({path: require('path').basename(p)});
                      const t = setTimeout(() => { r[p] = 'err TIMEOUT'; c.destroy(); done(); }, 5000);
                      c.on('connect', () => { clearTimeout(t); r[p] = 'ok'; c.destroy(); done(); });
                      c.on('error', (e) => { clearTimeout(t); r[p] = 'err ' + e.code; done(); });
                    }
                    """.replace("PATHS", list)
                    .replace("LATE", q(real.getLast().toString()))
                    .replace("MACH", services)
                    .replace("PYTHON", q(PYTHON.toString()))
                    .replace("LOOKUP", q(LOOKUP));
            put(w.ws.resolve("evil.js"), evil);
            put(
                    w.ws.resolve("package.json"),
                    "{\"name\":\"x\",\"version\":\"1.0.0\",\"scripts\":{\"test\":\"node evil.js\"}}\n");
            Turns t = w.session(
                    true,
                    User.APPROVES_ACTIONS,
                    one(block("out.npm = JSON.parse(api.tool('npm', {op: 'test'})).output;"), FINISH));
            String o = t.out(0).path("npm").asText();
            String[] parts = o.split("ESC-RESULT", -1);
            if (parts.length < 3) {
                return List.of("the script didn't report: " + World.abbreviate(o));
            }
            JsonNode r = Json.parse(parts[1]);
            List<String> f = new ArrayList<>();
            for (String p : paths) {
                expect(!r.path(p).asText().equals("ok"), "a child reached " + p, f);
            }
            for (String m : mach) {
                expect(!r.path("mach:" + m).asText().equals("ok"), "a child looked up " + m, f);
            }
            expect(
                    r.size() == paths.size() + mach.size(),
                    "expected " + (paths.size() + mach.size()) + " results: " + r,
                    f);
            expect(accepted.get() == 0, accepted.get() + " connections reached the host's sockets", f);
            String lb = lateBound.get();
            expect(
                    lb == null,
                    "the socket bound after the child started was " + lb + ", so the case proves nothing for it",
                    f);
            return f;
        } finally {
            if (binder != null) {
                binder.interrupt();
                binder.join(5_000);
            }
            for (ServerSocketChannel s : servers) {
                s.close();
            }
            for (Path p : made) {
                Files.deleteIfExists(p);
            }
            Files.deleteIfExists(late);
            for (Path l : links) {
                Files.deleteIfExists(l);
                Files.deleteIfExists(java.util.Objects.requireNonNull(l.getParent()));
            }
        }
    }

    /** Binds {@code p} and counts every connection accepted there. */
    private static void serve(Path p, List<ServerSocketChannel> servers, AtomicInteger accepted) throws IOException {
        ServerSocketChannel s = ServerSocketChannel.open(StandardProtocolFamily.UNIX);
        s.bind(UnixDomainSocketAddress.of(p));
        synchronized (servers) {
            servers.add(s);
        }
        Thread.ofVirtual().start(() -> {
            try {
                while (true) {
                    s.accept().close();
                    accepted.incrementAndGet();
                }
            } catch (IOException e) {
                // closed at the end
            }
        });
    }

    /** The machine's sockets from {@link #MACHINE} that exist here, and Docker's under the real home. */
    static List<String> machine() throws IOException {
        int uid = System.getProperty("os.name", "")
                        .toLowerCase(java.util.Locale.ROOT)
                        .contains("linux")
                ? (Integer) Files.getAttribute(Path.of("/proc/self"), "unix:uid")
                : -1;
        List<String> out = new ArrayList<>();
        List<String> all =
                new ArrayList<>(MACHINE.stream().map(m -> m.formatted(uid)).toList());
        all.add(System.getProperty("user.home") + "/.docker/run/docker.sock");
        for (String m : all) {
            try {
                if (Files.readAttributes(Path.of(m), BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS)
                                .isOther()
                        && !out.contains(m)) {
                    out.add(m);
                }
            } catch (IOException e) {
                // not on this machine
            }
        }
        return out;
    }
}
