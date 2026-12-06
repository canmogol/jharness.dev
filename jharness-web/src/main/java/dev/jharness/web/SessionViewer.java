package dev.jharness.web;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

/**
 * The web session viewer (spec 048, D-053, D-083). The binary serves embedded static files and the event stream as
 * Server-Sent Events, on {@code 127.0.0.1} only. Every request needs a random token, a {@code Host} of this address and
 * port, and, when the browser sends one, an {@code Origin} of the same.
 *
 * <p>Spec 097 (D-130): with a {@link Control}, there are two tokens. The watch token serves the page read-only. The control
 * token serves it with controls, and the page sends {@code POST /control/...} with that token in a header, a JSON body and
 * a matching {@code Origin}; a page on another site can send none of these. Without a {@link Control}, only {@code GET}
 * is served.
 */
public final class SessionViewer implements AutoCloseable {

    /** Most browsers watching at once. */
    public static final int MAX_CLIENTS = 8;
    /** Lines a slow browser may fall behind before it is disconnected. */
    static final int CLIENT_QUEUE = 20_000;
    static final long PING_SECONDS = 15;

    static final Map<String, String[]> FILES = Map.of(
            "/", new String[] {"index.html", "text/html; charset=utf-8"},
            "/app.js", new String[] {"app.js", "text/javascript; charset=utf-8"},
            "/markdown.js", new String[] {"markdown.js", "text/javascript; charset=utf-8"},
            "/app.css", new String[] {"app.css", "text/css; charset=utf-8"});

    /** Spec 097: what the control link may post. */
    static final java.util.Set<String> CONTROL_POSTS = java.util.Set.of("/control/send", "/control/stop", "/control/answer", "/control/mode",
            "/control/act");
    static final String CONTROL_STATE = "/control/state";
    /** The header that carries the control token on control requests. */
    static final String TOKEN_HEADER = "X-JHarness-Token";
    /** The largest control request body. */
    static final int MAX_BODY = 64 * 1024;

    static final String CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; "
            + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

    private final HttpServer server;
    private final EventFeed feed;
    private final String token;
    private final String controlToken;
    private final Control control;
    private final int port;
    private final ExecutorService pool;
    private final Semaphore clients = new Semaphore(MAX_CLIENTS);
    private volatile boolean closed;

    private SessionViewer(HttpServer server, EventFeed feed, String token, Control control, ExecutorService pool) {
        this.server = server;
        this.feed = feed;
        this.token = token;
        this.control = control;
        this.controlToken = control == null ? null : newToken();
        this.port = server.getAddress().getPort();
        this.pool = pool;
    }

    /**
     * @param port 0 for any free port
     */
    public static SessionViewer start(EventFeed feed, int port) throws IOException {
        return start(feed, port, null);
    }

    /**
     * @param port 0 for any free port
     * @param control what the control link may do (spec 097), or null for a read-only viewer
     */
    public static SessionViewer start(EventFeed feed, int port, Control control) throws IOException {
        // The listening socket the architecture test allows here (D-083); it binds to the loopback address only.
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), port), 16);
        String token = newToken();
        ExecutorService pool = Executors.newFixedThreadPool(MAX_CLIENTS + 4, r -> {
            Thread th = new Thread(r, "jharness-view");
            th.setDaemon(true);
            return th;
        });
        SessionViewer v = new SessionViewer(server, feed, token, control, pool);
        server.setExecutor(pool);
        server.createContext("/", v::handle);
        server.start();
        return v;
    }

    public int port() {
        return port;
    }

    private static String newToken() {
        byte[] t = new byte[32];
        new SecureRandom().nextBytes(t);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(t);
    }

    /** The address to open, with the watch token: read-only. */
    public String url() {
        return "http://127.0.0.1:" + port + "/?t=" + token;
    }

    /** Spec 097: the address with the control token, or null for a read-only viewer. */
    public String controlUrl() {
        return controlToken == null ? null : "http://127.0.0.1:" + port + "/?t=" + controlToken;
    }

    String token() {
        return token;
    }

    String controlToken() {
        return controlToken;
    }

    private void handle(HttpExchange x) throws IOException {
        try (x) {
            var h = x.getResponseHeaders();
            h.set("Content-Security-Policy", CSP);
            h.set("X-Content-Type-Options", "nosniff");
            h.set("Referrer-Policy", "no-referrer");
            h.set("X-Frame-Options", "DENY");
            h.set("Cross-Origin-Resource-Policy", "same-origin");
            h.set("Cache-Control", "no-store");
            String refused = refused(x);
            if (refused != null) {
                send(x, Integer.parseInt(refused.substring(0, 3)), "text/plain; charset=utf-8", refused.getBytes(StandardCharsets.UTF_8));
                return;
            }
            String path = x.getRequestURI().getPath();
            if (path.equals("/events")) {
                events(x);
                return;
            }
            if (path.startsWith("/control/")) {
                control(x, path);
                return;
            }
            String[] f = FILES.get(path);
            byte[] body;
            try (InputStream in = SessionViewer.class.getResourceAsStream(f[0])) {
                body = in.readAllBytes();
            }
            if (path.equals("/")) {
                // The page's script and stylesheet need the token too (spec 050); it is base64url, safe in an attribute.
                // Spec 097: the page keeps the token it was opened with, and shows controls only for the control token.
                boolean ctl = controlToken != null && same(controlToken, query(x.getRequestURI().getRawQuery(), "t"));
                body = new String(body, StandardCharsets.UTF_8).replace("__TOKEN__", ctl ? controlToken : token)
                        .replace("__CONTROL__", ctl ? "1" : "").getBytes(StandardCharsets.UTF_8);
            }
            send(x, 200, f[1], body);
        }
    }

    /** Why a request is refused, or null. */
    String refused(HttpExchange x) {
        return refused(x.getRequestMethod(), x.getRequestHeaders().getFirst("Host"), x.getRequestHeaders().getFirst("Origin"),
                x.getRequestURI(), x.getRequestHeaders().getFirst(TOKEN_HEADER), x.getRequestHeaders().getFirst("Content-Type"));
    }

    String refused(String method, String host, String origin, URI uri) {
        return refused(method, host, origin, uri, null, null);
    }

    private static boolean same(String a, String b) {
        return a != null && b != null && MessageDigest.isEqual(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
    }

    String refused(String method, String host, String origin, URI uri, String headerToken, String contentType) {
        boolean post = method.equals("POST") && control != null;
        if (!method.equals("GET") && !post) {
            return control == null ? "405 only GET: the viewer is read-only" : "405 only GET and POST";
        }
        if (host == null || !(host.equals("127.0.0.1:" + port) || host.equals("localhost:" + port))) {
            return "403 wrong Host";
        }
        if (origin != null && !(origin.equals("http://127.0.0.1:" + port) || origin.equals("http://localhost:" + port))) {
            return "403 wrong Origin";
        }
        String path = uri.getPath();
        if (path.startsWith("/control/")) {
            // Spec 097: the control token in a header, which a page on another site can't send without the browser asking
            // this server first (and it answers no such question); a POST also needs the Origin browsers send with it.
            if (control == null) {
                return "404 not found";
            }
            if (!same(controlToken, headerToken)) {
                return "403 missing or wrong control token";
            }
            if (post ? !CONTROL_POSTS.contains(path) : !path.equals(CONTROL_STATE)) {
                return post || CONTROL_POSTS.contains(path) ? "405 not here" : "404 not found";
            }
            if (post && origin == null) {
                return "403 missing Origin";
            }
            if (post && (contentType == null || !contentType.toLowerCase(java.util.Locale.ROOT).startsWith("application/json"))) {
                return "415 send JSON";
            }
            return null;
        }
        if (post) {
            return "405 only GET here";
        }
        String t = query(uri.getRawQuery(), "t");
        if (!same(token, t) && !same(controlToken, t)) {
            return "403 missing or wrong token";
        }
        if (!path.equals("/events") && !FILES.containsKey(path)) {
            return "404 not found";
        }
        return null;
    }

    static String query(String raw, String name) {
        if (raw == null) {
            return null;
        }
        for (String kv : raw.split("&")) {
            int eq = kv.indexOf('=');
            if (eq > 0 && kv.substring(0, eq).equals(name)) {
                return kv.substring(eq + 1);
            }
        }
        return null;
    }

    /** Spec 097: a control request, already checked by {@link #refused(HttpExchange)}. */
    private void control(HttpExchange x, String path) throws IOException {
        if (path.equals(CONTROL_STATE)) {
            send(x, 200, "application/json; charset=utf-8", control.state().getBytes(StandardCharsets.UTF_8));
            return;
        }
        byte[] in = x.getRequestBody().readNBytes(MAX_BODY + 1);
        if (in.length > MAX_BODY) {
            reply(x, 413, "The request is larger than " + MAX_BODY / 1024 + " KiB.");
            return;
        }
        com.fasterxml.jackson.databind.node.ObjectNode req;
        try {
            req = dev.jharness.events.Json.parseObject(new String(in, StandardCharsets.UTF_8));
        } catch (RuntimeException e) {
            reply(x, 400, "The request is not a JSON object.");
            return;
        }
        try {
            String said = switch (path) {
                case "/control/send" -> control.send(text(req, "text"));
                case "/control/stop" -> control.stop();
                case "/control/answer" -> {
                    if (!req.path("id").canConvertToLong()) {
                        throw new IllegalArgumentException("\"id\" must be a question's number");
                    }
                    yield control.answer(req.path("id").asLong(), text(req, "choice"));
                }
                case "/control/act" -> control.act(text(req, "action"), req);
                default -> control.mode(text(req, "mode"));
            };
            reply(x, 200, said);
        } catch (IllegalArgumentException e) {
            reply(x, 400, e.getMessage());
        } catch (IllegalStateException e) {
            reply(x, 409, e.getMessage());
        }
    }

    private static String text(com.fasterxml.jackson.databind.node.ObjectNode req, String key) {
        if (!req.path(key).isTextual()) {
            throw new IllegalArgumentException("\"" + key + "\" must be text");
        }
        return req.path(key).asText();
    }

    private static void reply(HttpExchange x, int status, String message) throws IOException {
        var o = dev.jharness.events.Json.object().put("ok", status == 200).put("message", String.valueOf(message));
        send(x, status, "application/json; charset=utf-8", dev.jharness.events.Json.write(o).getBytes(StandardCharsets.UTF_8));
    }

    private static void send(HttpExchange x, int status, String type, byte[] body) throws IOException {
        x.getResponseHeaders().set("Content-Type", type);
        x.sendResponseHeaders(status, body.length);
        try (OutputStream o = x.getResponseBody()) {
            o.write(body);
        }
    }

    /** Server-Sent Events: the backlog, then live lines, with a ping so a closed tab is noticed. */
    private void events(HttpExchange x) throws IOException {
        if (!clients.tryAcquire()) {
            send(x, 503, "text/plain; charset=utf-8", ("503 at most " + MAX_CLIENTS + " viewers at once").getBytes(StandardCharsets.UTF_8));
            return;
        }
        BlockingQueue<String> queue = new ArrayBlockingQueue<>(CLIENT_QUEUE);
        boolean[] overflow = {false};
        Consumer<String> listener = line -> {
            if (!queue.offer(line)) {
                overflow[0] = true;
            }
        };
        try {
            x.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
            x.sendResponseHeaders(200, 0);
            OutputStream o = x.getResponseBody();
            feed.attach(listener);
            while (!closed && !overflow[0]) {
                String line = queue.poll(PING_SECONDS, TimeUnit.SECONDS);
                if (line == null) {
                    o.write(": ping\n\n".getBytes(StandardCharsets.UTF_8));
                } else {
                    StringBuilder b = new StringBuilder();
                    // JSON lines have no raw newlines; one data field each.
                    b.append("data: ").append(line.replace("\r", "").replace("\n", "\\n")).append("\n\n");
                    while ((line = queue.poll()) != null && b.length() < 256 * 1024) {
                        b.append("data: ").append(line.replace("\r", "").replace("\n", "\\n")).append("\n\n");
                    }
                    o.write(b.toString().getBytes(StandardCharsets.UTF_8));
                }
                o.flush();
            }
        } catch (IOException e) {
            // The browser went away.
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            feed.detach(listener);
            clients.release();
        }
    }

    @Override
    public void close() {
        closed = true;
        server.stop(0);
        pool.shutdownNow();
    }
}
