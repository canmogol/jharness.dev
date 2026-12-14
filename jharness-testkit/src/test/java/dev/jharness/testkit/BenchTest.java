package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.fasterxml.jackson.databind.JsonNode;

/** Spec 158 AC-01: {@code jharness-smoke --bench N} prints N + 1 creation and run times. */
class BenchTest {

    @Test
    void printsEveryCreationAndRunTime(@TempDir Path tmp) throws Exception {
        JsonNode out = Bench.run(3, tmp);
        assertEquals("isolates", out.path("bench").asText());
        assertEquals(3, out.path("runs").asInt());
        assertEquals(4, out.path("createMs").size());
        assertEquals(4, out.path("runMs").size());
        for (JsonNode t : out.path("createMs")) {
            assertTrue(t.asDouble() > 0, out.toString());
        }
        for (JsonNode t : out.path("runMs")) {
            assertTrue(t.asDouble() > 0, out.toString());
        }
    }

    @Test
    void refusesNoRuns(@TempDir Path tmp) {
        assertThrows(IllegalArgumentException.class, () -> Bench.run(0, tmp));
    }
}
