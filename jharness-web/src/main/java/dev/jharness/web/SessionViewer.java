package dev.jharness.web;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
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
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/**
 * The web session viewer (spec 048, D-053, D-083). The binary serves embedded static files and the event stream as
 * Server-Sent Events, on {@code 127.0.0.1} only. Every request needs a random token, a {@code Host} of this address and
 * port, and, when the browser sends one, an {@code Origin} of the same.
 *
 * <p>Spec 097 (D-130): with a {@link Control}, there are two tokens. The watch token serves the page read-only. The control
 * token serves it with controls, and the page sends {@code POST /control/...} with that token in a header, a JSON body and
 * a matching {@code Origin}; a page on another site can send none of these. Without a {@link Control}, only {@code GET}
 * is served.
 *
 * <p>Spec 100 (D-133): with a {@link Remote}, the viewer still listens on {@code 127.0.0.1} only, and Tailscale Serve brings
 * other devices to it. It also answers the remote host names (Tailscale keeps the browser's {@code Host} and {@code Origin})
 * at their {@code https} origin. A one-time pairing code, shown as a QR code, gives a browser a cookie that opens the
 * control page without a token in the address; control requests still need the header token, which the page carries.
 */
public final class SessionViewer implements AutoCloseable {

    /** Most browsers watching at once. */
    public static final int MAX_CLIENTS = 8;
    /** Live lines a slow browser may fall behind (past the backlog it was sent) before it is disconnected. */
    static final int CLIENT_QUEUE = 20_000;

    static final long PING_SECONDS = 15;
    /** Spec 169: a write to a viewer stuck this long cuts it when the next line comes. */
    static final long WRITE_STALL_MS = 15_000;

    /**
     * Spec 186 (D-222): the script of the page an address without a token gets, which reopens the page with the token
     * this tab kept (the page drops it from the address bar). It holds no token, so it needs none.
     */
    static final String REOPEN_JS = "/reopen.js";

    static final Map<String, String[]> FILES = Map.of(
            "/",
            new String[] {"index.html", "text/html; charset=utf-8"},
            "/app.js",
            new String[] {"app.js", "text/javascript; charset=utf-8"},
            "/markdown.js",
            new String[] {"markdown.js", "text/javascript; charset=utf-8"},
            "/highlight.js",
            new String[] {"highlight.js", "text/javascript; charset=utf-8"},
            "/app.css",
            new String[] {"app.css", "text/css; charset=utf-8"},
            "/dictation-worklet.js",
            new String[] {"dictation-worklet.js", "text/javascript; charset=utf-8"},
            REOPEN_JS,
            new String[] {"reopen.js", "text/javascript; charset=utf-8"});

    /** Spec 097: what the control link may post. */
    static final java.util.Set<String> CONTROL_POSTS = java.util.Set.of(
            "/control/send",
            "/control/stop",
            "/control/answer",
            "/control/mode",
            "/control/act",
            "/control/dictation",
            "/control/dictation/chunk");
    /** Spec 145: where the page posts recorded audio, as {@code application/octet-stream} with {@code ?id=&seq=}. */
    static final String DICTATION_CHUNK = "/control/dictation/chunk";
    /** Spec 145: the largest audio chunk: 3 seconds of 16 kHz mono 16-bit (the page sends one a second). */
    public static final int MAX_CHUNK = 96 * 1024;

    static final String CONTROL_STATE = "/control/state";
    /** The header that carries the control token on control requests. */
    static final String TOKEN_HEADER = "X-JHarness-Token";
    /** The largest control request body. */
    static final int MAX_BODY = 64 * 1024;

    static final String CSP =
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; "
                    + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    /** Spec 145: the microphone for this origin only (browser dictation); nothing else the page doesn't use. */
    static final String PERMISSIONS = "camera=(), geolocation=(), microphone=(self), payment=(), usb=()";

    private final HttpServer server;
    private final EventFeed feed;
    private final String token;
    private final String controlToken;
    private final Control control;
    private final int port;
    private final ExecutorService pool;
    private final Semaphore clients = new Semaphore(MAX_CLIENTS);
    private volatile boolean closed;
    private final Remote remote;

    /**
     * Spec 100: how other devices reach the viewer through Tailscale Serve.
     *
     * @param hosts the host names the viewer answers besides {@code 127.0.0.1}, lower case
     * @param path the path Tailscale serves it at, such as {@code /my-website}; Tailscale strips it before the request
     *     arrives, so it only shapes the addresses printed and the cookie's path
     */
    public record Remote(java.util.List<String> hosts, String path) {
        public Remote {
            hosts = java.util.List.copyOf(hosts);
            if (hosts.isEmpty()) {
                throw new IllegalArgumentException("no host names");
            }
        }

        /** The base address on the first host, with a trailing {@code /} so the page's relative addresses resolve. */
        public String base() {
            return "https://" + hosts.getFirst() + path + "/";
        }
    }

    /** How long a pairing code is good for. */
    static final long PAIR_NANOS = TimeUnit.MINUTES.toNanos(10);
    /** Wrong tries after which the pairing code is void. */
    static final int PAIR_TRIES = 5;
    /** Browsers paired at once; the oldest is dropped. */
    static final int MAX_PAIRED = 8;
    /** Letters and digits that can't be mistaken for one another: 32 of them, so a code of 8 is 40 bits. */
    static final String PAIR_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

    private String pairCode;
    private long pairUntil;
    private int pairWrong;
    private final java.util.LinkedHashSet<String> paired = new java.util.LinkedHashSet<>();

    private SessionViewer(
            HttpServer server, EventFeed feed, String token, Control control, ExecutorService pool, Remote remote) {
        this.server = server;
        this.feed = feed;
        this.token = token;
        this.control = control;
        this.controlToken = control == null ? null : newToken();
        this.port = server.getAddress().getPort();
        this.pool = pool;
        this.remote = remote;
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
        return start(feed, port, control, null);
    }

    /**
     * @param port 0 for any free port
     * @param control what the control link may do (spec 097), or null for a read-only viewer
     * @param remote the host names and path Tailscale Serve uses (spec 100), or null for this machine only
     */
    public static SessionViewer start(EventFeed feed, int port, Control control, Remote remote) throws IOException {
        // The listening socket the architecture test allows here (D-083); it binds to the loopback address only.
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), port), 16);
        String token = newToken();
        ExecutorService pool = Executors.newFixedThreadPool(
                MAX_CLIENTS + 4,
                Thread.ofPlatform().name("jharness-view-", 0).daemon(true).factory());
        SessionViewer v = new SessionViewer(server, feed, token, control, pool, remote);
        server.setExecutor(pool);
        server.createContext("/", v::handle);
        server.start();
        return v;
    }

    public int port() {
        return port;
    }

    /** The viewers connected to the event stream now. */
    int viewers() {
        return MAX_CLIENTS - clients.availablePermits();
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

    /** Spec 100: the remote address with the watch token, or null without a {@link Remote}. */
    public String remoteUrl() {
        return remote == null ? null : remote.base() + "?t=" + token;
    }

    /** Spec 100: the remote address with the control token, or null without a {@link Remote} or a {@link Control}. */
    public String remoteControlUrl() {
        return remote == null || controlToken == null ? null : remote.base() + "?t=" + controlToken;
    }

    public Remote remote() {
        return remote;
    }

    /**
     * Spec 100: a new pairing code, such as {@code K7QM-2XPA}; the one before it stops working. It works once, for ten
     * minutes, and five wrong tries void it.
     *
     * @throws IllegalStateException without a {@link Control}
     */
    public synchronized String newPairingCode() {
        if (controlToken == null) {
            throw new IllegalStateException("a read-only viewer has no pairing");
        }
        SecureRandom r = new SecureRandom();
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < 8; i++) {
            b.append(PAIR_ALPHABET.charAt(r.nextInt(PAIR_ALPHABET.length())));
        }
        pairCode = b.toString();
        pairUntil = System.nanoTime() + PAIR_NANOS;
        pairWrong = 0;
        return pairCode.substring(0, 4) + "-" + pairCode.substring(4);
    }

    /** For tests: the pairing code runs out now. */
    synchronized void expirePairing() {
        pairUntil = System.nanoTime() - 1;
    }

    /** Spec 100: the address that pairs a browser with {@code code}: remote when there is a {@link Remote}. */
    public String pairUrl(String code) {
        return (remote != null ? remote.base() : "http://127.0.0.1:" + port + "/") + "pair?c=" + code;
    }

    /** The cookie's name: one per viewer, as Tailscale Serve gives every path of a host the same cookies. */
    String cookieName() {
        return "jharness-" + port;
    }

    /** Whether the request's cookie is one a pairing gave. */
    private boolean pairedCookie(String cookieHeader) {
        if (cookieHeader == null) {
            return false;
        }
        String name = cookieName() + "=";
        for (String c : cookieHeader.split(";")) {
            String kv = c.strip();
            if (kv.startsWith(name)) {
                String v = kv.substring(name.length());
                synchronized (this) {
                    for (String p : paired) {
                        if (same(p, v)) {
                            return true;
                        }
                    }
                }
            }
        }
        return false;
    }

    /**
     * {@code GET /pair?c=CODE}: with the right code, a cookie that opens the control page, and a redirect to it; the code
     * is then used up. A wrong one counts toward voiding it.
     */
    private void pair(HttpExchange x) throws IOException {
        String given = query(x.getRequestURI().getRawQuery(), "c");
        String code = given == null ? "" : given.replace("-", "").toUpperCase(java.util.Locale.ROOT);
        String host = x.getRequestHeaders().getFirst("Host");
        String cookie;
        boolean ok;
        boolean voided = false;
        synchronized (this) {
            ok = pairCode != null && System.nanoTime() < pairUntil && same(pairCode, code);
            if (ok) {
                pairCode = null;
                cookie = newToken();
                if (paired.size() >= MAX_PAIRED) {
                    paired.remove(paired.getFirst());
                }
                paired.add(cookie);
            } else {
                cookie = null;
                if (pairCode != null && ++pairWrong >= PAIR_TRIES) {
                    pairCode = null;
                    voided = true;
                }
            }
        }
        if (control != null) {
            control.paired(hostName(host), ok, voided);
        }
        if (!ok) {
            send(
                    x,
                    403,
                    "text/plain; charset=utf-8",
                    ("403 This pairing code is wrong, used or expired. Type /view in the terminal for a new one.")
                            .getBytes(StandardCharsets.UTF_8));
            return;
        }
        boolean remoteHost = remote != null && remote.hosts().contains(hostName(host));
        x.getResponseHeaders()
                .add(
                        "Set-Cookie",
                        cookieName() + "=" + cookie + "; Path=" + (remoteHost ? remote.path() + "/" : "/")
                                + "; Max-Age=86400; HttpOnly; SameSite=Strict" + (remoteHost ? "; Secure" : ""));
        // Relative, so it lands on the page at the path Tailscale serves it under.
        x.getResponseHeaders().set("Location", "./");
        x.sendResponseHeaders(303, -1);
    }

    /** The host name of a {@code Host} header, lower case, without the port. */
    static String hostName(String host) {
        if (host == null) {
            return "";
        }
        String h = host.toLowerCase(java.util.Locale.ROOT);
        int colon = h.lastIndexOf(':');
        return colon > 0 && h.indexOf(']') < colon ? h.substring(0, colon) : h;
    }

    private boolean hostOk(String host) {
        if (host == null) {
            return false;
        }
        if (host.equals("127.0.0.1:" + port) || host.equals("localhost:" + port)) {
            return true;
        }
        // Spec 100: Tailscale Serve keeps the browser's Host: the name, with :443 or no port.
        String h = host.toLowerCase(java.util.Locale.ROOT);
        return remote != null && remote.hosts().stream().anyMatch(n -> h.equals(n) || h.equals(n + ":443"));
    }

    private boolean originOk(String origin) {
        if (origin.equals("http://127.0.0.1:" + port) || origin.equals("http://localhost:" + port)) {
            return true;
        }
        String o = origin.toLowerCase(java.util.Locale.ROOT);
        return remote != null
                && remote.hosts().stream().anyMatch(n -> o.equals("https://" + n) || o.equals("https://" + n + ":443"));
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
            h.set("Permissions-Policy", PERMISSIONS);
            h.set("X-Content-Type-Options", "nosniff");
            h.set("Referrer-Policy", "no-referrer");
            h.set("X-Frame-Options", "DENY");
            h.set("Cross-Origin-Resource-Policy", "same-origin");
            h.set("Cache-Control", "no-store");
            String refused = refused(x);
            if (refused != null
                    && refused.startsWith("403 missing")
                    && x.getRequestURI().getPath().equals("/")
                    && query(x.getRequestURI().getRawQuery(), "t") == null) {
                // Spec 186: no token in the address, as after a reload of a page that dropped it; still a 403, with a
                // page
                // that reopens with the token this tab kept, or says which link to open.
                try (InputStream in = SessionViewer.class.getResourceAsStream("reopen.html")) {
                    send(x, 403, "text/html; charset=utf-8", in.readAllBytes());
                }
                return;
            }
            if (refused != null) {
                send(
                        x,
                        Integer.parseInt(refused.substring(0, 3)),
                        "text/plain; charset=utf-8",
                        refused.getBytes(StandardCharsets.UTF_8));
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
            if (path.equals("/pair")) {
                pair(x);
                return;
            }
            String[] f = FILES.get(path);
            byte[] body;
            try (InputStream in = SessionViewer.class.getResourceAsStream(f[0])) {
                body = in.readAllBytes();
            }
            if (path.equals("/")) {
                // The page's script and stylesheet need the token too (spec 050); it is base64url, safe in an
                // attribute.
                // Spec 097: the page keeps the token it was opened with, and shows controls only for the control token.
                String t = query(x.getRequestURI().getRawQuery(), "t");
                // Spec 100: a paired browser opens the control page without a token in the address.
                boolean ctl = controlToken != null
                        && (same(controlToken, t)
                                || t == null
                                        && pairedCookie(x.getRequestHeaders().getFirst("Cookie")));
                body = new String(body, StandardCharsets.UTF_8)
                        .replace("__TOKEN__", ctl ? controlToken : token)
                        .replace("__CONTROL__", ctl ? "1" : "")
                        .getBytes(StandardCharsets.UTF_8);
            }
            send(x, 200, f[1], body);
        }
    }

    /** Why a request is refused, or null. */
    String refused(HttpExchange x) {
        return refused(
                x.getRequestMethod(),
                x.getRequestHeaders().getFirst("Host"),
                x.getRequestHeaders().getFirst("Origin"),
                x.getRequestURI(),
                x.getRequestHeaders().getFirst(TOKEN_HEADER),
                x.getRequestHeaders().getFirst("Content-Type"),
                x.getRequestHeaders().getFirst("Cookie"));
    }

    String refused(String method, String host, String origin, URI uri, String headerToken, String contentType) {
        return refused(method, host, origin, uri, headerToken, contentType, null);
    }

    String refused(String method, String host, String origin, URI uri) {
        return refused(method, host, origin, uri, null, null);
    }

    private static boolean same(String a, String b) {
        return a != null
                && b != null
                && MessageDigest.isEqual(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
    }

    String refused(
            String method, String host, String origin, URI uri, String headerToken, String contentType, String cookie) {
        boolean post = method.equals("POST") && control != null;
        if (!method.equals("GET") && !post) {
            return control == null ? "405 only GET: the viewer is read-only" : "405 only GET and POST";
        }
        if (!hostOk(host)) {
            return "403 wrong Host";
        }
        if (origin != null && !originOk(origin)) {
            return "403 wrong Origin";
        }
        String path = uri.getPath();
        if (path.startsWith("/control/")) {
            // Spec 097: the control token in a header, which a page on another site can't send without the browser
            // asking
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
            String type = contentType == null ? "" : contentType.toLowerCase(java.util.Locale.ROOT);
            if (post && path.equals(DICTATION_CHUNK)
                    ? !type.startsWith("application/octet-stream")
                    : post && !type.startsWith("application/json")) {
                return path.equals(DICTATION_CHUNK)
                        ? "415 send the audio as application/octet-stream"
                        : "415 send JSON";
            }
            return null;
        }
        if (post) {
            return "405 only GET here";
        }
        if (path.equals("/pair")) {
            // Spec 100: the pairing code is its own check, made in pair().
            return controlToken == null ? "404 not found" : null;
        }
        if (path.equals(REOPEN_JS)) {
            return null;
        }
        String t = query(uri.getRawQuery(), "t");
        // Spec 100: a paired browser's cookie stands for the control token on GET; it never authorises a control
        // request.
        if (!same(token, t) && !same(controlToken, t) && !(t == null && controlToken != null && pairedCookie(cookie))) {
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
        if (path.equals(DICTATION_CHUNK)) {
            dictationChunk(x);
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
                case "/control/dictation" -> {
                    String said2 = control.dictation(
                            text(req, "op"),
                            req.path("id").isTextual() ? req.path("id").asText() : null,
                            req.path("reason").isTextual() ? req.path("reason").asText() : null);
                    send(x, 200, "application/json; charset=utf-8", said2.getBytes(StandardCharsets.UTF_8));
                    yield null;
                }
                default -> control.mode(text(req, "mode"));
            };
            if (said != null) {
                reply(x, 200, said);
            }
        } catch (Control.Refused e) {
            reply(x, e.status(), e.getMessage());
        } catch (IllegalArgumentException e) {
            reply(x, 400, e.getMessage());
        } catch (IllegalStateException e) {
            reply(x, 409, e.getMessage());
        }
    }

    /** Spec 145: {@code POST /control/dictation/chunk?id=ID&seq=N} with the raw audio, at most {@link #MAX_CHUNK} bytes. */
    private void dictationChunk(HttpExchange x) throws IOException {
        String raw = x.getRequestURI().getRawQuery();
        String id = query(raw, "id");
        String seq = query(raw, "seq");
        if (id == null || !id.matches("[A-Za-z0-9_-]{1,64}") || seq == null || !seq.matches("\\d{1,6}")) {
            reply(x, 400, "A chunk needs its recording's id and a sequence number.");
            return;
        }
        byte[] in = x.getRequestBody().readNBytes(MAX_CHUNK + 1);
        if (in.length > MAX_CHUNK) {
            reply(x, 413, "An audio chunk is larger than " + MAX_CHUNK / 1024 + " KiB.");
            return;
        }
        try {
            send(
                    x,
                    200,
                    "application/json; charset=utf-8",
                    control.dictationChunk(id, Long.parseLong(seq), in).getBytes(StandardCharsets.UTF_8));
        } catch (Control.Refused e) {
            reply(x, e.status(), e.getMessage());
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
        send(
                x,
                status,
                "application/json; charset=utf-8",
                dev.jharness.events.Json.write(o).getBytes(StandardCharsets.UTF_8));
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
            send(
                    x,
                    503,
                    "text/plain; charset=utf-8",
                    ("503 at most " + MAX_CLIENTS + " viewers at once").getBytes(StandardCharsets.UTF_8));
            return;
        }
        // Spec 169: room for the whole backlog as well as CLIENT_QUEUE live lines; with CLIENT_QUEUE alone, a viewer
        // opened after 20,000 lines was cut before it got any.
        BlockingQueue<String> queue =
                new java.util.concurrent.LinkedBlockingQueue<>(EventFeed.MAX_BACKLOG + CLIENT_QUEUE);
        java.util.concurrent.atomic.AtomicBoolean overflow = new java.util.concurrent.atomic.AtomicBoolean();
        java.util.concurrent.atomic.AtomicLong writingSince = new java.util.concurrent.atomic.AtomicLong();
        Thread handler = Thread.currentThread();
        // Guards the interrupt: once this exchange is done its pool thread serves others, and must not be interrupted.
        boolean[] done = {false};
        // Spec 169: a viewer that stops reading is cut when its queue is full or a write has been stuck for
        // WRITE_STALL_MS. Its thread is blocked in the socket write, so it is interrupted, which closes the connection
        // and frees the slot; the browser reconnects and gets the backlog, skipping what it has shown (app.js).
        Consumer<String> listener = line -> {
            long since = writingSince.get();
            boolean stalled = since != 0 && System.nanoTime() - since > WRITE_STALL_MS * 1_000_000L;
            if ((!queue.offer(line) || stalled) && overflow.compareAndSet(false, true)) {
                synchronized (done) {
                    if (!done[0]) {
                        handler.interrupt();
                    }
                }
            }
        };
        try {
            x.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
            x.sendResponseHeaders(200, 0);
            OutputStream o = x.getResponseBody();
            feed.attach(listener);
            while (!closed && !overflow.get()) {
                String line = queue.poll(PING_SECONDS, TimeUnit.SECONDS);
                writingSince.set(System.nanoTime());
                if (line == null) {
                    o.write(": ping\n\n".getBytes(StandardCharsets.UTF_8));
                } else {
                    StringBuilder b = new StringBuilder();
                    // JSON lines have no raw newlines; one data field each.
                    b.append("data: ")
                            .append(line.replace("\r", "").replace("\n", "\\n"))
                            .append("\n\n");
                    // Spec 169: the size first, then poll; polled first, the line that ended a full batch was lost.
                    while (b.length() < 256 * 1024 && (line = queue.poll()) != null) {
                        b.append("data: ")
                                .append(line.replace("\r", "").replace("\n", "\\n"))
                                .append("\n\n");
                    }
                    o.write(b.toString().getBytes(StandardCharsets.UTF_8));
                }
                o.flush();
                writingSince.set(0);
            }
        } catch (IOException e) {
            // The browser went away.
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            feed.detach(listener);
            synchronized (done) {
                done[0] = true;
            }
            Thread.interrupted();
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
