package dev.jharness.web;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.testing.Await;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 048: the viewer serves only GET, only on loopback, only with its token and a matching Host and Origin. */
class SessionViewerTest {

    @TempDir
    Path tmp;

    SessionViewer viewer;
    // Test code talks to the viewer directly; product code has no client here.
    final HttpClient http = HttpClient.newBuilder()
            .proxy(HttpClient.Builder.NO_PROXY)
            .connectTimeout(Duration.ofSeconds(5))
            .build();

    @AfterEach
    void tearDown() {
        if (viewer != null) {
            viewer.close();
        }
    }

    private HttpResponse<String> get(String pathAndQuery) throws Exception {
        return http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + viewer.port() + pathAndQuery))
                        .timeout(Duration.ofSeconds(5))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
    }

    @Test
    void servesThePageOnlyWithTheToken() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0);
        assertTrue(viewer.url().matches("http://127\\.0\\.0\\.1:\\d+/\\?t=[A-Za-z0-9_-]{43}"), viewer.url());
        String t = viewer.token();
        var page = get("/?t=" + t);
        assertEquals(200, page.statusCode());
        assertTrue(page.body().contains("<script src=\"app.js?t=" + t + "\""), page.body());
        assertEquals(
                SessionViewer.CSP,
                page.headers().firstValue("Content-Security-Policy").orElse(""));
        assertEquals("no-referrer", page.headers().firstValue("Referrer-Policy").orElse(""));
        assertEquals(
                "nosniff", page.headers().firstValue("X-Content-Type-Options").orElse(""));
        assertEquals(200, get("/app.js?t=" + t).statusCode());
        assertTrue(get("/app.css?t=" + t)
                .headers()
                .firstValue("Content-Type")
                .orElse("")
                .startsWith("text/css"));
        assertEquals(403, get("/").statusCode(), "no token");
        assertEquals(403, get("/?t=" + t.substring(1) + "x").statusCode(), "wrong token");
        assertEquals(403, get("/app.js").statusCode(), "assets need it too");
        assertEquals(404, get("/../../etc/passwd?t=" + t).statusCode());
        var post = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + viewer.port() + "/?t=" + t))
                        .POST(HttpRequest.BodyPublishers.ofString("x"))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
        assertEquals(405, post.statusCode(), "read-only");
    }

    /** Spec 186: the native binary carries only listed resources, so a page file left off the list is a 404 there. */
    @Test
    void everyPageFileIsInTheNativeResourceList() throws Exception {
        String list;
        try (InputStream in = SessionViewer.class.getResourceAsStream(
                "/META-INF/native-image/dev.jharness/jharness-web/reachability-metadata.json")) {
            assertNotNull(in);
            list = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
        List<String> files = new ArrayList<>();
        SessionViewer.FILES.values().forEach(f -> files.add(f[0]));
        files.add("reopen.html");
        for (String f : files) {
            assertNotNull(SessionViewer.class.getResource(f), f);
            assertTrue(
                    list.contains("\"dev/jharness/web/" + f + "\""), f + " is missing from the native resource list");
        }
    }

    /**
     * Spec 186 (review R1): a reload reopens the page without putting the token back in the address, since every address a
     * tab visits stays in the browser's history: reopen.js fetches the page and shows it in place, and navigates nowhere.
     */
    @Test
    void theReopeningScriptNavigatesNowhere() throws Exception {
        String js;
        try (InputStream in = SessionViewer.class.getResourceAsStream("reopen.js")) {
            js = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
        String code = js.replaceAll("(?m)//.*$", "");
        for (String nav : List.of(
                "location.replace",
                "location.assign",
                "location.href",
                "location.search",
                "location =",
                "pushState",
                "replaceState",
                "window.open")) {
            assertFalse(code.contains(nav), "reopen.js navigates: " + nav);
        }
        assertTrue(code.contains("fetch(location.pathname + \"?t=\""), code);
        assertTrue(code.contains("document.write(html)"), code);
    }

    /**
     * Spec 186 (D-222): an address without a token, as after a reload of a page that dropped it from the address bar,
     * gets a 403 page that reopens with the token the tab kept. That page and its script hold no token; a wrong token
     * still gets the plain refusal, and every other file still needs the token.
     */
    @Test
    void anAddressWithoutTheTokenGetsThePageThatReopens() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0);
        String t = viewer.token();
        var reopen = get("/");
        assertEquals(403, reopen.statusCode());
        assertTrue(
                reopen.headers().firstValue("Content-Type").orElse("").startsWith("text/html"),
                reopen.headers().toString());
        assertTrue(reopen.body().contains("<script src=\"reopen.js\"></script>"), reopen.body());
        assertEquals(
                SessionViewer.CSP,
                reopen.headers().firstValue("Content-Security-Policy").orElse(""),
                "no inline script runs");
        var js = get("/reopen.js");
        assertEquals(200, js.statusCode());
        assertTrue(
                js.body().contains("sessionStorage.getItem(key)") && js.body().contains("document.write(html)"),
                js.body());
        assertFalse(reopen.body().contains(t) || js.body().contains(t), "no token in either");
        assertEquals(
                "403 missing or wrong token",
                get("/?t=" + t.substring(1) + "x").body(),
                "a wrong token: the plain refusal");
        assertEquals(403, get("/app.js").statusCode());
        assertEquals(403, get("/events").statusCode());

        String app = new String(
                SessionViewer.class.getResourceAsStream("app.js").readAllBytes(),
                java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(
                app.contains("history.replaceState(") && app.contains("sessionStorage.setItem(\"jharness.t:\""),
                "the page drops the token and keeps it");
    }

    /**
     * Spec 161 (threat model T-51): the policy runs only the page's own files, never inline or evaluated code or another
     * site's, and no page may frame the viewer; refusals carry the same headers.
     */
    @Test
    void theCspRunsOnlyThePagesOwnFiles() throws Exception {
        List<String> directives = java.util.Arrays.stream(SessionViewer.CSP.split(";"))
                .map(String::strip)
                .toList();
        assertTrue(directives.contains("default-src 'none'"), SessionViewer.CSP);
        assertTrue(directives.contains("script-src 'self'"), SessionViewer.CSP);
        assertTrue(directives.contains("connect-src 'self'"), SessionViewer.CSP);
        assertTrue(directives.contains("frame-ancestors 'none'"), SessionViewer.CSP);
        assertTrue(
                directives.contains("base-uri 'none'") && directives.contains("form-action 'none'"), SessionViewer.CSP);
        for (String loose : List.of(
                "'unsafe-inline'",
                "'unsafe-eval'",
                "'unsafe-hashes'",
                "'wasm-unsafe-eval'",
                "*",
                "http:",
                "https:",
                "blob:")) {
            assertTrue(
                    directives.stream().noneMatch(d -> List.of(d.split(" ")).contains(loose)),
                    loose + " in " + SessionViewer.CSP);
        }
        viewer = SessionViewer.start(new EventFeed(), 0);
        var refused = get("/");
        assertEquals(403, refused.statusCode());
        assertEquals(
                SessionViewer.CSP,
                refused.headers().firstValue("Content-Security-Policy").orElse(""));
        assertEquals("DENY", refused.headers().firstValue("X-Frame-Options").orElse(""));
    }

    /** Spec 161 (threat model T-53): the viewer listens on the loopback address only; another device can't connect. */
    @Test
    void itListensOnTheLoopbackAddressOnly() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0);
        java.net.InetAddress other = null;
        for (var nic : java.util.Collections.list(java.net.NetworkInterface.getNetworkInterfaces())) {
            for (var a : java.util.Collections.list(nic.getInetAddresses())) {
                if (nic.isUp()
                        && !a.isLoopbackAddress()
                        && !a.isLinkLocalAddress()
                        && a instanceof java.net.Inet4Address) {
                    other = a;
                }
            }
        }
        org.junit.jupiter.api.Assumptions.assumeTrue(other != null, "needs a non-loopback IPv4 address");
        try (var s = new java.net.Socket()) {
            java.net.InetAddress target = other;
            assertThrows(
                    java.io.IOException.class,
                    () -> s.connect(new java.net.InetSocketAddress(target, viewer.port()), 2000),
                    "reached the viewer at " + other.getHostAddress());
        }
    }

    /**
     * Spec 050 regression: a browser loads the script and stylesheet exactly as the page links them. Before the fix the
     * links had no token, so both got 403 and the page stayed unstyled at "connecting…".
     */
    private static final java.util.regex.Pattern CSP_ALLOWS_DATA_IMAGES =
            java.util.regex.Pattern.compile("img-src [^;]*data:");

    @Test
    void thePagesOwnLinksLoad() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0);
        URI page = URI.create(viewer.url());
        String html = get(page.getRawPath() + "?" + page.getRawQuery()).body();
        var m = java.util.regex.Pattern.compile("(?:src|href)=\"([^\"]+)\"").matcher(html);
        List<String> links = new ArrayList<>();
        while (m.find()) {
            links.add(m.group(1));
        }
        // Spec 052: an empty inline icon, so the browser doesn't ask for /favicon.ico without the token (a 403).
        assertTrue(links.remove("data:,"), html);
        assertTrue(CSP_ALLOWS_DATA_IMAGES.matcher(SessionViewer.CSP).find(), SessionViewer.CSP);
        assertEquals(4, links.size(), "app.css, highlight.js, markdown.js and app.js: " + html);
        for (String link : links) {
            URI u = page.resolve(link);
            var res = get(u.getRawPath() + "?" + u.getRawQuery());
            assertEquals(200, res.statusCode(), link + " as the browser asks for it");
        }
        assertTrue(links.stream().allMatch(l -> l.endsWith("?t=" + viewer.token())), links.toString());
    }

    @Test
    void hostAndOriginMustBeThisViewer() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0);
        int p = viewer.port();
        URI ok = URI.create("/?t=" + viewer.token());
        assertNull(viewer.refused("GET", "127.0.0.1:" + p, null, ok));
        assertNull(viewer.refused("GET", "localhost:" + p, "http://localhost:" + p, ok));
        assertNull(viewer.refused("GET", "127.0.0.1:" + p, "http://127.0.0.1:" + p, ok));
        assertEquals("403 wrong Host", viewer.refused("GET", "evil.example:" + p, null, ok), "DNS rebinding");
        assertEquals("403 wrong Host", viewer.refused("GET", null, null, ok));
        assertEquals("403 wrong Origin", viewer.refused("GET", "127.0.0.1:" + p, "http://evil.example", ok));
        assertEquals("403 wrong Origin", viewer.refused("GET", "127.0.0.1:" + p, "null", ok));
        assertTrue(viewer.refused("PUT", "127.0.0.1:" + p, null, ok).startsWith("405"));
        assertTrue(
                viewer.refused("GET", "127.0.0.1:" + p, null, URI.create("/events?x=1&t=" + viewer.token())) == null,
                "token anywhere in the query");
    }

    @Test
    void eventsStreamTheBacklogThenLiveLines() throws Exception {
        EventFeed feed = new EventFeed();
        feed.add("{\"type\":\"session.started\",\"n\":1}");
        feed.add("{\"type\":\"turn.started\",\"prompt\":\"a\\nb\"}");
        viewer = SessionViewer.start(feed, 0);
        var res = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + viewer.port() + "/events?t=" + viewer.token()))
                        .build(),
                HttpResponse.BodyHandlers.ofInputStream());
        assertEquals(200, res.statusCode());
        assertTrue(res.headers().firstValue("Content-Type").orElse("").startsWith("text/event-stream"));
        try (InputStream in = res.body();
                BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            List<String> data = new ArrayList<>();
            readData(r, data, 2);
            // Spec 176: lines without a level (an older log's) get the host's.
            assertEquals(
                    List.of(
                            "{\"type\":\"session.started\",\"level\":\"all\",\"n\":1}",
                            "{\"type\":\"turn.started\",\"level\":\"none\",\"prompt\":\"a\\nb\"}"),
                    data);
            feed.add("{\"type\":\"model.delta\",\"level\":\"none\",\"text\":\"hi\"}");
            readData(r, data, 3);
            assertEquals(
                    "{\"type\":\"model.delta\",\"level\":\"none\",\"text\":\"hi\"}",
                    data.get(2),
                    "a stamped line stays as it is");
        }
    }

    private static void readData(BufferedReader r, List<String> data, int want) throws Exception {
        String line;
        while (data.size() < want && (line = r.readLine()) != null) {
            if (line.startsWith("data: ")) {
                data.add(line.substring(6));
            }
        }
    }

    @Test
    void theTailFollowsALog() throws Exception {
        Path f = tmp.resolve("s.jsonl");
        Files.writeString(f, "{\"a\":1}\n{\"a\":2}\n{\"a\":");
        EventFeed feed = new EventFeed();
        try (LogTail _ = LogTail.start(f, feed)) {
            assertEquals(2, feed.size(), "only complete lines");
            Files.writeString(f, "3}\n", java.nio.file.StandardOpenOption.APPEND);
            Await.until("the third line", () -> feed.size() >= 3);
            assertEquals(3, feed.size());
            List<String> seen = new ArrayList<>();
            feed.attach(seen::add);
            assertEquals(List.of("{\"a\":1}", "{\"a\":2}", "{\"a\":3}"), seen);
        }
        assertThrows(java.io.IOException.class, () -> LogTail.start(tmp.resolve("missing.jsonl"), new EventFeed()));
    }

    @Test
    void thePageNeverTurnsEventTextIntoMarkup() throws Exception {
        for (String file : List.of("app.js", "markdown.js", "highlight.js", "dictation-worklet.js")) {
            String js;
            try (InputStream in = SessionViewer.class.getResourceAsStream(file)) {
                js = new String(in.readAllBytes(), StandardCharsets.UTF_8);
            }
            for (String sink : List.of(
                    "innerHTML",
                    "outerHTML",
                    "insertAdjacentHTML",
                    "document.write",
                    "eval(",
                    "new Function",
                    "setAttribute",
                    "srcdoc")) {
                assertFalse(js.contains(sink), file + " uses " + sink);
            }
        }
        String html;
        try (InputStream in = SessionViewer.class.getResourceAsStream("index.html")) {
            html = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
        assertFalse(
                html.contains("<script>") || html.contains("onclick") || html.contains("http"),
                "no inline script or outside resource");
    }

    /** Spec 097: a Control that records what it was asked. */
    static class Recorder implements Control {
        final List<String> calls = new ArrayList<>();

        @Override
        public String state() {
            return "{\"busy\":false,\"mode\":\"ask\",\"modes\":[\"ask\"],\"queued\":0,\"questions\":[]}";
        }

        @Override
        public String send(String text) {
            if (text.equals("busy")) {
                throw new IllegalStateException("The session is ending.");
            }
            if (text.isBlank()) {
                throw new IllegalArgumentException("Write a message first.");
            }
            calls.add("send " + text);
            return "Sent.";
        }

        @Override
        public String stop() {
            calls.add("stop");
            return "Stopping.";
        }

        @Override
        public String answer(long id, String choice) {
            calls.add("answer " + id + " " + choice);
            return "Answered.";
        }

        @Override
        public String mode(String mode) {
            calls.add("mode " + mode);
            return "The mode is " + mode + ".";
        }

        @Override
        public String act(String action, com.fasterxml.jackson.databind.JsonNode args) {
            if (!action.equals("todo")) {
                return Control.super.act(action, args);
            }
            calls.add("act " + action + " " + args.path("value").asText());
            return "Changed.";
        }
    }

    private HttpResponse<String> post(String path, String token, String origin, String type, String body)
            throws Exception {
        var b = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + viewer.port() + path))
                .timeout(Duration.ofSeconds(5))
                .POST(HttpRequest.BodyPublishers.ofString(body));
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

    /** Spec 097 AC-01: two links; the page shows controls only with the control token, and the watch link stays read-only. */
    @Test
    void theControlLinkIsSeparateFromTheWatchLink() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0);
        assertNull(viewer.controlUrl(), "no Control, no control link");
        assertEquals(
                404,
                http.send(
                                HttpRequest.newBuilder(
                                                URI.create("http://127.0.0.1:" + viewer.port() + "/control/state"))
                                        .header("X-JHarness-Token", viewer.token())
                                        .build(),
                                HttpResponse.BodyHandlers.ofString())
                        .statusCode());
        viewer.close();

        Recorder r = new Recorder();
        viewer = SessionViewer.start(new EventFeed(), 0, r);
        String w = viewer.token();
        String c = viewer.controlToken();
        assertNotEquals(w, c);
        assertTrue(viewer.controlUrl().endsWith("/?t=" + c), viewer.controlUrl());
        assertTrue(get("/?t=" + w).body().contains("data-control=\"\""), "the watch link is read-only");
        String page = get("/?t=" + c).body();
        assertTrue(page.contains("data-control=\"1\""), page);
        assertTrue(page.contains("app.js?t=" + c), "its assets load with the token it was opened with");
        assertEquals(200, get("/app.js?t=" + c).statusCode());
        assertNull(
                viewer.refused("GET", "127.0.0.1:" + viewer.port(), null, URI.create("/events?t=" + c)),
                "the control link watches too");
        String origin = "http://127.0.0.1:" + viewer.port();
        var ok = post("/control/send", c, origin, "application/json", "{\"text\":\"fix the test\"}");
        assertEquals(200, ok.statusCode(), ok.body());
        assertEquals("{\"ok\":true,\"message\":\"Sent.\"}", ok.body());
        assertEquals(
                200,
                post("/control/answer", c, origin, "application/json", "{\"id\":3,\"choice\":\"y\"}")
                        .statusCode());
        assertEquals(
                200,
                post("/control/stop", c, origin, "application/json; charset=utf-8", "{}")
                        .statusCode());
        assertEquals(
                200,
                post("/control/mode", c, "http://localhost:" + viewer.port(), "application/json", "{\"mode\":\"plan\"}")
                        .statusCode());
        assertEquals(
                200,
                post("/control/act", c, origin, "application/json", "{\"action\":\"todo\",\"value\":\"x\"}")
                        .statusCode());
        var unknown = post("/control/act", c, origin, "application/json", "{\"action\":\"rm\"}");
        assertEquals(400, unknown.statusCode());
        assertEquals("{\"ok\":false,\"message\":\"unknown action rm\"}", unknown.body());
        assertEquals(
                400, post("/control/act", c, origin, "application/json", "{}").statusCode(), "no action");
        assertEquals(
                403,
                post("/control/act", viewer.token(), origin, "application/json", "{\"action\":\"todo\"}")
                        .statusCode(),
                "the watch token");
        assertEquals(List.of("send fix the test", "answer 3 y", "stop", "mode plan", "act todo x"), r.calls);
        var st = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + viewer.port() + "/control/state"))
                        .header("X-JHarness-Token", c)
                        .build(),
                HttpResponse.BodyHandlers.ofString());
        assertEquals(200, st.statusCode());
        assertTrue(st.body().contains("\"questions\":[]"), st.body());
    }

    /** Spec 097 AC-02: a control request needs the control token in the header, the viewer's Origin and a JSON body. */
    @Test
    void controlRequestsAreRefusedWithoutEveryCheck() throws Exception {
        Recorder r = new Recorder();
        viewer = SessionViewer.start(new EventFeed(), 0, r);
        String w = viewer.token();
        String c = viewer.controlToken();
        String origin = "http://127.0.0.1:" + viewer.port();
        String body = "{\"text\":\"x\"}";
        assertEquals(
                403,
                post("/control/send", null, origin, "application/json", body).statusCode(),
                "no token");
        assertEquals(
                403,
                post("/control/send", w, origin, "application/json", body).statusCode(),
                "the watch token can't control");
        assertEquals(
                403,
                post("/control/send", c.substring(1) + "x", origin, "application/json", body)
                        .statusCode(),
                "wrong token");
        assertEquals(
                403,
                post("/control/send?t=" + c, null, origin, "application/json", body)
                        .statusCode(),
                "not in the address");
        assertEquals(
                403, post("/control/send", c, null, "application/json", body).statusCode(), "a POST needs its Origin");
        assertEquals(
                403,
                post("/control/send", c, "http://evil.example", "application/json", body)
                        .statusCode(),
                "another site");
        assertEquals(
                403, post("/control/send", c, "null", "application/json", body).statusCode(), "a sandboxed page");
        assertEquals(415, post("/control/send", c, origin, "text/plain", body).statusCode(), "a form can't send JSON");
        assertEquals(415, post("/control/send", c, origin, null, body).statusCode());
        assertEquals(
                405, post("/control/state", c, origin, "application/json", "{}").statusCode());
        assertEquals(
                405, post("/control/exec", c, origin, "application/json", "{}").statusCode(), "only the four actions");
        assertEquals(405, post("/?t=" + c, c, origin, "application/json", "{}").statusCode(), "the page is GET only");
        assertEquals(
                405,
                http.send(
                                HttpRequest.newBuilder(
                                                URI.create("http://127.0.0.1:" + viewer.port() + "/control/send"))
                                        .header("X-JHarness-Token", c)
                                        .build(),
                                HttpResponse.BodyHandlers.ofString())
                        .statusCode(),
                "sending needs POST");
        assertEquals(403, get("/control/state?t=" + c).statusCode(), "state needs the header too");
        assertEquals(
                413,
                post(
                                "/control/send",
                                c,
                                origin,
                                "application/json",
                                "{\"text\":\"" + "x".repeat(SessionViewer.MAX_BODY) + "\"}")
                        .statusCode());
        assertEquals(
                400, post("/control/send", c, origin, "application/json", "[1]").statusCode());
        assertEquals(
                400,
                post("/control/send", c, origin, "application/json", "{\"text\":1}")
                        .statusCode());
        assertEquals(
                400,
                post("/control/answer", c, origin, "application/json", "{\"id\":\"x\",\"choice\":\"y\"}")
                        .statusCode());
        var bad = post("/control/send", c, origin, "application/json", "{\"text\":\" \"}");
        assertEquals(400, bad.statusCode());
        assertEquals("{\"ok\":false,\"message\":\"Write a message first.\"}", bad.body());
        assertEquals(
                409,
                post("/control/send", c, origin, "application/json", "{\"text\":\"busy\"}")
                        .statusCode());
        assertEquals(List.of(), r.calls, "nothing refused reached the session");
        assertEquals(
                "403 wrong Host",
                viewer.refused(
                        "POST",
                        "evil.example:" + viewer.port(),
                        origin,
                        URI.create("/control/send"),
                        c,
                        "application/json"));
    }

    /**
     * Spec 169: a viewer opened late in a long session gets the whole backlog, in order; before, more than 20,000 lines
     * cut it at once, and the line after each full 256 KB batch was lost.
     */
    @Test
    void aLateViewerGetsTheWholeBacklog() throws Exception {
        EventFeed feed = new EventFeed();
        int lines = SessionViewer.CLIENT_QUEUE + 5_000;
        for (int i = 0; i < lines; i++) {
            feed.add("{\"type\":\"model.delta\",\"n\":" + i + "}");
        }
        viewer = SessionViewer.start(feed, 0);
        var res = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + viewer.port() + "/events?t=" + viewer.token()))
                        .build(),
                HttpResponse.BodyHandlers.ofInputStream());
        BufferedReader r = new BufferedReader(new InputStreamReader(res.body(), StandardCharsets.UTF_8));
        List<String> data = java.util.Collections.synchronizedList(new ArrayList<>());
        List<Exception> failed = new java.util.concurrent.CopyOnWriteArrayList<>();
        Thread t = new Thread(() -> {
            try {
                readData(r, data, lines);
            } catch (Exception e) {
                failed.add(e);
            }
        });
        t.start();
        t.join(20_000);
        // Closing the viewer ends the stream, so a reader still waiting for a lost line returns.
        viewer.close();
        viewer = null;
        t.join(5_000);
        List<String> want = new ArrayList<>();
        for (int i = 0; i < lines; i++) {
            // Spec 176: the viewer stamps each line's level, as the host stamps a live event's.
            want.add(dev.jharness.events.EventLevel.stampLine("{\"type\":\"model.delta\",\"n\":" + i + "}"));
        }
        assertEquals(lines, data.size(), "every line");
        assertEquals(want, new ArrayList<>(data), "in order");
        assertEquals(List.of(), failed);
        r.close();
    }

    /**
     * Spec 169: a viewer that stops reading (a stuck tab) is cut once its queue fills, and its slot is free again; before,
     * its thread stayed blocked in the write and held one of the eight slots for the rest of the session.
     */
    @Test
    void aViewerThatStopsReadingIsCutAndFreesItsSlot() throws Exception {
        EventFeed feed = new EventFeed();
        viewer = SessionViewer.start(feed, 0);
        try (var stuck = new java.net.Socket()) {
            stuck.setReceiveBufferSize(4096);
            stuck.connect(
                    new java.net.InetSocketAddress(java.net.InetAddress.getLoopbackAddress(), viewer.port()), 5000);
            stuck.getOutputStream()
                    .write(("GET /events?t=" + viewer.token() + " HTTP/1.1\r\nHost: 127.0.0.1:" + viewer.port()
                                    + "\r\n\r\n")
                            .getBytes(StandardCharsets.UTF_8));
            Await.until("the stuck viewer took a slot", () -> viewer.viewers() == 1);
            String line = "{\"type\":\"model.delta\",\"text\":\"" + "x".repeat(100) + "\"}";
            // One string, so the queue holds references; more lines than the queue and the socket buffers hold.
            for (int i = 0; i < 3 * (EventFeed.MAX_BACKLOG + SessionViewer.CLIENT_QUEUE); i++) {
                feed.add(line);
            }
            Await.until("the stuck viewer was cut", Duration.ofSeconds(20), () -> viewer.viewers() == 0);
        }
        var res = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + viewer.port() + "/events?t=" + viewer.token()))
                        .build(),
                HttpResponse.BodyHandlers.ofInputStream());
        assertEquals(200, res.statusCode(), "a new viewer gets the slot");
        res.body().close();
    }

    @Test
    void theBacklogIsCapped() {
        EventFeed feed = new EventFeed();
        for (int i = 0; i < EventFeed.MAX_BACKLOG + 5; i++) {
            feed.add("{}");
        }
        assertEquals(EventFeed.MAX_BACKLOG, feed.size());
        assertEquals(5, feed.dropped());
    }

    // --- Spec 100: remote access through Tailscale Serve -------------------------------------------------------------

    static final String TS = "mac-mini.tail1a2b3.ts.net";

    /** A request as Tailscale Serve forwards it: the browser's Host and headers, on the loopback port. */
    private String raw(String request) throws Exception {
        try (var sock = new java.net.Socket(java.net.InetAddress.getLoopbackAddress(), viewer.port())) {
            sock.setSoTimeout(5000);
            sock.getOutputStream().write(request.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            return new String(sock.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        }
    }

    private static String cookieOf(String response) {
        var m = java.util.regex.Pattern.compile("(?im)^Set-Cookie: ([^\\r\\n]*)")
                .matcher(response);
        return m.find() ? m.group(1) : null;
    }

    /** AC-02: the remote names are answered at their https origin; other names and origins are refused as before. */
    @Test
    void remoteHostNamesAreAnsweredAtTheirHttpsOrigin() throws Exception {
        viewer = SessionViewer.start(
                new EventFeed(), 0, new Recorder(), new SessionViewer.Remote(List.of(TS), "/my-website"));
        String w = viewer.token();
        String c = viewer.controlToken();
        URI page = URI.create("/?t=" + w);
        assertNull(viewer.refused("GET", TS, null, page));
        assertNull(viewer.refused("GET", TS + ":443", null, page));
        assertNull(viewer.refused("GET", "MAC-MINI.tail1a2b3.TS.NET", null, page), "host names are case-insensitive");
        assertNull(viewer.refused("GET", "127.0.0.1:" + viewer.port(), null, page), "this machine still works");
        assertEquals("403 wrong Host", viewer.refused("GET", "evil.example", null, page));
        assertEquals("403 wrong Host", viewer.refused("GET", TS + ".evil.example", null, page));
        assertEquals("403 wrong Host", viewer.refused("GET", TS + ":8443", null, page));
        URI send = URI.create("/control/send");
        assertNull(viewer.refused("POST", TS, "https://" + TS, send, c, "application/json"));
        assertEquals(
                "403 wrong Origin",
                viewer.refused("POST", TS, "http://" + TS, send, c, "application/json"),
                "https only");
        assertEquals(
                "403 wrong Origin", viewer.refused("POST", TS, "https://evil.example", send, c, "application/json"));
        assertEquals("https://" + TS + "/my-website/?t=" + w, viewer.remoteUrl());
        assertEquals("https://" + TS + "/my-website/?t=" + c, viewer.remoteControlUrl());
        // Without a Remote, nothing changes.
        viewer.close();
        viewer = SessionViewer.start(new EventFeed(), 0, new Recorder());
        assertEquals("403 wrong Host", viewer.refused("GET", TS, null, URI.create("/?t=" + viewer.token())));
        assertNull(viewer.remoteUrl());
    }

    /** AC-03, AC-04: the right code once gives a cookie for this viewer's path; it opens the control page, not control requests. */
    @Test
    void aPairingCodeGivesACookieOnce() throws Exception {
        List<String> said = new ArrayList<>();
        Recorder r = new Recorder() {
            @Override
            public void paired(String host, boolean ok, boolean voided) {
                said.add(host + " " + ok + " " + voided);
            }
        };
        viewer = SessionViewer.start(new EventFeed(), 0, r, new SessionViewer.Remote(List.of(TS), "/my-website"));
        String code = viewer.newPairingCode();
        assertTrue(code.matches("[23456789A-HJ-NP-Z]{4}-[23456789A-HJ-NP-Z]{4}"), code);
        assertEquals("https://" + TS + "/my-website/pair?c=" + code, viewer.pairUrl(code));
        String wrong = raw("GET /pair?c=AAAA-AAAA HTTP/1.1\r\nHost: " + TS + "\r\nConnection: close\r\n\r\n");
        assertTrue(wrong.startsWith("HTTP/1.1 403"), wrong);
        assertNull(cookieOf(wrong));
        String ok = raw("GET /pair?c=" + code.toLowerCase(java.util.Locale.ROOT) + " HTTP/1.1\r\nHost: " + TS
                + "\r\nConnection: close\r\n\r\n");
        assertTrue(ok.startsWith("HTTP/1.1 303"), ok);
        assertTrue(ok.contains("\r\nLocation: ./\r\n"), ok);
        String cookie = cookieOf(ok);
        assertNotNull(cookie, ok);
        assertTrue(cookie.startsWith(viewer.cookieName() + "="), cookie);
        assertTrue(
                cookie.contains("; Path=/my-website/;")
                        && cookie.contains("; HttpOnly")
                        && cookie.contains("; SameSite=Strict")
                        && cookie.endsWith("; Secure"),
                cookie);
        String value = cookie.substring(0, cookie.indexOf(';'));
        assertFalse(
                value.contains(viewer.controlToken()) || value.contains(viewer.token()), "the cookie is its own token");
        String again = raw("GET /pair?c=" + code + " HTTP/1.1\r\nHost: " + TS + "\r\nConnection: close\r\n\r\n");
        assertTrue(again.startsWith("HTTP/1.1 403"), "a code works once: " + again);
        assertEquals(List.of(TS + " false false", TS + " true false", TS + " false false"), said);
        // The cookie opens the control page without a token in the address.
        String page = raw(
                "GET / HTTP/1.1\r\nHost: " + TS + "\r\nCookie: other=1; " + value + "\r\nConnection: close\r\n\r\n");
        assertTrue(page.startsWith("HTTP/1.1 200") && page.contains("data-control=\"1\""), page);
        assertTrue(
                page.contains("app.js?t=" + viewer.controlToken()),
                "the page carries the control token for its requests");
        assertNull(viewer.refused("GET", TS, null, URI.create("/events"), null, null, value));
        // Never for a control request, and not with another token in the address, nor a cookie it didn't give.
        assertEquals(
                "403 missing or wrong control token",
                viewer.refused("GET", TS, null, URI.create("/control/state"), null, null, value));
        assertEquals(
                "403 missing or wrong control token",
                viewer.refused(
                        "POST", TS, "https://" + TS, URI.create("/control/send"), null, "application/json", value));
        assertEquals(
                "403 missing or wrong token",
                viewer.refused("GET", TS, null, URI.create("/?t=nope"), null, null, value));
        assertEquals(
                "403 missing or wrong token",
                viewer.refused(
                        "GET",
                        TS,
                        null,
                        URI.create("/"),
                        null,
                        null,
                        viewer.cookieName() + "=" + viewer.controlToken()));
        assertEquals(
                "403 missing or wrong token",
                viewer.refused("GET", TS, null, URI.create("/"), null, null, "jharness-1=" + value.split("=")[1]));
    }

    /** AC-03: five wrong tries void the code; it runs out after ten minutes; a new code replaces the old. */
    @Test
    void aPairingCodeIsVoidedByWrongTriesAndTime() throws Exception {
        viewer = SessionViewer.start(new EventFeed(), 0, new Recorder());
        String code = viewer.newPairingCode();
        assertEquals(
                "http://127.0.0.1:" + viewer.port() + "/pair?c=" + code,
                viewer.pairUrl(code),
                "without a Remote, on this machine");
        for (int i = 0; i < SessionViewer.PAIR_TRIES; i++) {
            assertEquals(403, get("/pair?c=2222-2222").statusCode());
        }
        assertEquals(403, get("/pair?c=" + code).statusCode(), "voided by the wrong tries");
        String next = viewer.newPairingCode();
        String old = viewer.newPairingCode();
        assertEquals(403, get("/pair?c=" + next).statusCode(), "a new code replaces the one before");
        viewer.expirePairing();
        assertEquals(403, get("/pair?c=" + old).statusCode(), "expired");
        String fresh = viewer.newPairingCode();
        var ok = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + viewer.port() + "/pair?c=" + fresh))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
        assertEquals(303, ok.statusCode());
        String cookie = ok.headers().firstValue("Set-Cookie").orElseThrow();
        assertTrue(
                cookie.contains("; Path=/;") && !cookie.contains("Secure"),
                "on this machine: plain http, the whole host: " + cookie);
        // A read-only viewer has no pairing.
        viewer.close();
        viewer = SessionViewer.start(new EventFeed(), 0);
        assertThrows(IllegalStateException.class, viewer::newPairingCode);
        assertEquals(404, get("/pair?c=2222-2222").statusCode());
    }
}
