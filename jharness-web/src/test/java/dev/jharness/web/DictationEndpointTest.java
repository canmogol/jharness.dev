package dev.jharness.web;

import static org.junit.jupiter.api.Assertions.*;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/**
 * Spec 145: the control link's dictation endpoints. Only the control token, the viewer's Origin and the right body type
 * reach the session; chunks are capped; the session's refusals keep their status; the page may use the microphone for
 * its own origin only.
 */
class DictationEndpointTest {

    SessionViewer viewer;
    final HttpClient http = HttpClient.newBuilder()
            .proxy(HttpClient.Builder.NO_PROXY)
            .connectTimeout(Duration.ofSeconds(5))
            .build();
    final List<String> calls = new ArrayList<>();

    final Control control = new Control() {
        @Override
        public String state() {
            return "{}";
        }

        @Override
        public String send(String text) {
            return "Sent.";
        }

        @Override
        public String stop() {
            return "Stopping.";
        }

        @Override
        public String answer(long id, String choice) {
            return "Answered.";
        }

        @Override
        public String mode(String mode) {
            return "ok";
        }

        @Override
        public String dictation(String op, String id, String reason) {
            calls.add(op + " " + id + " " + reason);
            if (op.equals("start")
                    && !calls.isEmpty()
                    && calls.stream().filter(c -> c.startsWith("start")).count() > 1) {
                throw new Refused(409, "Another recording is on.");
            }
            return "{\"ok\":true,\"id\":\"abc\"}";
        }

        @Override
        public String dictationChunk(String id, long seq, byte[] pcm) {
            if (!id.equals("abc")) {
                throw new Refused(404, "This recording is unknown or has ended.");
            }
            calls.add("chunk " + id + " " + seq + " " + pcm.length);
            return "{\"ok\":true,\"final\":\"\",\"draft\":\"hello\"}";
        }
    };

    @AfterEach
    void tearDown() {
        if (viewer != null) {
            viewer.close();
        }
    }

    private HttpResponse<String> post(String path, String token, String origin, String type, byte[] body)
            throws Exception {
        var b = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + viewer.port() + path))
                .timeout(Duration.ofSeconds(5))
                .POST(HttpRequest.BodyPublishers.ofByteArray(body));
        if (token != null) {
            b.header("X-JHarness-Token", token);
        }
        if (origin != null) {
            b.header("Origin", origin);
        }
        if (type != null) {
            b.header("Content-Type", type);
        }
        return http.send(b.build(), HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> json(String body) throws Exception {
        return post(
                "/control/dictation",
                viewer.controlToken(),
                origin(),
                "application/json",
                body.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    private String origin() {
        return "http://127.0.0.1:" + viewer.port();
    }

    /** AC-06: start, chunks and stop go through with the control token; the answers are the session's JSON. */
    @Test
    void theControlLinkDictates() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0, control);
        var started = json("{\"op\":\"start\"}");
        assertEquals(200, started.statusCode(), started.body());
        assertEquals("{\"ok\":true,\"id\":\"abc\"}", started.body());
        var chunk = post(
                "/control/dictation/chunk?id=abc&seq=0",
                viewer.controlToken(),
                origin(),
                "application/octet-stream",
                new byte[32_000]);
        assertEquals(200, chunk.statusCode(), chunk.body());
        assertTrue(chunk.body().contains("\"draft\":\"hello\""));
        assertEquals(200, json("{\"op\":\"stop\",\"id\":\"abc\"}").statusCode());
        assertEquals(
                200,
                json("{\"op\":\"cancel\",\"id\":\"abc\",\"reason\":\"no-permission\"}")
                        .statusCode());
        assertEquals(
                List.of("start null null", "chunk abc 0 32000", "stop abc null", "cancel abc no-permission"), calls);
    }

    /** AC-06: the watch token, a missing Origin, another site, the wrong body type and oversized chunks are refused first. */
    @Test
    void everyCheckComesFirst() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0, control);
        String c = viewer.controlToken();
        byte[] audio = new byte[3200];
        String chunk = "/control/dictation/chunk?id=abc&seq=0";
        assertEquals(
                403,
                post(chunk, viewer.token(), origin(), "application/octet-stream", audio)
                        .statusCode(),
                "the watch link has no dictation");
        assertEquals(
                403,
                post(chunk, null, origin(), "application/octet-stream", audio).statusCode());
        assertEquals(
                403, post(chunk, c, null, "application/octet-stream", audio).statusCode(), "a POST needs its Origin");
        assertEquals(
                403,
                post(chunk, c, "http://evil.example", "application/octet-stream", audio)
                        .statusCode());
        assertEquals(415, post(chunk, c, origin(), "application/json", audio).statusCode(), "audio as audio");
        assertEquals(415, post(chunk, c, origin(), "text/plain", audio).statusCode(), "a form can't send it");
        assertEquals(
                415,
                post(
                                "/control/dictation",
                                c,
                                origin(),
                                "application/octet-stream",
                                "{\"op\":\"start\"}".getBytes(java.nio.charset.StandardCharsets.UTF_8))
                        .statusCode());
        assertEquals(
                403,
                post(
                                "/control/dictation",
                                viewer.token(),
                                origin(),
                                "application/json",
                                "{\"op\":\"start\"}".getBytes(java.nio.charset.StandardCharsets.UTF_8))
                        .statusCode());
        var big = post(chunk, c, origin(), "application/octet-stream", new byte[SessionViewer.MAX_CHUNK + 1]);
        assertEquals(413, big.statusCode());
        assertEquals(
                400,
                post("/control/dictation/chunk?seq=0", c, origin(), "application/octet-stream", audio)
                        .statusCode(),
                "no id");
        assertEquals(
                400,
                post("/control/dictation/chunk?id=abc", c, origin(), "application/octet-stream", audio)
                        .statusCode(),
                "no seq");
        assertEquals(
                400,
                post("/control/dictation/chunk?id=a%2Fb&seq=0", c, origin(), "application/octet-stream", audio)
                        .statusCode());
        assertEquals(
                400,
                post("/control/dictation/chunk?id=abc&seq=-1", c, origin(), "application/octet-stream", audio)
                        .statusCode());
        assertEquals(
                400,
                post("/control/dictation/chunk?id=abc&seq=99999999999", c, origin(), "application/octet-stream", audio)
                        .statusCode());
        assertEquals(400, json("{\"op\":1}").statusCode());
        assertEquals(List.of(), calls, "nothing refused reached the session");
        assertEquals(
                200,
                post(chunk, c, origin(), "application/octet-stream", new byte[SessionViewer.MAX_CHUNK])
                        .statusCode(),
                "the cap itself is fine");
    }

    /** AC-06: the session's refusals keep their status: one recording at a time (409), an unknown id (404). */
    @Test
    void theSessionsRefusalsKeepTheirStatus() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0, control);
        assertEquals(200, json("{\"op\":\"start\"}").statusCode());
        var second = json("{\"op\":\"start\"}");
        assertEquals(409, second.statusCode());
        assertEquals("{\"ok\":false,\"message\":\"Another recording is on.\"}", second.body());
        var unknown = post(
                "/control/dictation/chunk?id=zzz&seq=0",
                viewer.controlToken(),
                origin(),
                "application/octet-stream",
                new byte[2]);
        assertEquals(404, unknown.statusCode());
        assertTrue(unknown.body().contains("unknown or has ended"));
    }

    /** AC-07: a viewer without dictation (a log's {@code jharness view}) refuses it. */
    @Test
    void aControlWithoutDictationRefusesIt() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0, new Control() {
            @Override
            public String state() {
                return "{}";
            }

            @Override
            public String send(String text) {
                return "";
            }

            @Override
            public String stop() {
                return "";
            }

            @Override
            public String answer(long id, String choice) {
                return "";
            }

            @Override
            public String mode(String mode) {
                return "";
            }
        });
        assertEquals(404, json("{\"op\":\"start\"}").statusCode());
    }

    /** AC-08: the microphone for this origin only; the worklet is served like the page's other scripts. */
    @Test
    void permissionsPolicyAndTheWorklet() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0, control);
        var page = http.send(
                HttpRequest.newBuilder(URI.create(viewer.controlUrl())).build(), HttpResponse.BodyHandlers.ofString());
        String policy = page.headers().firstValue("Permissions-Policy").orElse("");
        assertTrue(policy.contains("microphone=(self)"), policy);
        assertTrue(policy.contains("camera=()"), policy);
        var worklet = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + viewer.port() + "/dictation-worklet.js?t="
                                + viewer.controlToken()))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
        assertEquals(200, worklet.statusCode());
        assertTrue(worklet.headers().firstValue("Content-Type").orElse("").startsWith("text/javascript"));
        assertTrue(worklet.body().contains("registerProcessor(\"jharness-dictation\""));
        assertEquals(
                403,
                http.send(
                                HttpRequest.newBuilder(URI.create(
                                                "http://127.0.0.1:" + viewer.port() + "/dictation-worklet.js"))
                                        .build(),
                                HttpResponse.BodyHandlers.ofString())
                        .statusCode(),
                "it needs the token too");
    }
}
