package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 089 AC-01, AC-02: the folders Tab offers after /mount. */
class MountChoicesTest {

    @TempDir
    Path tmp;

    Path ws;
    Path home;

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("src/app"));
        Files.createDirectories(tmp.resolve("src/lib"));
        Files.createDirectories(tmp.resolve("src/Docs"));
        Files.createDirectories(tmp.resolve("src/.git-cache"));
        Files.writeString(tmp.resolve("src/notes.txt"), "a file");
        home = Files.createDirectories(tmp.resolve("home"));
        Files.createDirectories(home.resolve("projects/one"));
        Files.createDirectories(home.resolve("pictures"));
        Files.createDirectories(home.resolve(".config"));
        Files.createDirectories(home.resolve(".jharness"));
    }

    @Test
    void nothingTypedOffersTheWorkspacesNeighbours() {
        assertEquals(
                List.of(tmp.resolve("src/Docs") + "/", tmp.resolve("src/lib") + "/", "~/", "/"),
                MountChoices.folders("", ws, home),
                "folders only, sorted, not the workspace or hidden ones");
    }

    @Test
    void theHomeFolderAndOnIntoTheChosenOne() {
        assertEquals(List.of("~/"), MountChoices.folders("~", ws, home));
        assertEquals(List.of("~/pictures/", "~/projects/"), MountChoices.folders("~/", ws, home));
        assertEquals(List.of("~/projects/"), MountChoices.folders("~/pro", ws, home));
        assertEquals(List.of("~/projects/one/"), MountChoices.folders("~/projects/", ws, home));
        assertEquals(
                List.of("~/.config/"),
                MountChoices.folders("~/.", ws, home),
                "a dot shows hidden folders, but never ~/.jharness");
    }

    @Test
    void anAbsolutePath() {
        String src = tmp.resolve("src") + "/";
        assertEquals(List.of(src + "Docs/", src + "lib/"), MountChoices.folders(src, ws, home));
        assertEquals(List.of(src + "lib/"), MountChoices.folders(src + "l", ws, home));
        assertTrue(MountChoices.folders("/", ws, home).stream().allMatch(f -> f.startsWith("/") && f.endsWith("/")));
    }

    @Test
    void otherTextAndMissingFoldersOfferNothing() {
        assertEquals(List.of(), MountChoices.folders("src", ws, home), "a relative path can't be mounted");
        assertEquals(List.of(), MountChoices.folders("--user", ws, home));
        assertEquals(List.of(), MountChoices.folders("~/nowhere/", ws, home));
        assertEquals(List.of(), MountChoices.folders(tmp.resolve("src/notes.txt") + "/", ws, home));
    }
}
