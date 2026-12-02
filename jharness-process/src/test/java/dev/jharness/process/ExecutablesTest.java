package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.nio.file.attribute.PosixFilePermissions;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class ExecutablesTest {

    @TempDir
    Path tmp;

    @Test
    void shellsCommandRunnersAndPathsNeverResolve() {
        for (String name : List.of("sh", "bash", "env", "sudo", "xargs", "busybox", "../git", "bin/git", "/bin/sh", "-x", "")) {
            assertThrows(IllegalArgumentException.class, () -> Executables.resolve(name, "/bin:/usr/bin", tmp), name);
        }
    }

    @Test
    void skipsWorkspaceAndRelativePathEntries() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Path planted = Files.createDirectories(ws.resolve("bin")).resolve("git");
        Files.writeString(planted, "#!/bin/sh\necho planted\n");
        Files.setPosixFilePermissions(planted, PosixFilePermissions.fromString("rwx------"));
        Path real = Executables.resolve("git", ws).orElseThrow().path();
        String path = ws.resolve("bin") + ":bin:" + real.getParent();
        Executable git = Executables.resolve("git", path, ws).orElseThrow();
        assertEquals(real, git.path());
        assertTrue(git.path().isAbsolute());
        assertTrue(Executables.resolve("git", ws.resolve("bin") + ":bin", ws).isEmpty());
    }

    @Test
    void missingToolIsEmpty() {
        assertTrue(Executables.resolve("rg", tmp.toString(), tmp).isEmpty());
        assertTrue(Executables.resolve("rg", null, tmp).isEmpty());
    }

    /** Spec 075, AC-04: the model helper is found only next to the jharness binary, after its symlinks. */
    @Test
    void theModelHelperComesOnlyFromNextToJharness() throws Exception {
        Path bin = Files.createDirectories(tmp.resolve("opt/jharness/bin"));
        Path jharness = Files.writeString(bin.resolve("jharness"), "");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        assertTrue(Executables.modelHelper(jharness, ws).isEmpty(), "no helper yet");
        Path helper = Files.writeString(bin.resolve(Executables.MODEL_HELPER), "");
        Files.setPosixFilePermissions(bin, PosixFilePermissions.fromString("rwxr-xr-x"));
        Files.setPosixFilePermissions(helper, PosixFilePermissions.fromString("rw-r--r--"));
        assertTrue(Executables.modelHelper(jharness, ws).isEmpty(), "not executable");
        Files.setPosixFilePermissions(helper, PosixFilePermissions.fromString("rwxr-xr-x"));
        Executable e = Executables.modelHelper(jharness, ws).orElseThrow();
        assertEquals(helper.toRealPath(), e.path());
        assertEquals(Executables.MODEL_HELPER, e.name());
        // A symlinked jharness (as Homebrew installs it) finds the helper next to the real file, not next to the link.
        Path links = Files.createDirectories(tmp.resolve("usr/local/bin"));
        Path link = Files.createSymbolicLink(links.resolve("jharness"), jharness);
        Files.writeString(links.resolve(Executables.MODEL_HELPER), "planted");
        assertEquals(helper.toRealPath(), Executables.modelHelper(link, ws).orElseThrow().path());
        // Others may not write to it or its folder.
        Files.setPosixFilePermissions(helper, PosixFilePermissions.fromString("rwxr-xrwx"));
        assertTrue(Executables.modelHelper(jharness, ws).isEmpty(), "writable by others");
        Files.setPosixFilePermissions(helper, PosixFilePermissions.fromString("rwxr-xr-x"));
        // Never from inside the workspace.
        Path inWs = Files.createDirectories(ws.resolve("bin"));
        Path wsJharness = Files.writeString(inWs.resolve("jharness"), "");
        Path wsHelper = Files.writeString(inWs.resolve(Executables.MODEL_HELPER), "");
        Files.setPosixFilePermissions(wsHelper, PosixFilePermissions.fromString("rwxr-xr-x"));
        Files.setPosixFilePermissions(inWs, PosixFilePermissions.fromString("rwxr-xr-x"));
        assertTrue(Executables.modelHelper(wsJharness, ws).isEmpty(), "inside the workspace");
        // On the JVM the running program is java, not jharness: no helper.
        assertTrue(Executables.modelHelper(ws).isEmpty());
        // PATH lookups never name it: it isn't a built-in tool.
        assertFalse(Executables.BUILT_IN.contains(Executables.MODEL_HELPER));
    }
}
