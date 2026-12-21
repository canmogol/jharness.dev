package dev.jharness.net;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.security.Prompter;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.function.Consumer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 163: the egress proxy when the server behind it fails: refused, reset mid-answer, closed without an answer, or
 * silent; and when its Unix socket can't be bound. The client always gets an answer it can read or a clean cut, never a
 * 502 inside a body it already started reading.
 */
class EgressProxyChaosTest {

    @TempDir
    Path tmp;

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

    private void start() throws Exception {
        Path g = tmp.resolve("home/.jharness/network.rules");
        Path p = tmp.resolve("ws/.jharness/network.rules");
        Files.createDirectories(g.getParent());
        Files.writeString(g, "allow upstream.test\n");
        proxy = EgressProxy.start(
                () -> new NetworkRules(RulesFile.load(g), RulesFile.load(p), true, List.of()),
                op -> Prompter.Answer.DENY,
                new EventBus("s-chaos"),
                () -> Origin.main(1),
                p,
                EgressProxyTest::resolve);
    }

    private String auth() {
        var c = proxy.credentials();
        return "Proxy-Authorization: Basic "
                + Base64.getEncoder()
                        .encodeToString(
                                (c.getUserName() + ":" + new String(c.getPassword())).getBytes(StandardCharsets.UTF_8))
                + "\r\n";
    }

    /** Sends one request through the proxy and reads to the end of the connection. */
    private String through(String request) throws IOException {
        try (Socket s = new Socket(proxy.address().getAddress(), proxy.address().getPort())) {
            s.setSoTimeout(15_000);
            s.getOutputStream().write(request.getBytes(StandardCharsets.ISO_8859_1));
            s.getOutputStream().flush();
            InputStream in = s.getInputStream();
            java.io.ByteArrayOutputStream got = new java.io.ByteArrayOutputStream();
            byte[] b = new byte[8192];
            try {
                int n;
                while ((n = in.read(b)) > 0) {
                    got.write(b, 0, n);
                }
            } catch (java.net.SocketException e) {
                // A reset passed on: what arrived before it is the answer.
            }
            return got.toString(StandardCharsets.ISO_8859_1);
        }
    }

    private String get(int port) throws IOException {
        return through("GET http://upstream.test:" + port + "/x HTTP/1.1\r\nHost: upstream.test\r\n" + auth() + "\r\n");
    }

    /** An upstream that reads the request head, then does {@code then} with its socket. */
    private int upstream(Consumer<Socket> then) throws IOException {
        ServerSocket server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        closing.add(server);
        Thread.ofVirtual().start(() -> {
            try (Socket s = server.accept()) {
                InputStream in = s.getInputStream();
                int a = 0;
                int b = 0;
                int c = 0;
                int d;
                while ((d = in.read()) >= 0 && !(a == '\r' && b == '\n' && c == '\r' && d == '\n')) {
                    a = b;
                    b = c;
                    c = d;
                }
                then.accept(s);
            } catch (IOException e) {
                // test ends
            }
        });
        return server.getLocalPort();
    }

    private static void write(Socket s, String text) {
        try {
            OutputStream out = s.getOutputStream();
            out.write(text.getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
        } catch (IOException e) {
            // the proxy went away
        }
    }

    private static void reset(Socket s) {
        try {
            s.setSoLinger(true, 0);
            s.close();
        } catch (IOException e) {
            // closed
        }
    }

    private static int refusedPort() throws IOException {
        try (ServerSocket s = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            return s.getLocalPort();
        }
    }

    @Test
    void aRefusedUpstreamGetsA502ThatSaysSo() throws Exception {
        start();
        int port = refusedPort();
        String r = get(port);
        assertTrue(r.startsWith("HTTP/1.1 502 Bad Gateway\r\n"), r);
        assertTrue(r.contains("\r\nX-JHarness-Proxy: upstream\r\n"), r);
        assertTrue(
                r.endsWith("jharness egress proxy: cannot reach upstream.test:" + port + ": Connection refused\n"), r);
        int at = r.indexOf("Content-Length: ") + "Content-Length: ".length();
        int length = Integer.parseInt(r.substring(at, r.indexOf("\r\n", at)));
        assertEquals(r.length() - r.indexOf("\r\n\r\n") - 4, length, "the length matches the body");
    }

    @Test
    void aRefusedTunnelGetsA502ThatSaysSo() throws Exception {
        start();
        int port = refusedPort();
        String r = through("CONNECT upstream.test:" + port + " HTTP/1.1\r\nHost: upstream.test\r\n" + auth() + "\r\n");
        assertTrue(r.startsWith("HTTP/1.1 502 Bad Gateway\r\n"), r);
        assertTrue(r.contains("cannot reach upstream.test:" + port + ": Connection refused"), r);
    }

    @Test
    void anUpstreamResetMidBodyIsACutNotA502InTheBody() throws Exception {
        start();
        int port = upstream(s -> {
            write(s, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: one\n\n");
            reset(s);
        });
        String r = get(port);
        assertTrue(r.startsWith("HTTP/1.1 200 OK\r\n"), r);
        assertTrue(r.endsWith("data: one\n\n"), r);
        assertFalse(r.contains("502"), "no second status line inside the body: " + r);
    }

    @Test
    void anUpstreamThatClosesWithoutAnAnswerGetsA502() throws Exception {
        start();
        int port = upstream(s -> {
            // closes at once
        });
        String r = get(port);
        assertTrue(r.startsWith("HTTP/1.1 502 Bad Gateway\r\n"), r);
        assertTrue(
                r.contains(
                        "cannot reach upstream.test:" + port + ": the server closed the connection without an answer"),
                r);
    }

    @Test
    void anUpstreamThatResetsInsideItsHeadGetsA502() throws Exception {
        start();
        int port = upstream(s -> {
            write(s, "HTTP/1.1 200 OK\r\nContent-Ty");
            reset(s);
        });
        String r = get(port);
        assertTrue(r.startsWith("HTTP/1.1 502 Bad Gateway\r\n"), r);
        assertTrue(r.contains("cannot reach upstream.test:" + port + ": "), r);
    }

    @Test
    void aSlowUpstreamIsRelayedAsItArrives() throws Exception {
        start();
        int port = upstream(s -> {
            write(s, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n");
            for (int i = 0; i < 5; i++) {
                write(s, "data: " + i + "\n\n");
                java.util.concurrent.locks.LockSupport.parkNanos(200_000_000L);
            }
        });
        long t0 = System.nanoTime();
        String r = get(port);
        assertTrue(r.endsWith("data: 0\n\ndata: 1\n\ndata: 2\n\ndata: 3\n\ndata: 4\n\n"), r);
        assertTrue(System.nanoTime() - t0 >= 800_000_000L, "it waited for the slow server");
    }

    @Test
    void aBadGatewayNamesTheFailureOnOneLine() throws Exception {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        EgressProxy.badGateway(out, "h.test:1", new java.net.SocketException());
        assertTrue(
                out.toString(StandardCharsets.UTF_8)
                        .endsWith("\r\n\r\njharness egress proxy: cannot reach h.test:1: SocketException\n"),
                out.toString(StandardCharsets.UTF_8));
        out.reset();
        EgressProxy.badGateway(out, "h.test:1", new IOException("two\r\nlines\nhere"));
        String r = out.toString(StandardCharsets.UTF_8);
        assertTrue(r.endsWith("cannot reach h.test:1: two lines here\n"), r);
        assertTrue(
                r.contains("Content-Length: "
                        + "jharness egress proxy: cannot reach h.test:1: two lines here\n".length() + "\r\n"),
                r);
    }

    @Test
    void aUnixSocketThatCannotBeBoundLeavesTheTcpListenerWorking() throws Exception {
        start();
        assertThrows(IOException.class, () -> proxy.serveUnix(tmp.resolve("missing/proxy.sock")));
        int port = upstream(s -> write(s, "HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n"));
        assertTrue(get(port).startsWith("HTTP/1.1 204 No Content\r\n"));
    }
}
