package dev.jharness.events;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 206 (D-235): the body log's redaction, file mode, links and caps. */
class BodyLogTest {

    static final String ANTHROPIC_KEY = "sk-ant-api03-Zq9w8e7r6t5y4u3i2o1p-AAAA";
    static final String OPENAI_KEY = "sk-proj-Hh7Gg6Ff5Ee4Dd3Cc2Bb1Aa0";
    /** A key with characters JSON and URLs escape. */
    static final String ODD_KEY = "k/ey+with\"quote==";

    @TempDir
    Path tmp;

    private Path file() {
        return tmp.resolve("home/.jharness/sessions/p-1234567/s-1.bodies.jsonl");
    }

    private static List<JsonNode> lines(Path f) throws Exception {
        List<JsonNode> out = new ArrayList<>();
        for (String l : Files.readAllLines(f, StandardCharsets.UTF_8)) {
            out.add(Json.parse(l));
        }
        return out;
    }

    private static String drain(InputStream in) throws Exception {
        return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    }

    @Test
    void secretHeadersAreRedactedByName() throws Exception {
        try (BodyLog log = BodyLog.at(file(), BodyLog.MAX_FILE)) {
            var ex = log.request(
                    "main",
                    "p",
                    1,
                    "POST",
                    URI.create("https://api.example/v1/messages"),
                    Map.of(
                            "x-api-key",
                            List.of(ANTHROPIC_KEY),
                            "Authorization",
                            List.of("Bearer " + OPENAI_KEY),
                            "proxy-authorization",
                            List.of("Basic dXNlcjpwYXNz"),
                            "cookie",
                            List.of("a=b"),
                            "x-goog-api-key",
                            List.of("g"),
                            "x-auth-token",
                            List.of("t"),
                            "x-client-secret",
                            List.of("s"),
                            "content-type",
                            List.of("application/json"),
                            "x-echo",
                            List.of("my key is " + ANTHROPIC_KEY)),
                    "{}",
                    List.of(ANTHROPIC_KEY, OPENAI_KEY));
            ex.received(
                    200,
                    Map.of(
                            "set-cookie",
                            List.of("sid=1"),
                            "request-id",
                            List.of("req_1"),
                            "anthropic-ratelimit-tokens-remaining",
                            List.of("9")));
            ex.ended(BodyLog.COMPLETE, null);
        }
        String text = Files.readString(file());
        assertFalse(text.contains(ANTHROPIC_KEY) || text.contains(OPENAI_KEY) || text.contains("dXNlcjpwYXNz"), text);
        var req = lines(file()).get(0).get("headers");
        for (String h : List.of(
                "x-api-key",
                "authorization",
                "proxy-authorization",
                "cookie",
                "x-goog-api-key",
                "x-auth-token",
                "x-client-secret")) {
            assertEquals(BodyLog.REDACTED, req.get(h).asText(), h);
        }
        assertEquals("application/json", req.get("content-type").asText());
        assertEquals("my key is [redacted]", req.get("x-echo").asText());
        var resp = lines(file()).get(1).get("headers");
        assertEquals(BodyLog.REDACTED, resp.get("set-cookie").asText());
        assertEquals(
                BodyLog.REDACTED,
                resp.get("anthropic-ratelimit-tokens-remaining").asText(),
                "a name holding token");
        assertEquals("req_1", resp.get("request-id").asText());
    }

    @Test
    void keysAreRedactedInBodiesStreamsAndUrlsForEveryProvider() throws Exception {
        for (String key : List.of(ANTHROPIC_KEY, OPENAI_KEY, ODD_KEY)) {
            Path f = tmp.resolve("k" + Integer.toHexString(key.hashCode()) + "/.jharness/s.bodies.jsonl");
            String escaped = Json.write(com.fasterxml.jackson.databind.node.TextNode.valueOf(key));
            String body = "{\"messages\":[{\"role\":\"user\",\"content\":" + escaped + "}],\"note\":"
                    + escaped.replace("/", "\\/") + "}";
            String stream = "event: x\ndata: {\"echo\":" + escaped + ",\"raw\":\"" + key + "\"}\n\n";
            URI url = URI.create(
                    "https://user:" + java.net.URLEncoder.encode(key, StandardCharsets.UTF_8) + "@h.example/v1/m?key="
                            + java.net.URLEncoder.encode(key, StandardCharsets.UTF_8)
                            + "&access_token=abc123&x_signature=zz&model=m&q="
                            + java.net.URLEncoder.encode(key, StandardCharsets.UTF_8));
            try (BodyLog log = BodyLog.at(f, BodyLog.MAX_FILE)) {
                var ex = log.request("sub-1", "p", 2, "POST", url, Map.of(), body, List.of(key));
                assertEquals(
                        stream, drain(ex.capture(new ByteArrayInputStream(stream.getBytes(StandardCharsets.UTF_8)))));
                ex.received(200, Map.of());
                ex.ended(BodyLog.COMPLETE, null);
            }
            String text = Files.readString(f);
            assertFalse(text.contains(key), key + ": " + text);
            assertFalse(text.contains(java.net.URLEncoder.encode(key, StandardCharsets.UTF_8)), key + ": " + text);
            assertFalse(text.contains(escaped.substring(1, escaped.length() - 1)), key + ": " + text);
            assertFalse(text.contains("abc123") || text.contains("zz&"), text);
            var req = lines(f).get(0);
            assertEquals("sub-1", req.get("agent").asText());
            assertEquals(2, req.get("attempt").asInt());
            assertEquals(
                    "https://[redacted]@h.example/v1/m?key=[redacted]&access_token=[redacted]&x_signature=[redacted]&model=m&q=[redacted]",
                    req.get("url").asText());
            assertEquals(
                    "[redacted]",
                    req.get("body").get("messages").get(0).get("content").asText(),
                    "the body stays JSON");
            assertTrue(lines(f).get(1).get("stream").asText().contains("\"raw\":\"[redacted]\""));
        }
    }

    /** Review F1 of #338: a key the model repeats arrives split across stream events; no piece of it may stay. */
    @Test
    void aKeySplitAcrossStreamEventsIsRedactedInEveryPiece() throws Exception {
        String k = ANTHROPIC_KEY;
        String o = ODD_KEY;
        int q = o.indexOf('"');
        List<String> streams = List.of(
                // Anthropic: two text deltas.
                anthropicDelta(0, "text_delta", "text", "here: " + k.substring(0, 20))
                        + anthropicDelta(0, "text_delta", "text", k.substring(20) + " done"),
                // Anthropic: three deltas, the middle one all key.
                anthropicDelta(0, "text_delta", "text", "a " + k.substring(0, 6))
                        + anthropicDelta(0, "text_delta", "text", k.substring(6, 30))
                        + anthropicDelta(0, "text_delta", "text", k.substring(30) + " b"),
                // Anthropic: thinking, and a tool's input JSON, with another block's delta between the pieces.
                anthropicDelta(1, "input_json_delta", "partial_json", "{\"k\":\"" + k.substring(0, 15))
                        + anthropicDelta(0, "thinking_delta", "thinking", "hm " + k.substring(0, 9))
                        + anthropicDelta(1, "input_json_delta", "partial_json", k.substring(15) + "\"}")
                        + anthropicDelta(0, "thinking_delta", "thinking", k.substring(9)),
                // Anthropic: split at an escape (the key's quote starts the second piece).
                anthropicDelta(0, "text_delta", "text", "x " + o.substring(0, q))
                        + anthropicDelta(0, "text_delta", "text", o.substring(q) + " y"),
                // OpenAI-compatible: content, reasoning and a tool call's arguments.
                openAiDelta("{\"content\":" + quoted(OPENAI_KEY.substring(0, 10)) + "}")
                        + openAiDelta("{\"content\":" + quoted(OPENAI_KEY.substring(10, 20)) + "}")
                        + openAiDelta("{\"content\":" + quoted(OPENAI_KEY.substring(20)) + "}"),
                openAiDelta("{\"reasoning_content\":" + quoted("r " + OPENAI_KEY.substring(0, 12)) + "}")
                        + openAiDelta("{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":"
                                + quoted(OPENAI_KEY.substring(0, 8)) + "}}]}")
                        + openAiDelta("{\"reasoning_content\":" + quoted(OPENAI_KEY.substring(12)) + "}")
                        + openAiDelta("{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":"
                                + quoted(OPENAI_KEY.substring(8)) + "}}]}"),
                // Not JSON: the data lines are joined as they come.
                "data: " + k.substring(0, 11) + "\n\ndata: " + k.substring(11) + "\n\n");
        int n = 0;
        for (String stream : streams) {
            Path f = tmp.resolve("split" + n++ + "/.jharness/s.bodies.jsonl");
            try (BodyLog log = BodyLog.at(f, BodyLog.MAX_FILE)) {
                var ex = log.request(
                        "main",
                        "p",
                        1,
                        "POST",
                        URI.create("http://localhost:1/v1"),
                        Map.of(),
                        "{}",
                        List.of(k, o, OPENAI_KEY));
                drain(ex.capture(new ByteArrayInputStream(stream.getBytes(StandardCharsets.UTF_8))));
                ex.ended(BodyLog.COMPLETE, null);
            }
            String logged = lines(f).get(1).get("stream").asText();
            for (String key : List.of(k, o, OPENAI_KEY)) {
                assertNoPieceOf(key, logged, stream);
            }
            assertTrue(logged.contains(BodyLog.REDACTED), logged);
        }
    }

    /** Review R1 of #338: the split-key pass is linear; an 8 MiB stream full of split keys takes well under the bound. */
    @Test
    void aFullStreamOfSplitKeysRedactsQuickly() throws Exception {
        String k = ANTHROPIC_KEY;
        String unit = anthropicDelta(0, "text_delta", "text", "x " + k.substring(0, 20))
                + anthropicDelta(0, "text_delta", "text", k.substring(20));
        StringBuilder b = new StringBuilder();
        while (b.length() < BodyLog.MAX_BODY) {
            b.append(unit);
        }
        String stream = b.toString();
        long t0 = System.nanoTime();
        String out = BodyLog.redactStream(stream, List.of(k));
        long ms = (System.nanoTime() - t0) / 1_000_000;
        assertFalse(out.contains(k.substring(0, 20)) || out.contains(k.substring(20)));
        // About 1 s here; the quadratic pass took 40 s. The bound leaves room for slow CI machines.
        assertTrue(ms < 10_000, "took " + ms + " ms");
    }

    /** No 4 characters of the key in a row, in the raw text or in any decoded data line. */
    private static void assertNoPieceOf(String key, String logged, String what) {
        StringBuilder decoded = new StringBuilder(logged);
        for (String line : logged.split("\n")) {
            if (line.startsWith("data: ")) {
                try {
                    strings(Json.parse(line.substring(6)), decoded);
                } catch (IllegalArgumentException e) {
                    // not JSON
                }
            }
        }
        for (int i = 0; i + BodyLog.MIN_SECRET <= key.length(); i++) {
            String piece = key.substring(i, i + BodyLog.MIN_SECRET);
            assertFalse(
                    decoded.toString().contains(piece),
                    "\"" + piece + "\" of the key survived in " + logged + " from " + what);
        }
    }

    private static void strings(JsonNode n, StringBuilder out) {
        if (n.isTextual()) {
            out.append('\n').append(n.asText());
        }
        n.forEach(c -> strings(c, out));
    }

    private static String quoted(String s) {
        return Json.write(com.fasterxml.jackson.databind.node.TextNode.valueOf(s));
    }

    private static String anthropicDelta(int index, String type, String field, String text) {
        return "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":" + index
                + ",\"delta\":{\"type\":\"" + type + "\",\"" + field + "\":" + quoted(text) + "}}\n\n";
    }

    private static String openAiDelta(String delta) {
        return "data: {\"id\":\"c\",\"choices\":[{\"index\":0,\"delta\":" + delta + "}]}\r\n\r\n";
    }

    @Test
    void theSessionsSecretsAreRedactedInEveryExchange() throws Exception {
        try (BodyLog log = BodyLog.at(file(), BodyLog.MAX_FILE)) {
            log.secrets(List.of("ghp_sessionToken1234"));
            log.request(
                            "main",
                            "p",
                            1,
                            "POST",
                            URI.create("http://localhost:1/v1"),
                            Map.of(),
                            "{\"t\":\"ghp_sessionToken1234\"}",
                            List.of())
                    .ended(BodyLog.ERROR, "boom ghp_sessionToken1234");
        }
        String text = Files.readString(file());
        assertFalse(text.contains("ghp_sessionToken1234"), text);
        assertEquals("boom [redacted]", lines(file()).get(1).get("reason").asText());
    }

    @Test
    void aKeyCutByTheCaptureLeavesNothingOfItself() throws Exception {
        String key = "sk-" + "Q".repeat(197);
        String unit = key + "x";
        int captured = (int) (BodyLog.MAX_BODY + BodyLog.SLACK);
        // Pad so the capture ends 50 characters into a key.
        int pad = (unit.length() - captured % unit.length() + 50) % unit.length();
        StringBuilder b = new StringBuilder("p".repeat(pad));
        while (b.length() < captured + 10_000) {
            b.append(unit);
        }
        assertEquals('Q', b.charAt(captured - 1));
        try (BodyLog log = BodyLog.at(file(), BodyLog.MAX_FILE)) {
            var ex = log.request(
                    "main", "p", 1, "POST", URI.create("http://localhost:1/v1"), Map.of(), "{}", List.of(key));
            drain(ex.capture(new ByteArrayInputStream(b.toString().getBytes(StandardCharsets.UTF_8))));
            ex.ended(BodyLog.COMPLETE, null);
        }
        var resp = lines(file()).get(1);
        assertTrue(resp.get("truncated").asBoolean());
        assertEquals(b.length(), resp.get("size").asLong());
        String stream = resp.get("stream").asText();
        assertFalse(stream.contains("sk-QQ"), "a key's start was left at the cut");
        assertTrue(stream.endsWith("[redacted]x"), stream.substring(stream.length() - 40));
    }

    @Test
    void shortSecretValuesStayButTheirHeadersDont() throws Exception {
        try (BodyLog log = BodyLog.at(file(), BodyLog.MAX_FILE)) {
            log.request(
                    "main",
                    "p",
                    1,
                    "POST",
                    URI.create("http://localhost:1/v1"),
                    Map.of("authorization", List.of("Bearer abc")),
                    "{\"text\":\"abc\"}",
                    List.of("abc"));
        }
        var req = lines(file()).get(0);
        assertEquals(BodyLog.REDACTED, req.get("headers").get("authorization").asText());
        assertEquals("abc", req.get("body").get("text").asText(), "a 3-character value would mask every match");
    }

    @Test
    void theFileIsMadeOwnerOnlyInItsPrivateFolders() throws Exception {
        org.junit.jupiter.api.Assumptions.assumeTrue(java.nio.file.FileSystems.getDefault()
                .supportedFileAttributeViews()
                .contains("posix"));
        Path home = tmp.resolve("home");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        try (BodyLog log = BodyLog.open(home, ws, "s-2026-12-20T100000Z-abcd")) {
            assertFalse(log.exists(), "nothing is made until a body is logged");
            log.request("main", "p", 1, "GET", URI.create("http://localhost:1/v1/models"), Map.of(), null, List.of());
            assertEquals(
                    SessionLog.pathFor(home, ws, "s-2026-12-20T100000Z-abcd")
                            .resolveSibling("s-2026-12-20T100000Z-abcd.bodies.jsonl"),
                    log.path());
            assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(log.path())));
            assertEquals(
                    "rwx------",
                    PosixFilePermissions.toString(
                            Files.getPosixFilePermissions(log.path().getParent())));
            assertEquals(
                    "rwx------",
                    PosixFilePermissions.toString(Files.getPosixFilePermissions(home.resolve(".jharness"))));
        }
    }

    @Test
    void aPlantedLinkIsNeverFollowed() throws Exception {
        Path f = file();
        Files.createDirectories(f.getParent());
        Path target = tmp.resolve("elsewhere.txt");
        Files.writeString(target, "theirs\n");
        Files.createSymbolicLink(f, target);
        List<String> notices = new CopyOnWriteArrayList<>();
        try (BodyLog log = BodyLog.at(f, BodyLog.MAX_FILE)) {
            log.onNotice(notices::add);
            var ex = log.request(
                    "main", "p", 1, "POST", URI.create("http://localhost:1/v1"), Map.of(), "{\"secret\":1}", List.of());
            assertNull(ex.id(), "nothing logged through a link");
            log.request("main", "p", 2, "POST", URI.create("http://localhost:1/v1"), Map.of(), "{}", List.of());
        }
        assertEquals("theirs\n", Files.readString(target));
        assertEquals(1, notices.size(), "said once: " + notices);
        assertTrue(notices.getFirst().startsWith("cannot write the model body log " + f), notices.getFirst());

        // A dangling link: O_EXCL refuses it, so nothing is made where it points.
        Path g = tmp.resolve("g/.jharness/s.bodies.jsonl");
        Files.createDirectories(g.getParent());
        Path missing = tmp.resolve("made-by-us.txt");
        Files.createSymbolicLink(g, missing);
        try (BodyLog log = BodyLog.at(g, BodyLog.MAX_FILE)) {
            assertNull(
                    log.request("main", "p", 1, "POST", URI.create("http://localhost:1/v1"), Map.of(), "{}", List.of())
                            .id());
        }
        assertFalse(Files.exists(missing, LinkOption.NOFOLLOW_LINKS));
    }

    @Test
    void anExistingFileOthersCanReadIsRefused() throws Exception {
        org.junit.jupiter.api.Assumptions.assumeTrue(java.nio.file.FileSystems.getDefault()
                .supportedFileAttributeViews()
                .contains("posix"));
        Path f = file();
        Files.createDirectories(f.getParent());
        Files.writeString(f, "");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-r--r--"));
        List<String> notices = new CopyOnWriteArrayList<>();
        try (BodyLog log = BodyLog.at(f, BodyLog.MAX_FILE)) {
            log.onNotice(notices::add);
            assertNull(
                    log.request("main", "p", 1, "POST", URI.create("http://localhost:1/v1"), Map.of(), "{}", List.of())
                            .id());
        }
        assertEquals(0, Files.size(f));
        assertTrue(notices.getFirst().contains("others may read it"), notices.toString());
    }

    @Test
    void aResumedSessionAppendsAfterATornLine() throws Exception {
        Path f = file();
        Files.createDirectories(f.getParent());
        Files.writeString(
                f,
                "{\"kind\":\"request\",\"id\":\"old-1\"}\n{\"kind\":\"resp",
                java.nio.file.StandardOpenOption.CREATE);
        if (java.nio.file.FileSystems.getDefault().supportedFileAttributeViews().contains("posix")) {
            Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-------"));
        }
        try (BodyLog log = BodyLog.at(f, BodyLog.MAX_FILE)) {
            assertNotNull(
                    log.request("main", "p", 1, "POST", URI.create("http://localhost:1/v1"), Map.of(), "{}", List.of())
                            .id());
        }
        List<String> l = Files.readAllLines(f);
        assertEquals(3, l.size());
        assertEquals("request", Json.parse(l.get(2)).get("kind").asText());
    }

    @Test
    void aBodyOverTheCapIsCutAndSaysItsSize() throws Exception {
        String big = "{\"t\":\"" + "a".repeat((int) BodyLog.MAX_BODY) + "\"}";
        try (BodyLog log = BodyLog.at(file(), BodyLog.MAX_FILE)) {
            var ex = log.request("main", "p", 1, "POST", URI.create("http://localhost:1/v1"), Map.of(), big, List.of());
            drain(ex.capture(new ByteArrayInputStream(big.getBytes(StandardCharsets.UTF_8))));
            ex.ended(BodyLog.COMPLETE, null);
        }
        var req = lines(file()).get(0);
        assertTrue(req.get("truncated").asBoolean());
        assertEquals(big.length(), req.get("size").asLong());
        assertEquals(BodyLog.MAX_BODY, req.get("body").asText().length());
        var resp = lines(file()).get(1);
        assertTrue(resp.get("truncated").asBoolean());
        assertEquals(big.length(), resp.get("size").asLong());
        assertEquals(BodyLog.MAX_BODY, resp.get("stream").asText().length());
    }

    @Test
    void theFileStopsAtItsCapWithOneNotice() throws Exception {
        List<String> notices = new CopyOnWriteArrayList<>();
        try (BodyLog log = BodyLog.at(file(), 4096)) {
            log.onNotice(notices::add);
            int logged = 0;
            for (int i = 0; i < 40; i++) {
                if (log.request(
                                        "main",
                                        "p",
                                        1,
                                        "POST",
                                        URI.create("http://localhost:1/v1"),
                                        Map.of(),
                                        "{\"t\":\"" + "x".repeat(200) + "\"}",
                                        List.of())
                                .id()
                        != null) {
                    logged++;
                }
            }
            assertTrue(logged > 3 && logged < 40, "" + logged);
        }
        List<JsonNode> l = lines(file());
        assertEquals("notice", l.getLast().get("kind").asText());
        assertEquals(
                "the model body log reached 4096 bytes; later bodies aren't logged",
                l.getLast().get("notice").asText());
        assertEquals(
                1,
                l.stream().filter(n -> n.get("kind").asText().equals("notice")).count());
        assertEquals(1, notices.size());
        assertTrue(Files.size(file()) <= 4096 + 200);
    }

    @Test
    void theCapsAreTheSpecs() {
        assertEquals(256L * 1024 * 1024, BodyLog.MAX_FILE);
        assertEquals(8L * 1024 * 1024, BodyLog.MAX_BODY);
    }

    @Test
    void aFolderThatCantBeMadeIsSaidOnceAndTheCallerGoesOn() throws Exception {
        Path blocker = Files.writeString(tmp.resolve("home"), "a file where a folder goes");
        List<String> notices = new CopyOnWriteArrayList<>();
        try (BodyLog log = BodyLog.at(blocker.resolve(".jharness/s.bodies.jsonl"), BodyLog.MAX_FILE)) {
            log.onNotice(notices::add);
            for (int i = 0; i < 3; i++) {
                var ex = log.request(
                        "main", "p", 1, "POST", URI.create("http://localhost:1/v1"), Map.of(), "{}", List.of());
                assertNull(ex.id());
                ex.ended(BodyLog.COMPLETE, null);
                assertEquals(
                        "abc", drain(ex.capture(new ByteArrayInputStream("abc".getBytes(StandardCharsets.UTF_8)))));
            }
        }
        assertEquals(1, notices.size(), notices.toString());
    }

    @Test
    void anInterruptedCallerStillGetsItsLineWrittenAndKeepsTheInterrupt() throws Exception {
        try (BodyLog log = BodyLog.at(file(), BodyLog.MAX_FILE)) {
            Thread.currentThread().interrupt();
            var ex =
                    log.request("main", "p", 1, "POST", URI.create("http://localhost:1/v1"), Map.of(), "{}", List.of());
            assertTrue(Thread.interrupted(), "the interrupt is kept");
            assertNotNull(ex.id());
            ex.ended(BodyLog.CANCELLED, "interrupted");
            assertNotNull(
                    log.request("main", "p", 2, "POST", URI.create("http://localhost:1/v1"), Map.of(), "{}", List.of())
                            .id(),
                    "the interrupt didn't close the file");
        }
        List<JsonNode> l = lines(file());
        assertEquals(3, l.size());
        assertEquals("cancelled", l.get(1).get("end").asText());
        assertEquals("interrupted", l.get(1).get("reason").asText());
    }

    @Test
    void aResponseLineIsWrittenOnce() throws Exception {
        try (BodyLog log = BodyLog.at(file(), BodyLog.MAX_FILE)) {
            var ex =
                    log.request("main", "p", 1, "POST", URI.create("http://localhost:1/v1"), Map.of(), "{}", List.of());
            ex.ended(BodyLog.ERROR, "first");
            ex.ended(BodyLog.COMPLETE, null);
        }
        List<JsonNode> l = lines(file());
        assertEquals(2, l.size());
        assertEquals(l.get(0).get("id"), l.get(1).get("id"));
        assertTrue(l.get(1).get("status").isNull(), "no response came");
    }

    @Test
    void besideNamesTheBodyLogOfASessionLog() {
        assertEquals(Path.of("/x/s-1.bodies.jsonl"), BodyLog.beside(Path.of("/x/s-1.jsonl")));
    }
}
