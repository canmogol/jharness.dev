package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 194 (D-226): a Seatbelt child may look up only the Mach services the tools need. With every lookup allowed, a child
 * could ask any user service to act for it: LaunchServices opens apps, Apple events drive them, the pasteboard hands over
 * what the user copied. The child here asks launchd for each name with {@code bootstrap_look_up}, which asks the service
 * for nothing.
 */
class MachServicesTest {

    static final Path PYTHON = Path.of("/usr/bin/python3");

    /** User services a child has no use for: each acts for the user outside the sandbox. */
    static final List<String> OUTSIDE = List.of(
            "com.apple.coreservices.launchservicesd",
            "com.apple.coreservices.appleevents",
            "com.apple.pasteboard.1",
            "com.apple.windowserver.active",
            "com.apple.SecurityServer",
            "com.apple.lsd.modifydb");

    static final String LOOKUP = """
            import ctypes, sys
            libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
            bp = ctypes.c_uint.in_dll(libc, 'bootstrap_port')
            for name in sys.argv[1:]:
                port = ctypes.c_uint(0)
                kr = libc.bootstrap_look_up(bp, name.encode(), ctypes.byref(port))
                print(('FOUND ' if kr == 0 else 'refused %d ' % kr) + name)
            """;

    @TempDir
    Path tmp;

    /** The profile names each allowed service and has no rule that allows every lookup. */
    @Test
    void theProfileAllowsOnlyTheListedLookups() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        String p = ChildSandbox.seatbeltProfile(ChildSandbox.Policy.forSession(
                ws, Files.createDirectories(tmp.resolve("t")), Files.createDirectories(tmp.resolve("h"))));
        assertFalse(p.contains("(allow mach-lookup)"), p);
        assertEquals(1, p.split("\\(allow mach-lookup", -1).length - 1, "one Mach rule: " + p);
        for (String n : MachServices.ALLOWED) {
            assertTrue(p.contains("(global-name \"" + n + "\")"), n);
        }
        for (String n : OUTSIDE) {
            assertFalse(MachServices.ALLOWED.contains(n), n);
        }
    }

    @Test
    void aChildLooksUpOnlyTheListedServices() throws Exception {
        assumeTrue(
                System.getProperty("os.name", "")
                        .toLowerCase(java.util.Locale.ROOT)
                        .contains("mac"),
                "macOS only");
        assumeTrue(Files.isExecutable(PYTHON), "needs /usr/bin/python3");
        Path ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        Path childTmp = Files.createDirectories(tmp.resolve("child-tmp")).toRealPath();
        Path home = Files.createDirectories(tmp.resolve("home")).toRealPath();
        ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(ws, childTmp, home));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        Path py = Files.writeString(ws.resolve("lookup.py"), LOOKUP);
        StringBuilder names = new StringBuilder();
        for (String n : OUTSIDE) {
            names.append(' ').append(n);
        }
        names.append(" com.apple.cfprefsd.agent com.apple.system.opendirectoryd.libinfo");
        Path sh =
                Files.writeString(ws.resolve("lookup.sh"), "#!/bin/bash\nexec " + PYTHON + " -I " + py + names + "\n");
        Files.setPosixFilePermissions(sh, PosixFilePermissions.fromString("rwx------"));
        String out = new ProcessRunner(new EventBus("s-mach"), () -> Origin.main(1), 30_000, s)
                .run(new Executable("script", sh), List.of(), ws, Duration.ofSeconds(30), Map.of())
                .output();
        for (String n : OUTSIDE) {
            assertFalse(
                    out.contains("FOUND " + n + "\n") || out.endsWith("FOUND " + n),
                    "a child looked up " + n + ":\n" + out);
            assertTrue(out.contains("refused") && out.contains(" " + n), out);
        }
        assertTrue(out.contains("FOUND com.apple.cfprefsd.agent"), "a listed service stays reachable:\n" + out);
        assertTrue(out.contains("FOUND com.apple.system.opendirectoryd.libinfo"), out);
    }
}
