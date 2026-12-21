package dev.jharness.testing;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Spec 163: a raw-socket server on 127.0.0.1 that fails the way real servers do, for chaos tests of the model providers,
 * the MCP client and the egress proxy. Each connection takes the next queued {@link Fault}; with none queued it is reset.
 * In the events test jar so every module's tests can use it; never part of the product.
 */
public final class ChaosServer implements AutoCloseable {

    /** What one connection does after the request has been read. */
    public sealed interface Fault {}

    /** A full HTTP response, closed after the body. */
    public record Respond(int status, String contentType, String body, List<String> headers) implements Fault {}

    /** Response headers and {@code prefix}, then a TCP reset: a stream that drops mid-reply. */
    public record DropAfter(String contentType, String prefix) implements Fault {}

    /** Response headers and {@code prefix}, then silence until {@link #close} or {@code ms} pass: a stalled stream. */
    public record StallAfter(String contentType, String prefix, long ms) implements Fault {}

    /** No response at all for {@code ms}: a server that accepted and hangs. */
    public record Silent(long ms) implements Fault {}

    /** Raw bytes that are not HTTP (each char one byte, ISO-8859-1), then a close. */
    public record Garbage(String bytes) implements Fault {}

    /** Response headers, then {@code bytes} of {@code fill} with no newline, as fast as the client reads. */
    public record Flood(String contentType, long bytes, char fill) implements Fault {}

    /** A reset as soon as the request is read. */
    public record Reset() implements Fault {}

    /** Spec 066's context window probes: answered 404, like a server without them, and not counted as requests. */
    static final java.util.Set<String> PROBES =
            java.util.Set.of("/v1/models", "/props", "/api/v0/models", "/api/v1/models", "/api/ps", "/api/show");

    private final ServerSocket server;
    private final Deque<Fault> faults = new ArrayDeque<>();
    private final List<String> requests = new CopyOnWriteArrayList<>();
    private final AtomicInteger open = new AtomicInteger();
    private final CountDownLatch closed = new CountDownLatch(1);
    private final List<Socket> sockets = new CopyOnWriteArrayList<>();
    private final Thread acceptor;

    public ChaosServer() throws IOException {
        server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        acceptor = Thread.ofPlatform().daemon().name("chaos-server").start(this::accept);
    }

    /** The ports {@link #refusedUrl} picks from: below the range the kernel hands out for port 0 (Linux 32768, macOS 49152). */
    static final int REFUSED_FROM = 20_000;

    static final int REFUSED_TO = 30_000;

    /**
     * A URL on 127.0.0.1 where nothing listens: a connection there is refused. The port is outside the range a
     * server asking for port 0 gets, so another test's server can't take it in the meantime and answer instead.
     */
    public static String refusedUrl() {
        for (int i = 0; i < 100; i++) {
            int port = REFUSED_FROM + ThreadLocalRandom.current().nextInt(REFUSED_TO - REFUSED_FROM);
            try (ServerSocket s = new ServerSocket(port, 1, InetAddress.getLoopbackAddress())) {
                return "http://127.0.0.1:" + s.getLocalPort();
            } catch (IOException e) {
                // Taken: try another.
            }
        }
        throw new UncheckedIOException(new IOException("no free port between " + REFUSED_FROM + " and " + REFUSED_TO));
    }

    public String baseUrl() {
        return "http://127.0.0.1:" + port();
    }

    public int port() {
        return server.getLocalPort();
    }

    public synchronized ChaosServer enqueue(Fault f) {
        faults.add(f);
        return this;
    }

    /** The request lines and heads received, oldest first. */
    public List<String> requests() {
        return List.copyOf(requests);
    }

    /** Connections still being served. */
    public int openConnections() {
        return open.get();
    }

    public static Fault sse(String body) {
        return new Respond(200, "text/event-stream", body, List.of());
    }

    public static Fault json(int status, String body, String... headers) {
        return new Respond(status, "application/json", body, List.of(headers));
    }

    private void accept() {
        while (!server.isClosed()) {
            Socket c;
            try {
                c = server.accept();
            } catch (IOException e) {
                return;
            }
            sockets.add(c);
            open.incrementAndGet();
            Thread.ofVirtual().name("chaos-conn").start(() -> {
                try (c) {
                    serve(c);
                } catch (IOException e) {
                    // The client went away.
                } finally {
                    open.decrementAndGet();
                    sockets.remove(c);
                }
            });
        }
    }

    private void serve(Socket c) throws IOException {
        InputStream in = c.getInputStream();
        String head = readHead(in);
        if (head == null) {
            return;
        }
        long length = 0;
        for (String line : head.split("\r\n")) {
            int i = line.indexOf(':');
            if (i > 0 && line.substring(0, i).strip().toLowerCase(Locale.ROOT).equals("content-length")) {
                length = Long.parseLong(line.substring(i + 1).strip());
            }
        }
        in.readNBytes((int) Math.min(length, 64 << 20));
        String[] start = head.substring(0, head.indexOf("\r\n")).split(" ");
        OutputStream out = c.getOutputStream();
        if (start.length == 3 && PROBES.contains(start[1].replaceFirst("\\?.*", ""))) {
            // Spec 066's context window probe: answered 404 like a server without them; the queue is kept for the call.
            out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    .getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
            return;
        }
        requests.add(head);
        Fault f;
        synchronized (this) {
            f = faults.poll();
        }
        switch (f) {
            case null -> reset(c);
            case Reset r -> reset(c);
            case Respond r -> {
                StringBuilder h = new StringBuilder("HTTP/1.1 ")
                        .append(r.status())
                        .append(" Chaos\r\n")
                        .append("Content-Type: ")
                        .append(r.contentType())
                        .append("\r\n");
                for (String x : r.headers()) {
                    h.append(x).append("\r\n");
                }
                byte[] b = r.body().getBytes(StandardCharsets.UTF_8);
                h.append("Content-Length: ").append(b.length).append("\r\nConnection: close\r\n\r\n");
                out.write(h.toString().getBytes(StandardCharsets.ISO_8859_1));
                out.write(b);
                out.flush();
            }
            case DropAfter d -> {
                out.write(streamHead(d.contentType()));
                out.write(d.prefix().getBytes(StandardCharsets.UTF_8));
                out.flush();
                pause(100);
                reset(c);
            }
            case StallAfter s -> {
                out.write(streamHead(s.contentType()));
                out.write(s.prefix().getBytes(StandardCharsets.UTF_8));
                out.flush();
                pause(s.ms());
            }
            case Silent s -> pause(s.ms());
            case Garbage g -> {
                out.write(g.bytes().getBytes(StandardCharsets.ISO_8859_1));
                out.flush();
            }
            case Flood fl -> {
                out.write(streamHead(fl.contentType()));
                byte[] chunk = String.valueOf(fl.fill()).repeat(64 * 1024).getBytes(StandardCharsets.ISO_8859_1);
                for (long left = fl.bytes(); left > 0; left -= chunk.length) {
                    out.write(chunk, 0, (int) Math.min(chunk.length, left));
                }
                out.flush();
            }
        }
    }

    /** Headers without a length: the body runs until the connection ends, as a streamed reply does. */
    private static byte[] streamHead(String contentType) {
        return ("HTTP/1.1 200 OK\r\nContent-Type: " + contentType
                        + "\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n")
                .getBytes(StandardCharsets.ISO_8859_1);
    }

    private static void reset(Socket c) throws IOException {
        c.setSoLinger(true, 0);
        c.close();
    }

    private void pause(long ms) {
        try {
            closed.await(ms, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /** The request line and headers, or null if the client closed first. */
    private static String readHead(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int state = 0;
        while (b.size() < 64 * 1024) {
            int x = in.read();
            if (x < 0) {
                return null;
            }
            b.write(x);
            state = switch (state) {
                case 0, 2 -> x == '\r' ? state + 1 : 0;
                case 1 -> x == '\n' ? 2 : 0;
                case 3 -> x == '\n' ? 4 : 0;
                default -> 0;
            };
            if (state == 4) {
                return b.toString(StandardCharsets.ISO_8859_1);
            }
        }
        return null;
    }

    @Override
    public void close() {
        closed.countDown();
        try {
            server.close();
        } catch (IOException e) {
            // Closed already.
        }
        for (Socket s : sockets) {
            try {
                s.close();
            } catch (IOException e) {
                // Closed already.
            }
        }
        try {
            acceptor.join(2000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
