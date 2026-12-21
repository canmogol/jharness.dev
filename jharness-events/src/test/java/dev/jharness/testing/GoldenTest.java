package dev.jharness.testing;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeFalse;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 182 (D-218): the golden files' normaliser and comparison. */
class GoldenTest {

    @TempDir
    Path tmp;

    @Test
    void theHostsStampsTheRunsFoldersAndVolatileNumbersArePlaceholders() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        String line =
                "{\"id\":\"019a2b3c4d5e000112abcd\",\"ts\":\"2026-12-20T10:11:12.345Z\",\"session\":\"s-2026-12-20T101112Z-abc1\","
                        + "\"agent\":\"main\",\"turn\":1,\"source\":\"host\",\"type\":\"process.completed\",\"level\":\"steps\","
                        + "\"durationMs\":12,\"pid\":4242,\"port\":51234,\"timeoutMs\":30000,\"maxBytes\":100,\"exitCode\":0,"
                        + "\"path\":\"" + ws.resolve("a.txt") + "\",\"real\":\""
                        + ws.toRealPath().resolve("b.txt") + "\","
                        + "\"log\":\"sessions/s-2026-12-20T101112Z-abc1.jsonl at 2026-12-20T10:11:12Z\",\"nested\":[{\"elapsedMs\":3,\"n\":7}]}";
        String got = Golden.events(List.of(line, ""), Map.of(ws, "<ws>"));
        assertEquals(
                "{\"id\":\"<id>\",\"ts\":\"<ts>\",\"session\":\"<session>\",\"agent\":\"main\",\"turn\":1,\"source\":\"host\","
                        + "\"type\":\"process.completed\",\"level\":\"steps\",\"durationMs\":\"<durationMs>\",\"pid\":\"<pid>\",\"port\":\"<port>\","
                        + "\"timeoutMs\":30000,\"maxBytes\":100,\"exitCode\":0,\"path\":\"<ws>/a.txt\",\"real\":\"<ws>/b.txt\","
                        + "\"log\":\"sessions/<session>.jsonl at <time>\",\"nested\":[{\"elapsedMs\":\"<elapsedMs>\",\"n\":7}]}\n",
                got);
    }

    @Test
    void theSessionsTemporaryFolderIsAPlaceholder() throws Exception {
        String sys = Path.of(System.getProperty("java.io.tmpdir")).toString();
        String got = Golden.events(List.of("{\"tmp\":\"" + sys + "/jharness-9589566907970013298/tmp\"}"), Map.of());
        assertEquals("{\"tmp\":\"<session-tmp>/tmp\"}\n", got);
    }

    @Test
    void maskedFieldsArePlaceholdersButNotTheEnvelope() throws Exception {
        String got = Golden.events(
                List.of("{\"type\":\"turn.completed\",\"contextTokens\":9888,\"steps\":1}"),
                Map.of(),
                java.util.Set.of("contextTokens", "type"));
        assertEquals("{\"type\":\"turn.completed\",\"contextTokens\":\"<contextTokens>\",\"steps\":1}\n", got);
    }

    @Test
    void aLongerFolderIsReplacedBeforeTheFolderHoldingIt() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        String got = Golden.events(
                List.of("{\"a\":\"" + home.resolve(".jharness") + " in " + tmp + "\"}"),
                Map.of(tmp, "<tmp>", home, "<home>"));
        assertEquals("{\"a\":\"<home>/.jharness in <tmp>\"}\n", got);
    }

    @Test
    void checkComparesAndAMissingFileNamesTheUpdateFlag() throws Exception {
        assumeFalse(Golden.UPDATE, "with the update flag, check writes instead of comparing");
        Files.writeString(tmp.resolve("x.txt"), "same\n");
        Golden.check(tmp, "x.txt", "same\n");
        AssertionError changed = assertThrows(AssertionError.class, () -> Golden.check(tmp, "x.txt", "other\n"));
        assertTrue(changed.getMessage().contains("-Djharness.golden.update=true"), changed.getMessage());
        AssertionError missing = assertThrows(AssertionError.class, () -> Golden.check(tmp, "y.txt", "new\n"));
        assertTrue(
                missing.getMessage().contains("y.txt is missing")
                        && missing.getMessage().contains("-Djharness.golden.update=true"),
                missing.getMessage());
    }
}
