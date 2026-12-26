package dev.jharness.net;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class EgressProxyTest {

    @TempDir
    Path tmp;

    final EventBus bus = new EventBus("s-net");
    final List<Event> events = new CopyOnWriteArrayList<>();
    final List<AutoCloseable> closing = new ArrayList<>();
    EgressProxy proxy;

    @AfterEach
    void tearDown() throws Exception {
        for (AutoCloseable c : closing) {
            c.close();
        }
        if (proxy != null) {
            proxy.close();
        }
    }

    /** upstream.test and echo.test resolve to loopback; other names to a public address; bad.test fails. */
    static InetAddress[] resolve(String host) throws UnknownHostException {
        return switch (host) {
            case "upstream.test", "echo.test" -> new InetAddress[] {InetAddress.getLoopbackAddress()};
            case "rebind.example.com" ->
                new InetAddress[] {InetAddress.ofLiteral("93.184.216.34"), InetAddress.ofLiteral("10.0.0.7")};
            case "bad.test" -> throw new UnknownHostException(host);
            default -> new InetAddress[] {InetAddress.ofLiteral("93.184.216.34")};
        };
    }

    private EgressProxy start(String general, boolean trusted, Prompter prompter) throws Exception {
        Path g = tmp.resolve("home/.jharness/network.rules");
        Path p = tmp.resolve("ws/.jharness/network.rules");
        Files.createDirectories(g.getParent());
        Files.writeString(g, general);
        bus.subscribe(events::add);
        proxy = EgressProxy.start(
                () -> new NetworkRules(RulesFile.load(g), RulesFile.load(p), trusted, List.of()),
                prompter,
                bus,
                () -> Origin.main(1),
                p,
                EgressProxyTest::resolve);
        return proxy;
    }

    private String auth() {
        var c = proxy.credentials();
        return "Proxy-Authorization: Basic "
                + Base64.getEncoder()
                        .encodeToString(
                                (c.getUserName() + ":" + new String(c.getPassword())).getBytes(StandardCharsets.UTF_8))
                + "\r\n";
    }

    private Socket client() throws IOException {
        Socket s = new Socket(proxy.address().getAddress(), proxy.address().getPort());
        s.setSoTimeout(10_000);
        closing.add(s);
        return s;
    }

    private static String readAll(InputStream in) throws IOException {
        return new String(in.readAllBytes(), StandardCharsets.ISO_8859_1);
    }

    private List<String> types() {
        return events.stream()
                .map(Event::type)
                .filter(t -> t.startsWith("network."))
                .toList();
    }

    /** A one-shot HTTP upstream that records the request and answers with the given parts. */
    final class Upstream implements AutoCloseable {
        final ServerSocket server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        final List<String> requests = new CopyOnWriteArrayList<>();
        final List<String> heads = new CopyOnWriteArrayList<>();
        final CountDownLatch firstPartRead = new CountDownLatch(1);

        Upstream(String... parts) throws IOException {
            closing.add(this);
            Thread.ofVirtual().start(() -> {
                try (Socket s = server.accept()) {
                    // Review R3: the head as raw bytes, split only at CRLF, so a bare CR or LF the proxy let through
                    // shows.
                    InputStream in = s.getInputStream();
                    java.io.ByteArrayOutputStream h = new java.io.ByteArrayOutputStream();
                    int b;
                    while (!h.toString(StandardCharsets.ISO_8859_1).endsWith("\r\n\r\n") && (b = in.read()) >= 0) {
                        h.write(b);
                    }
                    String raw = h.toString(StandardCharsets.ISO_8859_1);
                    heads.add(raw);
                    StringBuilder req = new StringBuilder();
                    int length = 0;
                    for (String line : raw.split("\r\n")) {
                        if (line.isEmpty()) {
                            continue;
                        }
                        req.append(line).append('\n');
                        if (line.toLowerCase(Locale.ROOT).startsWith("content-length:")) {
                            length = Integer.parseInt(line.substring(15).strip());
                        }
                    }
                    req.append('\n').append(new String(in.readNBytes(length), StandardCharsets.ISO_8859_1));
                    requests.add(req.toString());
                    OutputStream out = s.getOutputStream();
                    for (int i = 0; i < parts.length; i++) {
                        out.write(parts[i].getBytes(StandardCharsets.ISO_8859_1));
                        out.flush();
                        if (i == 0 && parts.length > 1) {
                            firstPartRead.await(5, TimeUnit.SECONDS);
                        }
                    }
                } catch (Exception e) {
                    // test ends
                }
            });
        }

        int port() {
            return server.getLocalPort();
        }

        @Override
        public void close() throws IOException {
            server.close();
        }
    }

    /**
     * Review R4 (fourth round): a header value's OWS is trimmed in one pass from each end; a long run of spaces inside
     * the value is kept whole and costs no more than its length.
     */
    @Test
    void owsIsTrimmedFromTheEndsOnlyInOnePass() {
        String inner = " ".repeat(200_000);
        String v = "\t \t" + "a" + inner + "\u0001" + inner + "b" + " \t ";
        assertEquals("a" + inner + "\u0001" + inner + "b", EgressProxy.Head.trimOws(v));
        assertEquals("x\u0001", EgressProxy.Head.trimOws(" x\u0001"), "a control character at the end stays");
        assertEquals("", EgressProxy.Head.trimOws(" \t" + inner));
        assertEquals("", EgressProxy.Head.trimOws(""));
        assertEquals("a b", EgressProxy.Head.trimOws("a b"));
    }

    /**
     * Review R2 (fifth round): a Content-Length is read without a regex, so a long run of spaces inside one costs no more
     * than its length; it is 1 to 18 digits after the OWS at its ends, or refused (-1).
     */
    @Test
    void aContentLengthIsReadInOnePass() {
        assertEquals(-1, EgressProxy.contentLength("1" + " ".repeat(16_000) + "1"));
        assertEquals(5, EgressProxy.contentLength(" \t5\t "));
        assertEquals(123456789012345678L, EgressProxy.contentLength("123456789012345678"));
        for (String bad :
                List.of("", " ", "+3", "-3", "0x3", "3,3", "3 3", "1234567890123456789", "\u0663", "3\u000b")) {
            assertEquals(-1, EgressProxy.contentLength(bad), bad);
        }
    }

    @Test
    void requiresTheSessionCredentials() throws Exception {
        start("", true, null);
        for (String header : List.of(
                "",
                "Proxy-Authorization: Basic "
                        + Base64.getEncoder().encodeToString("jharness:wrong".getBytes(StandardCharsets.UTF_8))
                        + "\r\n")) {
            Socket c = client();
            c.getOutputStream()
                    .write(("CONNECT echo.test:443 HTTP/1.1\r\nHost: echo.test:443\r\n" + header + "\r\n")
                            .getBytes(StandardCharsets.UTF_8));
            String resp = readAll(c.getInputStream());
            assertTrue(resp.startsWith("HTTP/1.1 407"), resp);
            assertTrue(resp.contains("Proxy-Authenticate: Basic realm=\"jharness\""), resp);
        }
        // Spec 185 (D-221): no decision without credentials, but each 407 is logged, with what was asked and never a
        // header.
        assertEquals(
                List.of("network.refused", "network.refused"), types(), "no decision without credentials: " + types());
        List<Event> refused =
                events.stream().filter(e -> e.type().equals("network.refused")).toList();
        assertEquals(407, refused.get(0).body().path("status").asInt());
        assertEquals(
                "the request came without proxy credentials",
                refused.get(0).body().path("reason").asText());
        assertEquals(
                "the request's proxy credentials are not this session's",
                refused.get(1).body().path("reason").asText());
        for (Event e : refused) {
            assertEquals(
                    "CONNECT echo.test:443",
                    e.body().path("request").asText(),
                    e.body().toString());
            assertFalse(
                    e.body().toString().contains("Basic") || e.body().toString().contains("d3Jvbmc"),
                    e.body().toString());
        }
        assertEquals("127.0.0.1", proxy.address().getAddress().getHostAddress());
    }

    /**
     * Spec 185 (review F3): RFC 9112 refuses whitespace before a field name's colon and folded lines; a proxy that strips or
     * joins them can be made to read credentials the client never sent as written. Two credential headers are refused too.
     */
    @Test
    void headsWrittenToSlipCredentialsPastAreRefused() throws Exception {
        start("allow echo.test", true, null);
        String good = auth().substring("Proxy-Authorization: ".length());
        List<String> variants = List.of(
                "Proxy-Authorization : " + good,
                "Proxy-Authorization\t: " + good,
                "X-Note: hi\r\n " + auth().strip(),
                "X-Note: hi\r\n\tmore",
                auth() + "Proxy-Authorization: Basic d3Jvbmc=\r\n".strip(),
                "Proxy Authorization: " + good);
        for (String v : variants) {
            Socket c = client();
            String extra = v.endsWith("\r\n") ? v : v + "\r\n";
            c.getOutputStream()
                    .write(("CONNECT echo.test:443 HTTP/1.1\r\n" + extra + "\r\n")
                            .getBytes(StandardCharsets.ISO_8859_1));
            String resp = readAll(c.getInputStream());
            assertTrue(resp.startsWith("HTTP/1.1 400"), v + ": " + resp);
        }
        assertFalse(types().contains("network.allowed"), "none reaches the rules: " + types());
        assertEquals(
                variants.size(),
                events.stream()
                        .filter(e -> e.type().equals("network.refused")
                                && e.body().path("status").asInt() == 400)
                        .count(),
                types().toString());
    }

    /** Spec 185 (review F2): any local process can send bad requests; a burst writes a bounded number of lines and a summary. */
    @Test
    void aBurstOfRefusalsWritesABoundedLog() throws Exception {
        start("", true, null);
        long[] now = {0};
        proxy.nanos = () -> now[0];
        for (int i = 0; i < 100; i++) {
            Socket c = client();
            c.getOutputStream()
                    .write(("CONNECT x" + i + ".test:443 HTTP/1.1\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            assertTrue(readAll(c.getInputStream()).startsWith("HTTP/1.1 407"));
        }
        assertEquals(
                EgressProxy.REFUSALS_PER_MINUTE,
                events.stream().filter(e -> e.type().equals("network.refused")).count());
        now[0] += EgressProxy.MINUTE_NANOS;
        Socket c = client();
        c.getOutputStream().write("CONNECT y.test:443 HTTP/1.1\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
        readAll(c.getInputStream());
        List<Event> refused =
                events.stream().filter(e -> e.type().equals("network.refused")).toList();
        assertEquals(
                EgressProxy.REFUSALS_PER_MINUTE + 2,
                refused.size(),
                "the summary, then the next minute's first: " + refused);
        Event summary = refused.get(EgressProxy.REFUSALS_PER_MINUTE);
        assertEquals(
                100 - EgressProxy.REFUSALS_PER_MINUTE,
                summary.body().path("suppressed").asInt(),
                summary.body().toString());
        assertEquals(407, summary.body().path("status").asInt());
        // Spec 186 (review R3 of PR #294): the summary names the first few hosts it left out, apart from its fixed
        // reason.
        assertEquals(
                "[\"x20.test:443\",\"x21.test:443\",\"x22.test:443\"]",
                summary.body().path("hosts").toString(),
                summary.body().toString());
        assertEquals(EgressProxy.SUMMARY_HOSTS, summary.body().path("hosts").size());
        assertEquals(
                (100 - EgressProxy.REFUSALS_PER_MINUTE) + " more in a minute weren't logged one by one: "
                        + EgressProxy.NO_CREDENTIALS,
                summary.body().path("reason").asText());
        assertEquals(
                "CONNECT y.test:443", refused.getLast().body().path("request").asText());
        for (int i = 0; i < 30; i++) {
            Socket d = client();
            d.getOutputStream().write("CONNECT z.test:443 HTTP/1.1\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
            readAll(d.getInputStream());
        }
        proxy.close();
        Event last = events.stream()
                .filter(e -> e.type().equals("network.refused"))
                .reduce((a, b) -> b)
                .orElseThrow();
        assertEquals(11, last.body().path("suppressed").asInt(), "closing logs what is still counted: " + last.body());
    }

    /**
     * Spec 186 (D-222, review R3 of PR #294): the reasons a refusal is logged with are a fixed set of the proxy's own texts, so
     * no reason text comes from a request; every refusal in the source names one of them, and the set is pinned here.
     */
    @Test
    void refusalReasonsAreAFixedSet() throws Exception {
        assertEquals(
                java.util.Set.of(
                        "the request came without proxy credentials",
                        "the request's proxy credentials are not this session's",
                        "the request head is over " + EgressProxy.MAX_HEAD + " bytes",
                        "the request line is not METHOD TARGET VERSION",
                        "only CONNECT and absolute http:// requests are proxied",
                        "the CONNECT target is not host:port",
                        "the request's URL is not valid",
                        "the request's URL has no host",
                        "a request body must have a Content-Length",
                        "the request's Content-Length is not 1 to 18 digits",
                        "the request has more than one Content-Length",
                        "a line of the request head has a control character",
                        "the request's method is not a token",
                        "the request's version is not HTTP/1.0 or HTTP/1.1",
                        "the request body stalled or broke off",
                        "the request body ended before its Content-Length",
                        "a header line is folded onto the one before it",
                        "a header line has no name or no colon",
                        "a header name has whitespace or a character a name can't have",
                        "the request has more than one Proxy-Authorization header",
                        "the request was refused"),
                EgressProxy.REFUSAL_REASONS);
        String src = java.nio.file.Files.readString(
                java.nio.file.Path.of("src/main/java/dev/jharness/net/EgressProxy.java"));
        var calls = java.util.regex.Pattern.compile(
                        "(?:\\brefuse\\(out, \\w+, \\d+, \"[^\"]*\", |\\brefusedEvent\\(\\w+, \\d+, |new (?:BadHead|ClientSide)\\()([^,)]+)")
                .matcher(src);
        int seen = 0;
        while (calls.find()) {
            seen++;
            assertTrue(
                    calls.group(1).matches("[A-Z_]+|e\\.getMessage\\(|why|given|reason"),
                    "a refusal reason that isn't one of the constants: " + calls.group());
        }
        assertTrue(seen >= 16, "found only " + seen + " refusals");
        // A long host is cut in the summary; a target that isn't a URL names none.
        String longHost = "h".repeat(200) + ".test";
        assertEquals(
                EgressProxy.SUMMARY_HOST_LENGTH,
                EgressProxy.summaryHost("CONNECT " + longHost + ":443 HTTP/1.1").length());
        assertEquals("a.test:80", EgressProxy.summaryHost("GET http://user:pw@a.test:80/secret?token=x HTTP/1.1"));
        assertNull(EgressProxy.summaryHost("GET /relative HTTP/1.1"));
    }

    /**
     * Spec 185 (re-review R1): clients such as the JDK's HttpClient and Maven send credentials only after a 407, so the
     * credential-less 407 is a normal challenge. A burst of those can't use up the log's budget for a wrong password.
     */
    @Test
    void challengesDontCrowdOutOtherRefusals() throws Exception {
        start("", true, null);
        proxy.nanos = () -> 0L;
        for (int i = 0; i < EgressProxy.REFUSALS_PER_MINUTE + 5; i++) {
            Socket c = client();
            c.getOutputStream().write("CONNECT a.test:443 HTTP/1.1\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
            readAll(c.getInputStream());
        }
        Socket c = client();
        c.getOutputStream()
                .write(("CONNECT b.test:443 HTTP/1.1\r\nProxy-Authorization: Basic "
                                + Base64.getEncoder().encodeToString("jharness:wrong".getBytes(StandardCharsets.UTF_8))
                                + "\r\n\r\n")
                        .getBytes(StandardCharsets.US_ASCII));
        assertTrue(readAll(c.getInputStream()).startsWith("HTTP/1.1 407"));
        assertTrue(
                events.stream()
                        .anyMatch(e -> e.type().equals("network.refused")
                                && e.body()
                                        .path("reason")
                                        .asText()
                                        .equals("the request's proxy credentials are not this session's")
                                && e.body().path("request").asText().equals("CONNECT b.test:443")),
                "the wrong password is logged on its own: " + types());
        proxy.close();
        Event summary = events.stream()
                .filter(e -> e.body().has("suppressed"))
                .findFirst()
                .orElseThrow(() -> new AssertionError(types()));
        assertEquals(5, summary.body().path("suppressed").asInt());
        assertTrue(
                summary.body().path("reason").asText().contains("the request came without proxy credentials"),
                summary.body().toString());
    }

    /** Spec 185 (re-review R2): a header line with no colon or no name is refused with a 400 and logged, not just closed. */
    @Test
    void headerLinesWithoutANameOrColonAreRefused() throws Exception {
        start("allow echo.test", true, null);
        for (String line : List.of("no colon here", ": x", auth().strip() + "\r\nbroken")) {
            Socket c = client();
            c.getOutputStream()
                    .write(("CONNECT echo.test:443 HTTP/1.1\r\n" + line + "\r\n\r\n")
                            .getBytes(StandardCharsets.ISO_8859_1));
            String resp = readAll(c.getInputStream());
            assertTrue(resp.startsWith("HTTP/1.1 400"), line + ": " + resp);
        }
        assertEquals(
                3,
                events.stream()
                        .filter(e -> e.type().equals("network.refused")
                                && e.body().path("status").asInt() == 400)
                        .count(),
                types().toString());
    }

    /** Spec 185 (review F1): a connection that ended leaves none of its sockets behind, on any path. */
    @Test
    void endedConnectionsLeaveNoSocketsBehind() throws Exception {
        ServerSocket up = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        closing.add(up);
        Thread.ofVirtual().start(() -> {
            while (true) {
                try (Socket s = up.accept()) {
                    InputStream in = s.getInputStream();
                    int b = in.read();
                    if (b == 'x') {
                        s.getOutputStream().write('x'); // a tunnel: echo one byte, then end it
                    } else {
                        int seen = 0; // the head ends at CR LF CR LF
                        while (b >= 0 && seen < 4) {
                            seen = (b == (seen % 2 == 0 ? '\r' : '\n')) ? seen + 1 : (b == '\r' ? 1 : 0);
                            b = seen < 4 ? in.read() : b;
                        }
                        s.getOutputStream()
                                .write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"
                                        .getBytes(StandardCharsets.US_ASCII));
                    }
                } catch (IOException e) {
                    return;
                }
            }
        });
        start("allow upstream.test:" + up.getLocalPort(), true, null);
        String get = "GET http://upstream.test:" + up.getLocalPort() + "/ HTTP/1.1\r\n" + auth() + "\r\n";
        for (int i = 0; i < 5; i++) {
            Socket c = client();
            c.getOutputStream().write(get.getBytes(StandardCharsets.US_ASCII));
            assertTrue(readAll(c.getInputStream()).endsWith("ok"), "plain request " + i);
            c.close();
        }
        for (int i = 0; i < 5; i++) {
            Socket c = client();
            c.getOutputStream()
                    .write(("CONNECT upstream.test:" + up.getLocalPort() + " HTTP/1.1\r\n" + auth() + "\r\nx")
                            .getBytes(StandardCharsets.US_ASCII));
            assertTrue(readAll(c.getInputStream()).endsWith("\r\n\r\nx"), "tunnel " + i);
            c.close();
        }
        Path sock = tmp.resolve("live.sock");
        proxy.serveUnix(sock);
        for (int i = 0; i < 5; i++) {
            try (var ch = java.nio.channels.SocketChannel.open(java.net.UnixDomainSocketAddress.of(sock))) {
                ch.write(java.nio.ByteBuffer.wrap(get.getBytes(StandardCharsets.US_ASCII)));
                assertTrue(
                        readAll(java.nio.channels.Channels.newInputStream(ch)).endsWith("ok"), "relayed request " + i);
            }
        }
        long end = System.nanoTime() + 5_000_000_000L;
        while (proxy.openConnections() > 0 && System.nanoTime() < end) {
            Thread.sleep(10); // real time: the connection threads finish after the client has its answer
        }
        assertEquals(0, proxy.openConnections(), "15 ended connections left sockets in the set");
    }

    /**
     * Spec 185 (review F2): a question answered "always" while the session closes still logs its allow, since the rule
     * was saved; the session's log closes only after the proxy.
     */
    @Test
    void anAlwaysAnsweredDuringCloseIsLogged() throws Exception {
        start("", true, op -> {
            Thread closer = Thread.ofVirtual().start(() -> proxy.close());
            try {
                closer.join();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return Prompter.Answer.ALWAYS;
        });
        assertNotNull(proxy.check("newhost.example", 443));
        assertEquals("allow newhost.example:443\n", Files.readString(tmp.resolve("ws/.jharness/network.rules")));
        assertEquals(List.of("network.asked", "network.allowed"), types());
    }

    /**
     * Spec 185: closing the proxy ends its open connections, and a relay that fails after the close logs nothing (the session
     * log is closed by then; a late write once put a file back into a folder being deleted).
     */
    @Test
    void closingEndsOpenConnectionsAndLogsNothingAfter() throws Exception {
        ServerSocket silent = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        closing.add(silent);
        List<Socket> accepted = new CopyOnWriteArrayList<>();
        Thread.ofVirtual().start(() -> {
            try {
                while (true) {
                    accepted.add(silent.accept());
                }
            } catch (IOException e) {
                // closed
            }
        });
        start("allow upstream.test:" + silent.getLocalPort(), true, null);
        Socket c = client();
        c.getOutputStream()
                .write(("GET http://upstream.test:" + silent.getLocalPort() + "/ HTTP/1.1\r\n" + auth() + "\r\n")
                        .getBytes(StandardCharsets.US_ASCII));
        long end = System.nanoTime() + 5_000_000_000L;
        while (accepted.isEmpty() && System.nanoTime() < end) {
            Thread.onSpinWait();
        }
        assertFalse(accepted.isEmpty(), "the request reached the upstream");
        proxy.close();
        int before = events.size();
        assertEquals(-1, c.getInputStream().read(), "the client's connection was closed with the proxy");
        for (Socket a : accepted) {
            a.close();
        }
        // Spec 202: every connection's thread has ended, so none can log anything later.
        Await.until("the connections' threads to end", Duration.ofSeconds(10), () -> proxy.openConnections() == 0);
        assertEquals(before, events.size(), "nothing logged after close: " + events.subList(before, events.size()));
    }

    /**
     * Spec 202: CI read 72 ('H', a 502's first byte) instead of the end of the connection above. close() closed the open
     * sockets in no set order; when the upstream one went first, the relay's failed read wrote a 502 to the client before
     * its socket closed. Here the upstream sockets close, the relay handles that, and only then the client's closes.
     * The old order was random, so this pins the fix's guard under the new order; it doesn't replay the old race.
     */
    @Test
    void closingNeverAnswersTheConnectionsItCuts() throws Exception {
        ServerSocket silent = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        closing.add(silent);
        java.util.concurrent.BlockingQueue<Socket> accepted = new java.util.concurrent.LinkedBlockingQueue<>();
        Thread.ofVirtual().start(() -> {
            try {
                while (true) {
                    accepted.add(silent.accept());
                }
            } catch (IOException e) {
                // closed
            }
        });
        start("allow upstream.test:" + silent.getLocalPort(), true, null);
        Socket c = client();
        c.getOutputStream()
                .write(("GET http://upstream.test:" + silent.getLocalPort() + "/ HTTP/1.1\r\n" + auth() + "\r\n")
                        .getBytes(StandardCharsets.US_ASCII));
        Socket up = accepted.poll(10, TimeUnit.SECONDS);
        assertNotNull(up, "the request reached the upstream");
        closing.add(up);
        Await.until("the client and upstream connections", () -> proxy.openConnections() == 2);
        proxy.afterUpstreamsClosed =
                () -> Await.until("the relay to handle the cut upstream", () -> proxy.openConnections() <= 1);
        int before = events.size();
        proxy.close();
        proxy.afterUpstreamsClosed = () -> {};
        assertEquals(-1, c.getInputStream().read(), "the client's connection only ended");
        Await.until("the connection's thread to end", () -> proxy.openConnections() == 0);
        assertEquals(before, events.size(), "nothing logged after close: " + events.subList(before, events.size()));
    }

    /** The same for a tunnel that is still connecting: its connect fails because of the close, which is no answer. */
    @Test
    void closingNeverAnswersATunnelThatIsStillConnecting() throws Exception {
        start("allow upstream.test", true, null);
        CountDownLatch connecting = new CountDownLatch(1);
        CountDownLatch cut = new CountDownLatch(1);
        proxy.beforeTunnelConnects = () -> {
            connecting.countDown();
            try {
                assertTrue(cut.await(30, TimeUnit.SECONDS), "the proxy closed the upstream sockets");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        };
        Socket c = client();
        c.getOutputStream()
                .write(("CONNECT upstream.test:443 HTTP/1.1\r\n" + auth() + "\r\n")
                        .getBytes(StandardCharsets.US_ASCII));
        assertTrue(connecting.await(10, TimeUnit.SECONDS), "the tunnel is about to connect");
        assertEquals(2, proxy.openConnections(), "the client's connection and the upstream one");
        proxy.afterUpstreamsClosed = () -> {
            cut.countDown();
            Await.until("the tunnel to handle its cut upstream", () -> proxy.openConnections() <= 1);
        };
        proxy.close();
        proxy.afterUpstreamsClosed = () -> {};
        assertEquals(-1, c.getInputStream().read(), "the client's connection only ended");
        Await.until("the connection's thread to end", () -> proxy.openConnections() == 0);
        assertFalse(types().contains("network.failed"), types().toString());
    }

    /** Tests change these two on their own proxy; every other proxy has the real limits. */
    @Test
    void aProxyStartsWithTheRealLimits() throws Exception {
        start("", true, null);
        assertEquals(30_000, proxy.bodyTimeoutMs);
        assertEquals(TimeUnit.SECONDS.toNanos(2), proxy.drainNanos);
    }

    /** Spec 185 (review F4): a body shorter than its Content-Length is the client's fault, not the host's. */
    @Test
    void aClientsShortBodyIsNotTheHostsFailure() throws Exception {
        Upstream up = new Upstream("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        start("allow upstream.test:" + up.port(), true, null);
        Socket c = client();
        c.getOutputStream()
                .write(("POST http://upstream.test:" + up.port() + "/ HTTP/1.1\r\n" + auth()
                                + "Content-Length: 10\r\n\r\nabc")
                        .getBytes(StandardCharsets.US_ASCII));
        c.shutdownOutput();
        String resp = readAll(c.getInputStream());
        assertTrue(resp.startsWith("HTTP/1.1 400"), resp);
        assertFalse(types().contains("network.failed"), types().toString());
        Event r = events.stream()
                .filter(e -> e.type().equals("network.refused"))
                .findFirst()
                .orElseThrow(() -> new AssertionError(types()));
        assertEquals(
                "the request body ended before its Content-Length",
                r.body().path("reason").asText());
    }

    /** Spec 185: the refusal event names where a request went, never a URL's user part, path or query. */
    @Test
    void refusalEventsLeaveOutWhatAUrlCanCarry() {
        assertEquals(
                "GET http://registry.npmjs.org",
                EgressProxy.requestSummary("GET http://u:secret@registry.npmjs.org/left-pad?token=t HTTP/1.1"));
        assertEquals("GET http://h.test:8080", EgressProxy.requestSummary("GET http://h.test:8080/x HTTP/1.1"));
        assertEquals(
                "CONNECT registry.npmjs.org:443",
                EgressProxy.requestSummary("CONNECT u:secret@registry.npmjs.org:443 HTTP/1.1"));
        assertEquals(
                "GET (a target that is not an absolute URL)",
                EgressProxy.requestSummary("GET /relative?token=t HTTP/1.1"));
        assertEquals("garbage", EgressProxy.requestSummary("garbage"));
        assertEquals(
                "GET http://x",
                EgressProxy.requestSummary("GET \u0001http://x\u0000 HTTP/1.1"),
                "control characters split, never kept");
    }

    /** Spec 185: an allowed host that can't be reached gets a 502 and a network.failed event. */
    @Test
    void anUnreachableAllowedHostIsLogged() throws Exception {
        int closed;
        try (ServerSocket s = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            closed = s.getLocalPort();
        }
        start("allow upstream.test", true, null);
        Socket c = client();
        c.getOutputStream()
                .write(("CONNECT upstream.test:" + closed + " HTTP/1.1\r\n" + auth() + "\r\n")
                        .getBytes(StandardCharsets.UTF_8));
        String resp = readAll(c.getInputStream());
        assertTrue(resp.startsWith("HTTP/1.1 502"), resp);
        Event f = events.stream()
                .filter(e -> e.type().equals("network.failed"))
                .findFirst()
                .orElseThrow(() -> new AssertionError(types()));
        assertEquals("upstream.test", f.body().path("host").asText());
        assertEquals(closed, f.body().path("port").asInt());
        assertFalse(f.body().path("reason").asText().isBlank());
    }

    @Test
    void plainHttpIsRelayedAsItArrives() throws Exception {
        Upstream up = new Upstream(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: keep-alive\r\n\r\ndata: one\n\n",
                "data: two\n\n");
        start("allow upstream.test:" + up.port(), true, null);
        Socket c = client();
        String body = "{\"q\":1}";
        c.getOutputStream()
                .write(("POST http://upstream.test:" + up.port() + "/v1/chat?x=1 HTTP/1.1\r\nHost: upstream.test:"
                                + up.port() + "\r\n" + auth() + "Connection: keep-alive\r\nContent-Length: "
                                + body.length() + "\r\n\r\n" + body)
                        .getBytes(StandardCharsets.UTF_8));
        InputStream in = c.getInputStream();
        BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.ISO_8859_1));
        List<String> head = new ArrayList<>();
        String line;
        while (!(line = r.readLine()).isEmpty()) {
            head.add(line);
        }
        assertEquals("HTTP/1.1 200 OK", head.getFirst());
        assertTrue(head.contains("Connection: close"), head.toString());
        assertFalse(head.contains("Connection: keep-alive"), head.toString());
        assertEquals("data: one", r.readLine(), "the first part arrives before the upstream sends the second");
        up.firstPartRead.countDown();
        assertEquals("", r.readLine());
        assertEquals("data: two", r.readLine());
        String req = up.requests.getFirst();
        assertTrue(req.startsWith("POST /v1/chat?x=1 HTTP/1.1\n"), req);
        assertFalse(req.toLowerCase(Locale.ROOT).contains("proxy-authorization"), req);
        assertTrue(req.contains("Connection: close") && !req.contains("keep-alive"), req);
        assertTrue(req.endsWith("\n" + body), req);
        Event allowed = events.stream()
                .filter(e -> e.type().equals("network.allowed"))
                .findFirst()
                .orElseThrow();
        assertEquals("upstream.test", allowed.body().get("host").asText());
        assertEquals("127.0.0.1", allowed.body().get("ip").asText());
        assertTrue(
                allowed.body().get("reason").asText().startsWith("allow upstream.test:" + up.port()),
                allowed.body().toString());
    }

    @Test
    void connectTunnelsBytesBothWays() throws Exception {
        ServerSocket echo = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        closing.add(echo);
        Thread.ofVirtual().start(() -> {
            try (Socket s = echo.accept()) {
                s.getInputStream().transferTo(s.getOutputStream());
            } catch (IOException e) {
                // done
            }
        });
        start("allow echo.test", true, null);
        Socket c = client();
        OutputStream out = c.getOutputStream();
        out.write(("CONNECT echo.test:" + echo.getLocalPort() + " HTTP/1.1\r\nHost: echo.test\r\n" + auth() + "\r\n")
                .getBytes(StandardCharsets.UTF_8));
        BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.ISO_8859_1));
        assertEquals("HTTP/1.1 200 Connection Established", r.readLine());
        assertEquals("", r.readLine());
        out.write("\u0016\u0003\u0001 binary-ish hello\n".getBytes(StandardCharsets.ISO_8859_1));
        out.flush();
        assertEquals("\u0016\u0003\u0001 binary-ish hello", r.readLine());
        assertEquals(List.of("network.allowed"), types());
    }

    @Test
    void blockedHostsGet403AndAnEvent() throws Exception {
        start("default deny\nallow *.example.com", true, null);
        for (String target : List.of(
                "CONNECT evil.test:443",
                "GET http://evil.test/x",
                "CONNECT rebind.example.com:443",
                "CONNECT bad.test:443",
                "CONNECT upstream.test:80")) {
            Socket c = client();
            c.getOutputStream()
                    .write((target + " HTTP/1.1\r\nHost: x\r\n" + auth() + "\r\n").getBytes(StandardCharsets.UTF_8));
            String resp = readAll(c.getInputStream());
            assertTrue(resp.startsWith("HTTP/1.1 403"), target + ": " + resp);
        }
        List<String> reasons = events.stream()
                .filter(e -> e.type().equals("network.blocked"))
                .map(e -> e.body().get("reason").asText())
                .toList();
        assertEquals(5, reasons.size(), reasons.toString());
        assertTrue(reasons.get(0).startsWith("default deny"), reasons.get(0));
        assertTrue(reasons.get(2).startsWith("built-in deny"), "DNS rebinding to a private address: " + reasons.get(2));
        assertEquals("cannot resolve bad.test", reasons.get(3));
        assertTrue(reasons.get(4).startsWith("built-in deny"), "loopback without an explicit allow: " + reasons.get(4));
        assertTrue(types().stream().noneMatch(t -> t.equals("network.allowed")));
    }

    @Test
    void badRequests() throws Exception {
        start("allow upstream.test", true, null);
        for (String req : List.of(
                "GET /relative HTTP/1.1\r\n",
                "CONNECT nohost HTTP/1.1\r\n",
                "garbage\r\n",
                "POST http://upstream.test/ HTTP/1.1\r\nTransfer-Encoding: chunked\r\n")) {
            Socket c = client();
            c.getOutputStream().write((req + auth() + "\r\n").getBytes(StandardCharsets.UTF_8));
            String resp = readAll(c.getInputStream());
            assertTrue(resp.startsWith("HTTP/1.1 400") || resp.startsWith("HTTP/1.1 411"), req + ": " + resp);
        }
        // Spec 185: each is logged with its status.
        List<Integer> statuses = events.stream()
                .filter(e -> e.type().equals("network.refused"))
                .map(e -> e.body().path("status").asInt())
                .toList();
        assertEquals(List.of(400, 400, 400, 411), statuses, types().toString());
    }

    // --- Ask (AC-06); check() decides without connecting ---------------------------------------

    @Test
    void onceAllowsForTheSession() throws Exception {
        AtomicInteger asked = new AtomicInteger();
        List<Operation> ops = new CopyOnWriteArrayList<>();
        start("", true, op -> {
            asked.incrementAndGet();
            ops.add(op);
            return Prompter.Answer.ONCE;
        });
        assertNotNull(proxy.check("api.example.com", 443));
        assertNotNull(proxy.check("api.example.com", 443));
        assertEquals(1, asked.get(), "asked once per session");
        assertEquals(Operation.Kind.NETWORK, ops.getFirst().kind());
        assertEquals("connect api.example.com:443", ops.getFirst().summary());
        assertEquals(List.of("network.asked", "network.allowed", "network.allowed"), types());
        assertEquals(java.util.Set.of("api.example.com:443"), proxy.sessionAllows());
        assertFalse(Files.exists(tmp.resolve("ws/.jharness/network.rules")), "once doesn't write the file");
    }

    @Test
    void alwaysAppendsToTheProjectFile() throws Exception {
        start("", true, op -> Prompter.Answer.ALWAYS);
        Files.createDirectories(tmp.resolve("ws/.jharness"));
        Files.writeString(tmp.resolve("ws/.jharness/network.rules"), "deny tracker.example.com");
        assertNotNull(proxy.check("API.example.com", 443));
        assertEquals(
                "deny tracker.example.com\nallow api.example.com:443\n",
                Files.readString(tmp.resolve("ws/.jharness/network.rules")));
        assertEquals(
                Rule.Action.ALLOW,
                proxy.rules()
                        .decide("api.example.com", 443, InetAddress.ofLiteral("93.184.216.34"))
                        .action(),
                "reloaded: the new rule decides now");
    }

    @Test
    void alwaysInAnUntrustedProjectIsWrittenButInactive() throws Exception {
        start("", false, op -> Prompter.Answer.ALWAYS);
        assertNotNull(proxy.check("api.example.com", 443), "allowed for this session");
        assertEquals("allow api.example.com:443\n", Files.readString(tmp.resolve("ws/.jharness/network.rules")));
        assertEquals(
                Rule.Action.ASK,
                proxy.rules()
                        .decide("api.example.com", 443, InetAddress.ofLiteral("93.184.216.34"))
                        .action(),
                "the line counts only once the project is trusted (D-047)");
    }

    @Test
    void denyAndHeadlessBlock() throws Exception {
        start("", true, op -> Prompter.Answer.DENY);
        assertNull(proxy.check("api.example.com", 443));
        assertEquals("denied by the user", blockedReason());
        proxy.close();
        events.clear();
        proxy = EgressProxy.start(
                () -> new NetworkRules(
                        RulesFile.empty(tmp.resolve("g")), RulesFile.empty(tmp.resolve("p")), true, List.of()),
                null,
                bus,
                () -> Origin.main(1),
                tmp.resolve("p"),
                EgressProxyTest::resolve);
        assertNull(proxy.check("api.example.com", 443), "no prompter (headless) blocks");
        assertEquals("no one could answer, as this run has no prompt", blockedReason(), "no user said no");
    }

    private String blockedReason() {
        return events.stream()
                .filter(e -> e.type().equals("network.blocked"))
                .findFirst()
                .orElseThrow()
                .body()
                .get("reason")
                .asText();
    }

    /** Spec 156: a Unix socket that can't be bound leaves no open channel behind, and a later serveUnix still works. */
    @Test
    void aUnixSocketThatCannotBeBoundIsClosed() throws Exception {
        start("", true, op -> Prompter.Answer.DENY);
        if (!(java.lang.management.ManagementFactory.getOperatingSystemMXBean()
                instanceof com.sun.management.UnixOperatingSystemMXBean os)) {
            return;
        }
        Path missing = tmp.resolve("no-such-folder/proxy.sock");
        long before = os.getOpenFileDescriptorCount();
        for (int i = 0; i < 200; i++) {
            assertThrows(IOException.class, () -> proxy.serveUnix(missing));
        }
        long grew = os.getOpenFileDescriptorCount() - before;
        assertTrue(grew < 50, "200 failed binds left " + grew + " descriptors open");
        Path sock = tmp.resolve("proxy.sock");
        proxy.serveUnix(sock);
        assertTrue(Files.exists(sock));
    }

    @Test
    void hostPortParsing() {
        assertEquals(new EgressProxy.HostPort("example.com", 443), EgressProxy.HostPort.parse("example.com:443", -1));
        assertEquals(new EgressProxy.HostPort("::1", 8443), EgressProxy.HostPort.parse("[::1]:8443", -1));
        assertNull(EgressProxy.HostPort.parse("example.com", -1));
        assertEquals(new EgressProxy.HostPort("example.com", 80), EgressProxy.HostPort.parse("example.com", 80));
        assertNull(EgressProxy.HostPort.parse("example.com:0", -1));
        assertNull(EgressProxy.HostPort.parse(":443", -1));
        assertEquals("[::1]:80", EgressProxy.key("::1", 80));
    }

    /**
     * Spec 193 (D-225): the upstream gets the checked target as Host, never the client's own Host, which could name another
     * site on the same address (domain fronting on a shared host).
     */
    @Test
    void plainHttpSendsTheCheckedHostNotTheClients() throws Exception {
        Upstream up = new Upstream("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        start("allow upstream.test:" + up.port(), true, null);
        Socket c = client();
        c.getOutputStream()
                .write(("GET http://upstream.test:" + up.port() + "/x HTTP/1.1\r\nHost: evil.example\r\n" + auth()
                                + "host: second.example\r\n\r\n")
                        .getBytes(StandardCharsets.US_ASCII));
        String resp = readAll(c.getInputStream());
        assertTrue(resp.startsWith("HTTP/1.1 200"), resp);
        String req = up.requests.getFirst();
        List<String> hosts = req.lines()
                .filter(l -> l.toLowerCase(Locale.ROOT).startsWith("host:"))
                .toList();
        assertEquals(List.of("Host: upstream.test:" + up.port()), hosts, req);
        assertFalse(
                up.heads.getFirst().replace("\r\n", "").matches("(?s).*[\r\n].*"),
                "no bare CR or LF: " + up.heads.getFirst());
    }

    @Test
    void theHostHeaderNamesTheDefaultPortAndIpv6TargetsAsTheUrlDoes() {
        assertEquals("upstream.test", EgressProxy.hostHeader(java.net.URI.create("http://upstream.test/a")));
        assertEquals(
                "upstream.test:8080", EgressProxy.hostHeader(java.net.URI.create("http://u:p@upstream.test:8080/a")));
        assertEquals("[::1]:81", EgressProxy.hostHeader(java.net.URI.create("http://[::1]:81/")));
    }

    /**
     * Spec 193 (D-225, RFC 9112 6.3): a Content-Length the proxy and the server could read differently is refused before any
     * rule or connection: twice, signed, negative, empty, with other characters, or too long.
     */
    @Test
    void ambiguousContentLengthsAreRefused() throws Exception {
        Upstream up = new Upstream("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        start("allow upstream.test:" + up.port(), true, null);
        List<String> bad = List.of(
                "Content-Length: 3\r\nContent-Length: 3\r\n",
                "Content-Length: 3\r\ncontent-length: 30\r\n",
                "Content-Length: +3\r\n",
                "Content-Length: -3\r\n",
                "Content-Length: \r\n",
                "Content-Length: 3 3\r\n",
                "Content-Length: 0x3\r\n",
                "Content-Length: 3,3\r\n",
                "Content-Length: 1234567890123456789\r\n");
        for (String cl : bad) {
            Socket c = client();
            c.getOutputStream()
                    .write(("POST http://upstream.test:" + up.port() + "/ HTTP/1.1\r\n" + auth() + cl + "\r\nabc")
                            .getBytes(StandardCharsets.US_ASCII));
            c.shutdownOutput();
            String resp = readAll(c.getInputStream());
            assertTrue(resp.startsWith("HTTP/1.1 400"), cl + ": " + resp);
        }
        assertEquals(List.of(), up.requests, "nothing reached the upstream");
        List<Event> refused = events.stream()
                .filter(e -> e.type().equals("network.refused")
                        && e.body().path("status").asInt() == 400)
                .toList();
        assertEquals(bad.size(), refused.size(), types().toString());
        assertTrue(
                refused.stream().allMatch(e -> e.body().path("reason").asText().contains("Content-Length")),
                refused.toString());
        assertFalse(types().contains("network.allowed"), "refused before the rules: " + types());
    }

    /**
     * Review R3 (RFC 9112 2.2, 2.3): a bare CR or LF inside the request line or a header line could smuggle a second Host or
     * a Transfer-Encoding to a lenient upstream, and a version other than HTTP/1.0 or HTTP/1.1 is not one the proxy speaks.
     * Each is refused with 400 and {@code network.refused}, and nothing reaches the upstream.
     */
    @Test
    void bareLineBreaksAndOtherVersionsAreRefused() throws Exception {
        Upstream up = new Upstream("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        start("allow upstream.test:" + up.port(), true, null);
        List<String[]> bad = List.of(
                new String[] {"HTTP/1.1", "X-A: a\nHost: other.vhost\r\n"},
                new String[] {"HTTP/1.1", "X-A: a\nTransfer-Encoding: chunked\r\n"},
                new String[] {"HTTP/1.1", "X-A: a\rHost: other.vhost\r\n"},
                new String[] {"HTTP/1.1\nHost: other.vhost", ""},
                new String[] {"HTTP/1.1\r", ""},
                new String[] {"HTTP/2.0", ""},
                new String[] {"HTTP/1.1x", ""},
                new String[] {"http/1.1", ""},
                new String[] {"HTTP/1", ""});
        for (String[] v : bad) {
            Socket c = client();
            c.getOutputStream()
                    .write(("GET http://upstream.test:" + up.port() + "/x " + v[0] + "\r\n" + auth() + v[1] + "\r\n")
                            .getBytes(StandardCharsets.ISO_8859_1));
            String resp = readAll(c.getInputStream());
            assertTrue(resp.startsWith("HTTP/1.1 400"), v[0] + " / " + v[1] + ": " + resp);
        }
        assertEquals(List.of(), up.requests, "nothing reached the upstream");
        List<Event> refused = events.stream()
                .filter(e -> e.type().equals("network.refused")
                        && e.body().path("status").asInt() == 400)
                .toList();
        assertEquals(bad.size(), refused.size(), types().toString());
        assertFalse(types().contains("network.allowed"), "refused before the rules: " + types());
        for (Event e : refused) {
            e.body()
                    .elements()
                    .forEachRemaining(
                            v -> assertFalse(v.asText().matches("(?s).*[\r\n].*"), "a line break logged: " + e.body()));
        }
    }

    /**
     * Review F3 (RFC 9110 5.5, 9.1): NUL and the other control characters are refused in header values (a tab is allowed)
     * and anywhere in the request line, and the method must be a token.
     */
    @Test
    void controlCharactersAndMethodsThatAreNotTokensAreRefused() throws Exception {
        Upstream up = new Upstream("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        start("allow upstream.test:" + up.port(), true, null);
        String url = "http://upstream.test:" + up.port() + "/x";
        List<String> bad = List.of(
                "GET " + url + " HTTP/1.1\r\nX-A: a\u0000b\r\n",
                "GET " + url + " HTTP/1.1\r\nX-A: a\u0001b\r\n",
                "GET " + url + " HTTP/1.1\r\nX-A: a\u000bb\r\n",
                "GET " + url + " HTTP/1.1\r\nX-A: a\u007fb\r\n",
                // Review R5 (third round): at a value's ends too, where only spaces and tabs are trimmed.
                "GET " + url + " HTTP/1.1\r\nX-A: \u000ba\r\n",
                "GET " + url + " HTTP/1.1\r\nX-A: a\u000c\r\n",
                "GET " + url + " HTTP/1.1\r\nX-A: a\u001c\r\n",
                "GET " + url + " HTTP/1.1\r\nX-A: \u001fa\r\n",
                "GET " + url + "\u0000y HTTP/1.1\r\n",
                "G@T " + url + " HTTP/1.1\r\n",
                "GE/T " + url + " HTTP/1.1\r\n",
                "G\u00e9T " + url + " HTTP/1.1\r\n");
        for (String head : bad) {
            int sp = head.indexOf("\r\n");
            Socket c = client();
            c.getOutputStream()
                    .write((head.substring(0, sp + 2) + auth() + head.substring(sp + 2) + "\r\n")
                            .getBytes(StandardCharsets.ISO_8859_1));
            String resp = readAll(c.getInputStream());
            assertTrue(resp.startsWith("HTTP/1.1 400"), head.replaceAll("\\p{Cntrl}", "?") + ": " + resp);
        }
        assertEquals(List.of(), up.requests, "nothing reached the upstream");
        assertEquals(
                bad.size(),
                events.stream()
                        .filter(e -> e.type().equals("network.refused")
                                && e.body().path("status").asInt() == 400)
                        .count(),
                types().toString());
        // A tab inside a value, and a byte of obs-text, are allowed.
        Socket c = client();
        c.getOutputStream()
                .write(("GET " + url + " HTTP/1.1\r\n" + auth() + "X-A: a\tb\u00e9\r\n\r\n")
                        .getBytes(StandardCharsets.ISO_8859_1));
        String resp = readAll(c.getInputStream());
        assertTrue(resp.startsWith("HTTP/1.1 200"), resp);
        assertTrue(up.heads.getFirst().contains("\r\nX-A: a\tb\u00e9\r\n"), up.heads.getFirst());
    }

    @Test
    void aPlainDigitContentLengthStillWorks() throws Exception {
        Upstream up = new Upstream("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        start("allow upstream.test:" + up.port(), true, null);
        Socket c = client();
        c.getOutputStream()
                .write(("POST http://upstream.test:" + up.port() + "/ HTTP/1.1\r\n" + auth()
                                + "Content-Length:  003 \r\n\r\nabc")
                        .getBytes(StandardCharsets.US_ASCII));
        assertTrue(readAll(c.getInputStream()).startsWith("HTTP/1.1 200"));
        assertTrue(up.requests.getFirst().endsWith("\nabc"), up.requests.getFirst());
    }

    /**
     * Spec 193: a request cut off by the proxy's own close is not the client's fault, so no {@code network.refused}. The body
     * is held: the upstream has read the head and the first 3 of 10 bytes, so the proxy waits in the body when it closes,
     * and the handler's refusal can only come after the close.
     */
    @Test
    void aBodyCutOffByClosingTheProxyLogsNoRefusal() throws Exception {
        ServerSocket upstream = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        closing.add(upstream);
        CountDownLatch bodyStarted = new CountDownLatch(1);
        Thread.ofVirtual().start(() -> {
            try (Socket a = upstream.accept()) {
                InputStream in = a.getInputStream();
                StringBuilder got = new StringBuilder();
                int b;
                while ((b = in.read()) >= 0) {
                    got.append((char) b);
                    if (got.toString().endsWith("\r\n\r\nabc")) {
                        bodyStarted.countDown();
                    }
                }
            } catch (IOException e) {
                // the proxy closed it
            }
        });
        start("allow upstream.test:" + upstream.getLocalPort(), true, null);
        Path sock = tmp.resolve("p.sock");
        proxy.serveUnix(sock);
        var ch = java.nio.channels.SocketChannel.open(java.net.UnixDomainSocketAddress.of(sock));
        closing.add(ch);
        ch.write(java.nio.ByteBuffer.wrap(("POST http://upstream.test:" + upstream.getLocalPort() + "/ HTTP/1.1\r\n"
                        + auth() + "Content-Length: 10\r\n\r\nabc")
                .getBytes(StandardCharsets.US_ASCII)));
        assertTrue(bodyStarted.await(10, TimeUnit.SECONDS), "the upstream got the head and the first bytes");
        proxy.close();
        Await.until("the connection ended", Duration.ofSeconds(10), () -> proxy.openConnections() == 0);
        assertFalse(types().contains("network.refused"), types().toString());
    }

    /**
     * Spec 193: the deterministic half of the test above. Which socket {@link EgressProxy#close} shuts first decides whether a
     * handler sees its body end while the proxy is closing, so this calls the refusal path directly once the proxy is closed.
     */
    @Test
    void aRefusalAfterCloseIsNotLogged() throws Exception {
        start("", true, null);
        proxy.close();
        proxy.refusedEvent(null, 400, "the request body ended before its Content-Length", "POST http://upstream.test/");
        assertFalse(types().contains("network.refused"), types().toString());
    }

    /**
     * A refusal reaches a client that is still sending its request: closing a connection with unread bytes resets it, and
     * the client then loses the answer. Repeated, as the loss is a race.
     */
    @Test
    void aRefusalAlwaysArrives() throws Exception {
        start("default deny\n", true, null);
        var cred = proxy.credentials();
        byte[] body = new byte[200_000];
        for (int i = 0; i < 300; i++) {
            // A client of its own each time: its first request meets the credential challenge as well.
            try (var http = java.net.http.HttpClient.newBuilder()
                    .proxy(java.net.ProxySelector.of(proxy.address()))
                    .version(java.net.http.HttpClient.Version.HTTP_1_1)
                    .authenticator(new java.net.Authenticator() {
                        @Override
                        protected java.net.PasswordAuthentication getPasswordAuthentication() {
                            return cred;
                        }
                    })
                    .build()) {
                var plain = http.send(
                        java.net.http.HttpRequest.newBuilder(java.net.URI.create("http://api.example.com/v1"))
                                .timeout(Duration.ofSeconds(20))
                                .POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(body))
                                .build(),
                        java.net.http.HttpResponse.BodyHandlers.discarding());
                assertEquals(403, plain.statusCode(), "http, run " + i);
                assertEquals(
                        "denied", plain.headers().firstValue(EgressProxy.DENIED).orElse(""), "http, run " + i);
            }
            try (Socket s = client()) {
                s.getOutputStream()
                        .write(("CONNECT api.example.com:443 HTTP/1.1\r\nHost: api.example.com:443\r\n" + auth()
                                        + "\r\n")
                                .getBytes(StandardCharsets.US_ASCII));
                assertTrue(readAll(s.getInputStream()).startsWith("HTTP/1.1 403 "), "https, run " + i);
            }
        }
    }

    /** What the proxy reads after a refusal is bounded in time: a client that trickles its body is cut off. */
    @Test
    void aTricklingBodyDoesNotHoldARefusalOpen() throws Exception {
        start("default deny\n", true, null);
        Socket s = client();
        OutputStream out = s.getOutputStream();
        out.write(("POST http://api.example.com/v1 HTTP/1.1\r\n" + auth() + "Content-Length: 1000000\r\n\r\n")
                .getBytes(StandardCharsets.US_ASCII));
        assertTrue(readAll(s.getInputStream()).startsWith("HTTP/1.1 403 "), "answered before the body came");
        long from = System.nanoTime();
        assertThrows(
                IOException.class,
                () -> {
                    while (System.nanoTime() - from < 20_000_000_000L) {
                        out.write('x');
                        Thread.sleep(50); // real time: a client that sends its body a byte at a time
                    }
                },
                "the proxy still reads");
        Await.until("the connection to end", () -> proxy.openConnections() == 0);
    }

    /** And bounded in bytes: a client that never stops sending is cut off. */
    @Test
    void anEndlessBodyDoesNotHoldARefusalOpen() throws Exception {
        start("default deny\n", true, null);
        Socket s = client();
        OutputStream out = s.getOutputStream();
        out.write(("POST http://api.example.com/v1 HTTP/1.1\r\n" + auth() + "Content-Length: 99999999999\r\n\r\n")
                .getBytes(StandardCharsets.US_ASCII));
        byte[] chunk = new byte[64 * 1024];
        long sent = 0;
        try {
            while (sent < 1L << 30) {
                out.write(chunk);
                sent += chunk.length;
            }
        } catch (IOException e) {
            // cut off
        }
        assertTrue(sent < 64L << 20, "the proxy took " + sent + " bytes");
        Await.until("the connection to end", () -> proxy.openConnections() == 0);
    }

    /** An "always" is never saved through a link in the project's folder; it counts for the session, and the user is told. */
    @Test
    void alwaysIsNotSavedThroughALink() throws Exception {
        for (boolean folder : new boolean[] {true, false}) {
            List<Operation> asked = new ArrayList<>();
            Path other = Files.createDirectories(tmp.resolve("other-" + folder));
            Path rules = Files.writeString(other.resolve("network.rules"), "# kept\n");
            Path dir = tmp.resolve("ws-" + folder + "/.jharness");
            Files.createDirectories(dir.getParent());
            if (folder) {
                Files.createSymbolicLink(dir, other);
            } else {
                Files.createDirectories(dir);
                Files.createSymbolicLink(dir.resolve("network.rules"), rules);
            }
            events.clear();
            EventBus own = new EventBus("s-link");
            own.subscribe(events::add);
            try (EgressProxy p = EgressProxy.start(
                    () -> new NetworkRules(
                            RulesFile.empty(rules), RulesFile.empty(dir.resolve("network.rules")), true, List.of()),
                    op -> {
                        asked.add(op);
                        return Prompter.Answer.ALWAYS;
                    },
                    own,
                    () -> Origin.main(1),
                    dir.resolve("network.rules"),
                    EgressProxyTest::resolve)) {
                assertNotNull(p.check("api.example.com", 443));
                assertEquals("# kept\n", Files.readString(rules), "nothing written through the link");
                assertNotNull(p.check("api.example.com", 443));
                assertEquals(1, asked.size(), "it counts for the session");
            }
            assertTrue(asked.getFirst().detail().path("always").asText().startsWith("for this session"), "" + asked);
            assertTrue(
                    events.stream()
                            .anyMatch(e -> e.type().equals("session.log_notice")
                                    && e.body().path("notice").asText().contains("this session only")),
                    "" + events);
        }
    }

    /** One "always" from a project's folder, whose files {@code meanwhile} changes while the question waits. */
    private String always(
            Path dir, boolean trusted, java.util.function.BooleanSupplier everywhere, Change meanwhile, String key)
            throws Exception {
        Path file = dir.resolve("network.rules");
        events.clear();
        EventBus own = new EventBus("s-always");
        own.subscribe(events::add);
        List<Operation> asked = new ArrayList<>();
        try (EgressProxy p = EgressProxy.start(
                () -> new NetworkRules(RulesFile.empty(file), RulesFile.load(file), trusted, List.of()),
                op -> {
                    asked.add(op);
                    try {
                        meanwhile.run();
                    } catch (IOException e) {
                        throw new java.io.UncheckedIOException(e);
                    }
                    return Prompter.Answer.ALWAYS;
                },
                own,
                () -> Origin.main(1),
                file,
                EgressProxyTest::resolve)) {
            p.rulesCountEverywhere(everywhere);
            assertNotNull(p.check(key, 443));
            assertNotNull(p.check(key, 443));
        }
        assertEquals(1, asked.size(), "it counts for the session");
        return asked.getFirst().detail().path("always").asText("for this project");
    }

    private interface Change {
        void run() throws IOException;
    }

    private String notices() {
        return events.stream()
                .filter(e -> e.type().equals("session.log_notice"))
                .map(e -> e.body().path("notice").asText())
                .collect(java.util.stream.Collectors.joining("\n"));
    }

    /** The question said "for this session": a yes saves nothing, even when the link it was about is gone by then. */
    @Test
    void aYesForTheSessionIsNotSavedOnceTheLinkIsGone() throws Exception {
        Path other = Files.createDirectories(tmp.resolve("elsewhere"));
        Path dir = Files.createDirectories(tmp.resolve("ws-gone")).resolve(".jharness");
        Files.createSymbolicLink(dir, other);
        String said = always(
                dir,
                true,
                () -> false,
                () -> {
                    Files.delete(dir);
                    Files.createDirectories(dir);
                },
                "api.example.com");
        assertTrue(said.startsWith("for this session"), said);
        assertFalse(Files.exists(dir.resolve("network.rules")), "nothing saved for the project");
        assertTrue(notices().contains("this session only"), notices());
    }

    /** The question said "for this project": a yes is never saved for every project. */
    @Test
    void aYesForTheProjectIsNotSavedForEveryProject() throws Exception {
        Path dir = Files.createDirectories(tmp.resolve("ws-wider/.jharness"));
        boolean[] everywhere = new boolean[1];
        String said = always(dir, true, () -> everywhere[0], () -> everywhere[0] = true, "api.example.com");
        assertEquals("for this project", said);
        assertFalse(Files.exists(dir.resolve("network.rules")), "nothing saved");
        assertTrue(notices().contains("this session only"), notices());
    }

    /** A saved rule in a file that doesn't load: the notice says it was saved, and what keeps it from counting. */
    @Test
    void aSavedRuleInAFileThatDoesNotLoadIsNotCalledUnsaved() throws Exception {
        Path dir = Files.createDirectories(tmp.resolve("ws-bad/.jharness"));
        Path file = dir.resolve("network.rules");
        always(dir, true, () -> false, () -> Files.writeString(file, "frobnicate\n"), "api.example.com");
        assertEquals("frobnicate\nallow api.example.com:443\n", Files.readString(file));
        assertFalse(notices().contains("wasn't saved"), notices());
        assertTrue(notices().contains("was saved to " + file), notices());
    }

    /** An untrusted project's allow lines don't count yet, so the question doesn't promise that they do. */
    @Test
    void alwaysInAnUntrustedProjectSaysItWaitsForTrust() throws Exception {
        Path dir = Files.createDirectories(tmp.resolve("ws-untrusted/.jharness"));
        assertEquals(
                "for this project, once you trust it", always(dir, false, () -> false, () -> {}, "api.example.com"));
        assertEquals("allow api.example.com:443\n", Files.readString(dir.resolve("network.rules")));
    }
}
