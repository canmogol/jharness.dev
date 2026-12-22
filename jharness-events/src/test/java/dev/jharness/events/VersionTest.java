package dev.jharness.events;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;

/** Spec 062: the version comes from the root pom, through the filtered version.properties. */
class VersionTest {

    @Test
    void theVersionIsTheRootPoms() throws Exception {
        String root = Files.readString(Path.of("..", "pom.xml"));
        String expected = root.replaceAll("(?s).*<jharness\\.version>([^<]+)</jharness\\.version>.*", "$1");
        assertEquals(expected, Version.CURRENT);
        assertTrue(Version.CURRENT.matches("[0-9]+\\.[0-9]+\\.[0-9]+(-SNAPSHOT)?"), Version.CURRENT);
    }

    /** At any other version Maven would want a pin for the modules themselves, and no build would pass. */
    @Test
    void theModulesStaySnapshotsOfIt() throws Exception {
        String pom = Files.readString(Path.of("pom.xml"));
        String parent = pom.substring(pom.indexOf("<parent>"), pom.indexOf("</parent>"));
        String modules = parent.replaceAll("(?s).*<version>([^<]+)</version>.*", "$1");
        assertEquals(Version.CURRENT.replace("-SNAPSHOT", "") + "-SNAPSHOT", modules);
    }
}
