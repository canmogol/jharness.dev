package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 228: a session's temp folder goes at close, and nothing outside it with it. */
class SessionTempTest {

    private static final int MANY = 3000;

    @TempDir
    Path tmp;

    /**
     * A process of the session still writes there while the folder goes: as soon as the first files are gone it swaps the
     * folders that are left for links to one outside, whose files have the same names.
     */
    @Test
    void aFolderSwappedWhileItGoesTakesNothingOutside() throws Exception {
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        for (int i = 0; i < MANY; i++) {
            Files.writeString(outside.resolve("f" + i), "mine");
        }
        SessionTemp temp = SessionTemp.create();
        for (String d : new String[] {"a", "b", "c"}) {
            Path dir = Files.createDirectories(temp.dir().resolve("tmp").resolve(d));
            for (int i = 0; i < MANY; i++) {
                Files.writeString(dir.resolve("f" + i), "theirs");
            }
        }
        Path aside = Files.createDirectories(tmp.resolve("aside"));
        Thread swaps = Thread.ofPlatform().start(() -> {
            Path in = temp.dir().resolve("tmp");
            while (Files.exists(in, LinkOption.NOFOLLOW_LINKS)) {
                for (String d : new String[] {"a", "b", "c"}) {
                    Path dir = in.resolve(d);
                    if (Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS) && started(in)) {
                        try {
                            Files.move(dir, aside.resolve(d));
                            Files.createSymbolicLink(dir, outside);
                        } catch (IOException e) {
                            // It went meanwhile.
                        }
                    }
                }
            }
        });
        temp.close();
        swaps.interrupt();
        // Whatever the swaps left; a second close ends their loop.
        temp.close();
        swaps.join();
        try (var left = Files.list(outside)) {
            assertEquals(MANY, left.count(), "every file outside is still there");
        }
    }

    /** Whether the delete began: a folder of the three has fewer files than it was made with. */
    private static boolean started(Path in) {
        for (String d : new String[] {"a", "b", "c"}) {
            Path dir = in.resolve(d);
            if (!Files.isSymbolicLink(dir) && !(Files.exists(dir.resolve("f0")) && Files.exists(dir.resolve("f1")))) {
                return true;
            }
        }
        return false;
    }

    @Test
    void linksGoAndWhatTheyLeadToStays() throws Exception {
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        Files.writeString(outside.resolve("keep.txt"), "mine");
        SessionTemp temp = SessionTemp.create();
        Files.createSymbolicLink(temp.dir().resolve("link"), outside);
        Files.createSymbolicLink(temp.dir().resolve("file"), outside.resolve("keep.txt"));
        Path readOnly = Files.createDirectories(temp.dir().resolve("tmp/mod/pkg"));
        Files.writeString(readOnly.resolve("x.go"), "x");
        Files.setPosixFilePermissions(readOnly, PosixFilePermissions.fromString("r-xr-xr-x"));
        temp.close();
        assertFalse(Files.exists(temp.dir()), "the folder is gone, its read-only one too");
        assertEquals("mine", Files.readString(outside.resolve("keep.txt")));
    }

    @Test
    void aFolderSwappedForALinkItselfStays() throws Exception {
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        Files.writeString(outside.resolve("keep.txt"), "mine");
        SessionTemp temp = SessionTemp.create();
        Files.delete(temp.dir());
        Files.createSymbolicLink(temp.dir(), outside);
        temp.close();
        assertEquals("mine", Files.readString(outside.resolve("keep.txt")));
        Files.deleteIfExists(temp.dir());
    }
}
