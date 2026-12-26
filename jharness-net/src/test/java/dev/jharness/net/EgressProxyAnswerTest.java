package dev.jharness.net;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Whatever the proxy answers by itself reaches the client whole, also when the client is still sending its body: a
 * connection closed with unread bytes is reset, and the client then often loses the answer.
 */
class EgressProxyAnswerTest {

    /** More than the proxy's first read takes (8 KB) and less than the sockets hold, so sending it never waits. */
    private static final int SMALL = 48 * 1024;

    /** More than the sockets' buffers hold, so it can be sent only while the proxy reads; under the drain's limit. */
    private static final int LARGE = 12 << 20;

    @TempDir
    Path tmp;

    final EventBus bus = new EventBus("s-answer");
    final List<Event> events = new CopyOnWriteArrayList<>();
    final List<AutoCloseable> closing = new ArrayList<>();
    /** The proxy resolves a host, and so gets on with the request, only once this is open. */
    final CountDownLatch gate = new CountDownLatch(1);

    EgressProxy proxy;

    @BeforeEach
    void start() throws Exception {
        Path g = tmp.resolve("home/.jharness/network.rules");
        Path p = tmp.resolve("ws/.jharness/network.rules");
        Files.createDirectories(g.getParent());
        Files.writeString(g, "allow upstream.test\ndeny denied.test\n");
        bus.subscribe(events::add);
        proxy = EgressProxy.start(
                () -> new NetworkRules(RulesFile.load(g), RulesFile.load(p), true, List.of()),
                op -> Prompter.Answer.DENY,
                bus,
                () -> Origin.main(1),
                p,
                host -> {
                    try {
                        assertTrue(gate.await(30, TimeUnit.SECONDS), "the test opened the gate");
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    }
                    return new InetAddress[] {InetAddress.getLoopbackAddress()};
                });
        // The tests end the drain by sending all or by closing, never by its time, which a busy machine could use up.
        proxy.drainNanos = TimeUnit.SECONDS.toNanos(60);
    }

    @AfterEach
    void tearDown() throws Exception {
        for (AutoCloseable c : closing) {
            c.close();
        }
        proxy.close();
    }

    private Socket client() throws IOException {
        Socket s = new Socket(proxy.address().getAddress(), proxy.address().getPort());
        s.setSoTimeout(30_000);
        closing.add(s);
        return s;
    }

    private String auth() {
        var c = proxy.credentials();
        return "Proxy-Authorization: Basic "
                + Base64.getEncoder()
                        .encodeToString(
                                (c.getUserName() + ":" + new String(c.getPassword())).getBytes(StandardCharsets.UTF_8))
                + "\r\n";
    }

    private String post(int port, int length) {
        return "POST http://upstream.test:" + port + "/v1 HTTP/1.1\r\n" + auth() + "Content-Length: " + length
                + "\r\n\r\n";
    }

    private static void send(Socket s, String head, int body) throws IOException {
        byte[] h = head.getBytes(StandardCharsets.ISO_8859_1);
        byte[] all = Arrays.copyOf(h, h.length + body);
        Arrays.fill(all, h.length, all.length, (byte) 'x');
        s.getOutputStream().write(all);
        s.getOutputStream().flush();
    }

    /** Reads to the end of the connection; a reset throws. */
    private static String answer(Socket s) throws IOException {
        return new String(s.getInputStream().readAllBytes(), StandardCharsets.ISO_8859_1);
    }

    private static int refusedPort() throws IOException {
        try (ServerSocket s = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            return s.getLocalPort();
        }
    }

    /** An upstream that reads the request's head and then resets the connection. */
    private int resettingUpstream() throws IOException {
        ServerSocket server = new ServerSocket();
        server.setReceiveBufferSize(16 * 1024);
        server.bind(new java.net.InetSocketAddress(InetAddress.getLoopbackAddress(), 0));
        closing.add(server);
        Thread.ofVirtual().start(() -> {
            try (Socket s = server.accept()) {
                InputStream in = s.getInputStream();
                StringBuilder head = new StringBuilder();
                int b;
                while (head.indexOf("\r\n\r\n") < 0 && (b = in.read()) >= 0) {
                    head.append((char) b);
                }
                s.setSoLinger(true, 0);
            } catch (IOException e) {
                // the test ends
            }
        });
        return server.getLocalPort();
    }

    private long count(String type) {
        return events.stream().filter(e -> e.type().equals(type)).count();
    }

    private static void assertWhole502(String r, String says) {
        assertTrue(r.startsWith("HTTP/1.1 502 Bad Gateway\r\n"), r);
        assertTrue(r.contains(says) && r.endsWith("\n"), r);
    }

    // Part of the body is there, unread, before the proxy answers, and the client goes on sending after it.

    @Test
    void aFailedConnectionsAnswerArrivesThoughTheBodyWasNotRead() throws Exception {
        int port = refusedPort();
        Socket s = client();
        send(s, post(port, SMALL + LARGE), SMALL);
        gate.countDown();
        assertWhole502(answer(s), "cannot reach upstream.test:" + port + ": Connection refused");
        send(s, "", LARGE);
        assertEquals(1, count("network.failed"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"upstream.test", "denied.test"})
    void aFailedOrDeniedTunnelsAnswerArrivesThoughTheClientSentAhead(String host) throws Exception {
        int port = refusedPort();
        Socket s = client();
        send(s, "CONNECT " + host + ":" + port + " HTTP/1.1\r\n" + auth() + "\r\n", SMALL);
        gate.countDown();
        String r = answer(s);
        assertTrue(r.startsWith(host.equals("denied.test") ? "HTTP/1.1 403 " : "HTTP/1.1 502 "), r);
        assertTrue(r.contains("\r\n\r\n"), r);
        send(s, "", LARGE);
    }

    /** The Linux sandbox reaches the proxy through its Unix socket, whose relay must carry the answer and the rest too. */
    @Test
    void aFailedConnectionsAnswerArrivesThroughTheUnixSocket() throws Exception {
        Path sock = tmp.resolve("proxy.sock");
        proxy.serveUnix(sock);
        int port = refusedPort();
        try (var ch = java.nio.channels.SocketChannel.open(java.net.UnixDomainSocketAddress.of(sock))) {
            byte[] head = post(port, SMALL + LARGE).getBytes(StandardCharsets.ISO_8859_1);
            OutputStream out = java.nio.channels.Channels.newOutputStream(ch);
            out.write(head);
            out.write(new byte[SMALL]);
            gate.countDown();
            String r = new String(
                    java.nio.channels.Channels.newInputStream(ch).readAllBytes(), StandardCharsets.ISO_8859_1);
            assertWhole502(r, "cannot reach upstream.test:" + port + ": Connection refused");
            out.write(new byte[LARGE]);
        }
        assertEquals(1, count("network.failed"));
    }

    // The upstream fails while the body is on its way.

    @Test
    void anAnswerArrivesWhenTheServerResetsInsideTheBody() throws Exception {
        gate.countDown();
        int port = resettingUpstream();
        Socket s = client();
        send(s, post(port, LARGE), LARGE);
        assertWhole502(answer(s), "cannot reach upstream.test:" + port + ": ");
        assertEquals(1, count("network.failed"));
        // The client keeps its side open: the proxy ends the connection because it has read the whole body.
        Await.until("the connection to end", Duration.ofSeconds(30), () -> proxy.openConnections() == 0);
    }

    // The client reads the whole answer first and then sends the rest: the answer never waits for the body.

    @Test
    void theAnswerToAFailedConnectionGoesOutBeforeTheBodyIsRead() throws Exception {
        gate.countDown();
        int port = refusedPort();
        Socket s = client();
        send(s, post(port, LARGE), 0);
        assertWhole502(answer(s), "cannot reach upstream.test:" + port + ": Connection refused");
        send(s, "", LARGE);
    }

    @Test
    void aClientThatStalledGetsItsAnswerAndMaySendTheRest() throws Exception {
        gate.countDown();
        try (ServerSocket upstream = new ServerSocket(0, 50, InetAddress.getLoopbackAddress())) {
            proxy.bodyTimeoutMs = 50;
            Socket s = client();
            send(s, post(upstream.getLocalPort(), LARGE), 3);
            String r = answer(s);
            assertTrue(r.startsWith("HTTP/1.1 400 "), r);
            send(s, "", LARGE - 3);
            assertEquals(1, count("network.refused"));
            assertEquals(0, count("network.failed"), "the host did nothing wrong");
        }
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "400 POST http://upstream.test/ HTTP/1.1\r\nAUTHBad Name: x\r\nContent-Length: LARGE\r\n\r\n",
                "400 POST http://upstream.test/ HTTP/1.1\r\nAUTHX: a\u0001b\r\nContent-Length: LARGE\r\n\r\n",
                "400 P@ST http://upstream.test/ HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
                "400 POST http://upstream.test/ HTTP/3\r\nAUTHContent-Length: LARGE\r\n\r\n",
                "400 POST http://upstream.test/ a HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
                "400 POST /relative HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
                "400 POST http://up{stream/ HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
                "400 POST http:///x HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
                "400 POST http://upstream.test/ HTTP/1.1\r\nAUTHContent-Length: 1\r\nContent-Length: LARGE\r\n\r\n",
                "400 POST http://upstream.test/ HTTP/1.1\r\nAUTHContent-Length: +LARGE\r\n\r\n",
                "411 POST http://upstream.test/ HTTP/1.1\r\nAUTHTransfer-Encoding: chunked\r\n\r\n",
                "400 CONNECT upstream.test HTTP/1.1\r\nAUTH\r\n",
                "403 CONNECT denied.test:443 HTTP/1.1\r\nAUTH\r\n",
                "403 POST http://denied.test/ HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
                "407 POST http://upstream.test/ HTTP/1.1\r\nContent-Length: LARGE\r\n\r\n",
            })
    void everyRefusalArrivesAndTheClientMaySendTheRest(String c) throws Exception {
        gate.countDown();
        Socket s = client();
        send(s, c.substring(4).replace("AUTH", auth()).replace("LARGE", "" + LARGE), 0);
        String r = answer(s);
        assertTrue(r.startsWith("HTTP/1.1 " + c.substring(0, 4)), r);
        send(s, "", LARGE);
    }

    // The drain's limits.

    /** The client keeps its side open and sends nothing more: only the drain's time ends the connection. */
    @ParameterizedTest
    @ValueSource(
            strings = {
                "POST http://upstream.test:PORT/ HTTP/1.1\r\nAUTHContent-Length: 9\r\n\r\n",
                "POST http://upstream.test:PORT/ HTTP/1.1\r\nAUTHTransfer-Encoding: chunked\r\n\r\n",
                "CONNECT upstream.test:PORT HTTP/1.1\r\nAUTH\r\n",
                "CONNECT upstream.test:PORT HTTP/1.1\r\n\r\n",
            })
    void aSilentClientIsLetGoWhenTheTimeIsUp(String c) throws Exception {
        gate.countDown();
        proxy.drainNanos = TimeUnit.MILLISECONDS.toNanos(50);
        Socket s = client();
        send(s, c.replace("AUTH", auth()).replace("PORT", "" + refusedPort()), 0);
        assertTrue(answer(s).startsWith("HTTP/1.1 "));
        Await.until("the connection to end", Duration.ofSeconds(30), () -> proxy.openConnections() == 0);
    }

    @Test
    void closingTheProxyCutsAConnectionItStillReads() throws Exception {
        gate.countDown();
        Socket s = client();
        send(s, post(refusedPort(), 9), 0);
        assertTrue(answer(s).startsWith("HTTP/1.1 502 "));
        assertEquals(1, proxy.openConnections(), "the proxy waits for the body");
        proxy.close();
        Await.until("the connection to end", Duration.ofSeconds(30), () -> proxy.openConnections() == 0);
    }

    @Test
    void theDrainsLimitsStay() {
        assertEquals(TimeUnit.SECONDS.toNanos(2), EgressProxy.DRAIN_NANOS);
        assertEquals(16 << 20, EgressProxy.DRAIN_BYTES);
    }

    /** A body that records how much of it was read, and fails when more is asked for than it has. */
    private static final class Counted extends InputStream {
        final long size;
        long read;

        Counted(long size) {
            this.size = size;
        }

        @Override
        public int read() {
            throw new AssertionError("read in blocks");
        }

        @Override
        public int read(byte[] b, int off, int len) {
            assertTrue(read < size, "asked for more than the client declared, which would wait until the time is up");
            int n = (int) Math.min(len, size - read);
            read += n;
            return n;
        }
    }

    private static final class QuietSocket extends Socket {
        @Override
        public void shutdownOutput() {
            // no connection here
        }

        @Override
        public void setSoTimeout(int ms) {
            // no connection here
        }
    }

    private static EgressProxy.Body body(InputStream in, String... headers) {
        EgressProxy.Body b = new EgressProxy.Body(in);
        b.declaredBy(new EgressProxy.Head(
                "POST http://h.test/ HTTP/1.1",
                Arrays.stream(headers).map(h -> h.split(": ")).toList()));
        return b;
    }

    @Test
    void theDrainReadsOnlyWhatIsLeftOfABodyThatWasPartlyRelayed() throws Exception {
        Counted in = new Counted(100_000);
        EgressProxy.Body b = body(in, "Content-Length: 100000");
        OutputStream breaks = new OutputStream() {
            int writes;

            @Override
            public void write(int x) {
                throw new AssertionError("written in blocks");
            }

            @Override
            public void write(byte[] x, int off, int len) throws IOException {
                if (++writes == 3) {
                    throw new IOException("the server went away");
                }
            }
        };
        assertEquals(
                "the server went away",
                assertThrows(IOException.class, () -> b.copyTo(breaks)).getMessage());
        assertEquals(3 * 8192, in.read);
        try (Socket s = new QuietSocket()) {
            b.drain(s, TimeUnit.SECONDS.toNanos(60));
        }
        assertEquals(100_000, in.read);
    }

    @ParameterizedTest
    @ValueSource(strings = {"Content-Length: 999999999", "Transfer-Encoding: chunked", "Content-Length: x"})
    void theDrainStopsAtItsLimitOfBytes(String header) throws Exception {
        Counted in = new Counted(Long.MAX_VALUE);
        try (Socket s = new QuietSocket()) {
            body(in, header).drain(s, TimeUnit.SECONDS.toNanos(60));
        }
        assertEquals(EgressProxy.DRAIN_BYTES, in.read);
    }

    @Test
    void aServerThatClosesWithoutAnAnswerIsLoggedOnce() throws Exception {
        gate.countDown();
        try (ServerSocket upstream = new ServerSocket(0, 50, InetAddress.getLoopbackAddress())) {
            Socket s = client();
            send(s, post(upstream.getLocalPort(), 3), 3);
            try (Socket u = upstream.accept()) {
                // Everything the proxy sends is read, so this close is a plain end, not a reset.
                u.setSoTimeout(30_000);
                StringBuilder got = new StringBuilder();
                while (!got.toString().endsWith("\r\n\r\nxxx")) {
                    got.append((char) u.getInputStream().read());
                }
            }
            assertWhole502(answer(s), ": the server closed the connection without an answer");
            assertEquals(1, count("network.failed"));
        }
    }
}
