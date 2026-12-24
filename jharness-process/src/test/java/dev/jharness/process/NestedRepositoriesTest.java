package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeFalse;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 229: how git's lists of names are read and compared; {@link GitSwitchChecksTest} has what comes of it. */
class NestedRepositoriesTest {

    @TempDir
    Path top;

    private static byte[] bytes(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }

    @Test
    void namesArriveInAnyPieces() {
        for (int size = 1; size < 12; size++) {
            List<String> got = new ArrayList<>();
            var names = new NestedRepositories.Tokens(b -> got.add(new String(b, StandardCharsets.UTF_8)));
            byte[] all = bytes("one\0caf\u00e9/two\0\0three\0");
            for (int i = 0; i < all.length; i += size) {
                names.accept(java.util.Arrays.copyOfRange(all, i, Math.min(all.length, i + size)));
            }
            assertEquals(List.of("one", "caf\u00e9/two", "", "three"), got, "pieces of " + size);
            assertTrue(names.whole());
            names.accept(bytes("half"));
            assertFalse(names.whole());
        }
    }

    @Test
    void aNameWithoutAnEndIsNotKept() {
        List<byte[]> got = new ArrayList<>();
        var names = new NestedRepositories.Tokens(got::add);
        for (int i = 0; i < 100; i++) {
            names.accept(bytes("x".repeat(8192)));
        }
        names.accept(bytes("\0next\0"));
        assertFalse(names.whole());
        assertTrue(got.isEmpty());
    }

    @Test
    void aFolderThatCantBeReadMayHoldFiles() throws Exception {
        Path f = Files.createDirectories(top.resolve("closed"));
        Files.createDirectories(top.resolve("empty"));
        var nested = new NestedRepositories();
        nested.entry(bytes("160000 " + "0".repeat(40) + " 0\tempty"));
        nested.entry(bytes("160000 " + "0".repeat(40) + " 0\tmissing"));
        nested.entry(bytes("100644 " + "0".repeat(40) + " 0\tfile"));
        nested.entry(bytes("160000 " + "0".repeat(40) + " 0\tclosed"));
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("---------"));
        try {
            assumeFalse(Files.isReadable(f), "root reads every folder");
            nested.keepThoseWithFiles(top);
        } finally {
            Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        }
        for (String name : List.of("empty", "missing", "file", "closedToo", "other/closed")) {
            nested.added(bytes(name));
            assertNull(nested.replaced(), name);
        }
        nested.added(bytes("closed/x"));
        assertEquals("closed", nested.replaced());
    }
}
