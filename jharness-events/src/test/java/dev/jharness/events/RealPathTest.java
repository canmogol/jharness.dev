package dev.jharness.events;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/** Spec 230: the one form of a path that JHarness compares. */
class RealPathTest {

    @TempDir
    Path t;

    @Test
    void aFolderShownTwiceHasOneForm() throws Exception {
        Path top = t.toRealPath();
        Path dir = Files.createDirectories(top.resolve("Users/me"));
        Files.writeString(dir.resolve("f"), "x");
        try (SecondPath s = new SecondPath(top)) {
            s.show();
            Files.createSymbolicLink(dir.resolve("l"), s.of(dir).resolve("f"));
            assertEquals(dir, RealPath.of(s.of(dir)));
            assertEquals(dir.resolve("f"), RealPath.of(dir.resolve("l")));
            assertEquals(dir.resolve("no/x"), RealPath.orAbsolute(s.of(dir).resolve("no/x")));
            assertEquals(dir.resolve("no/x"), RealPath.ofExisting(s.of(dir).resolve("no/x")));
            assertEquals(dir.resolve("no/x"), RealPath.shorter(s.of(dir).resolve("no/x")));
            assertEquals(List.of(dir, s.of(dir)), RealPath.names(dir));
            assertEquals(List.of(s.of(dir)), RealPath.names(s.of(dir)));
            // Only on the volume, and the volume itself.
            Path only = Files.createDirectories(s.volume().resolve("mnt/x"));
            assertEquals(only, RealPath.of(only));
            assertEquals(only.resolve("no"), RealPath.orAbsolute(only.resolve("no")));
            assertEquals(s.volume(), RealPath.of(s.volume()));
            assertEquals(s.volume().resolve("no"), RealPath.shorter(s.volume().resolve("no")));
        }
        assertEquals(dir, RealPath.of(dir));
    }

    @Test
    @EnabledOnOs(OS.MAC)
    void onMacOsTheDataVolumesFoldersHaveTheirShortPath() throws Exception {
        Path dir = t.toRealPath();
        Path second = Path.of("/System/Volumes/Data" + dir);
        assertEquals(second, second.toRealPath(), "two paths, neither a link");
        assertEquals(dir, RealPath.of(second));
        assertEquals(dir, RealPath.of(Path.of(("/system/volumes/data" + dir))));
        assertEquals(dir.resolve("no/x"), RealPath.orAbsolute(second.resolve("no/x")));
        assertEquals(List.of(dir, second), RealPath.names(dir));
        for (String same : List.of("/Users", "/usr/local", "/private/var", "/System/Library/Caches")) {
            assertEquals(Path.of(same), RealPath.of(Path.of("/System/Volumes/Data" + same)));
        }
        // Another folder at the short path, no folder there, a link there, other volumes, the volume itself.
        for (String own : List.of("/usr", "/System", "/System/Library", "/mnt", "/home", "")) {
            Path p = Path.of("/System/Volumes/Data" + own);
            if (Files.exists(p)) {
                assertEquals(p, RealPath.of(p));
            }
        }
        for (String other : List.of("/System/Volumes/Preboot", "/System/Volumes/VM", "/System/Library")) {
            assertEquals(Path.of(other), RealPath.of(Path.of(other)));
        }
    }
}
