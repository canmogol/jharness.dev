package dev.jharness.net;

import dev.jharness.config.ConfigException;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.PasswordAuthentication;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.net.StandardProtocolFamily;
import java.net.URI;
import java.net.UnixDomainSocketAddress;
import java.net.UnknownHostException;
import java.nio.ByteBuffer;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;

/**
 * The host egress proxy (D-025, spec 011): an HTTP/1.1 forward proxy on {@code 127.0.0.1} with
 * per-session credentials. {@code CONNECT} tunnels HTTPS without decrypting it; absolute-form
 * requests carry plain HTTP, one request per client connection. Every resolved address is checked
 * against the rules and the connection is pinned to a checked address.
 */
public final class EgressProxy implements AutoCloseable {

    /** Turns a host name into addresses; tests replace the system resolver. */
    @FunctionalInterface
    public interface Resolver {
        InetAddress[] resolve(String host) throws UnknownHostException;
    }

    /**
     * Asks the question for a connection opened with a caller's own credentials ({@link #credentialsFor}): a plugin's is held
     * and takes yes or no; a background subagent's waits for the user.
     */
    @FunctionalInterface
    public interface CallerAsker {
        Prompter.Answer ask(String caller, Operation op);
    }

    /** Re-reads the rules files (after {@code /network} edits or an "always" answer). */
    @FunctionalInterface
    public interface RulesSource {
        NetworkRules load() throws ConfigException;
    }

    static final int MAX_HEAD = 16 * 1024;
    static final int CONNECT_TIMEOUT_MS = 10_000;
    static final int HEAD_TIMEOUT_MS = 30_000;
    public static final String USER = "jharness";

    private final ServerSocket server;
    private final RulesSource source;
    private volatile NetworkRules rules;
    private final Prompter prompter;
    private final EventBus bus;
    private final Supplier<Origin> origin;
    private final Path projectRules;
    private final Resolver resolver;
    private final String token;
    private final byte[] expected;
    private final Set<String> sessionAllows = ConcurrentHashMap.newKeySet();
    /** Security review of spec 128: per-caller credentials, so a question names who opened the connection. */
    private final java.util.Map<String, String> callerTokens = new ConcurrentHashMap<>();

    private final java.util.Map<String, String> callerByHeader = new ConcurrentHashMap<>();
    /** Who answers a question for a caller with its own credentials; null asks {@link #prompter}. */
    private volatile CallerAsker callerAsker;

    private final Object asking = new Object();
    private final Thread acceptor;
    private volatile ServerSocketChannel unix;
    private volatile Path unixPath;
    private volatile boolean closed;
    /** Spec 185: the sockets of connections still open, closed with the proxy so their threads end with it. */
    private final Set<Closeable> live = ConcurrentHashMap.newKeySet();
    /** Spec 202: the sockets to upstream servers, closed before {@link #live}: the outside is cut first. */
    private final Set<Closeable> upstreams = ConcurrentHashMap.newKeySet();
    /** Runs in {@link #close} between closing the upstream sockets and the clients'; tests order against it (spec 202). */
    volatile Runnable afterUpstreamsClosed = () -> {};
    /** Runs right before a tunnel connects to its server; tests hold it there. */
    volatile Runnable beforeTunnelConnects = () -> {};
    /** How long the client may pause inside its body; tests shorten it. */
    volatile int bodyTimeoutMs = HEAD_TIMEOUT_MS;
    /** How long a request's rest is read after the proxy's own answer; tests change it. */
    volatile long drainNanos = DRAIN_NANOS;

    private EgressProxy(
            ServerSocket server,
            RulesSource source,
            NetworkRules rules,
            Prompter prompter,
            EventBus bus,
            Supplier<Origin> origin,
            Path projectRules,
            Resolver resolver) {
        this.server = server;
        this.source = source;
        this.rules = rules;
        this.prompter = prompter != null ? prompter : Prompter.none();
        this.bus = bus;
        this.origin = origin;
        this.projectRules = projectRules;
        this.resolver = resolver;
        byte[] t = new byte[32];
        new SecureRandom().nextBytes(t);
        this.token = HexFormat.of().formatHex(t);
        this.expected = ("Basic "
                        + Base64.getEncoder().encodeToString((USER + ":" + token).getBytes(StandardCharsets.UTF_8)))
                .getBytes(StandardCharsets.UTF_8);
        this.acceptor = Thread.ofVirtual().name("egress-proxy").start(this::acceptLoop);
    }

    /**
     * @param projectRules the project's {@code .jharness/network.rules}, where "always" answers go (D-047)
     */
    public static EgressProxy start(
            RulesSource source, Prompter prompter, EventBus bus, Supplier<Origin> origin, Path projectRules)
            throws IOException, ConfigException {
        return start(source, prompter, bus, origin, projectRules, InetAddress::getAllByName);
    }

    public static EgressProxy start(
            RulesSource source,
            Prompter prompter,
            EventBus bus,
            Supplier<Origin> origin,
            Path projectRules,
            Resolver resolver)
            throws IOException, ConfigException {
        NetworkRules r = source.load();
        ServerSocket s = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        return new EgressProxy(s, source, r, prompter, bus, origin, projectRules, resolver);
    }

    public InetSocketAddress address() {
        return new InetSocketAddress(InetAddress.getLoopbackAddress(), server.getLocalPort());
    }

    public PasswordAuthentication credentials() {
        return new PasswordAuthentication(USER, token.toCharArray());
    }

    /**
     * Credentials that mark the connections they open as {@code caller}'s (an agent other than main, or a plugin). The
     * session's clients use them for that caller's {@code api.http} and {@code api.fetch}.
     */
    public PasswordAuthentication credentialsFor(String caller) {
        if (caller == null || caller.equals("main")) {
            return credentials();
        }
        String t = callerTokens.computeIfAbsent(caller, c -> {
            byte[] b = new byte[32];
            new SecureRandom().nextBytes(b);
            String tok = HexFormat.of().formatHex(b);
            callerByHeader.put(
                    "Basic " + Base64.getEncoder().encodeToString((USER + ":" + tok).getBytes(StandardCharsets.UTF_8)),
                    c);
            return tok;
        });
        return new PasswordAuthentication(USER, t.toCharArray());
    }

    /** Who asks the questions for callers with their own credentials. */
    public void askAs(CallerAsker asker) {
        callerAsker = asker;
    }

    public NetworkRules rules() {
        return rules;
    }

    /** {@code host:port} pairs allowed for this session by a "once" answer. */
    public Set<String> sessionAllows() {
        return Set.copyOf(sessionAllows);
    }

    public void reload() throws ConfigException {
        rules = source.load();
    }

    /**
     * Also accepts connections on a Unix socket and relays each one to the TCP listener, so it gets
     * the same credentials and rules. The Linux sandbox reaches the proxy only this way (D-049).
     */
    public synchronized void serveUnix(Path socket) throws IOException {
        if (unix != null) {
            throw new IllegalStateException("already serving " + unixPath);
        }
        Files.deleteIfExists(socket);
        ServerSocketChannel ch = ServerSocketChannel.open(StandardProtocolFamily.UNIX);
        try {
            ch.bind(UnixDomainSocketAddress.of(socket));
        } catch (IOException | RuntimeException e) {
            // Spec 156: a socket that can't be bound is closed, not left open for the life of the session.
            ch.close();
            throw e;
        }
        unix = ch;
        unixPath = socket;
        Thread.ofVirtual().name("egress-proxy-unix").start(() -> {
            while (!closed) {
                SocketChannel c;
                try {
                    c = ch.accept();
                } catch (IOException e) {
                    return;
                }
                Thread.ofVirtual().name("egress-proxy-unix-conn").start(() -> relay(c));
            }
        });
    }

    private void relay(SocketChannel c) {
        Socket up = null;
        try (c) {
            track(c);
            up = track(new Socket(InetAddress.getLoopbackAddress(), server.getLocalPort()));
            try (Socket u = up) {
                relay(c, u);
            }
        } catch (IOException e) {
            // the TCP listener is closed
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            live.remove(c);
            if (up != null) {
                live.remove(up);
            }
        }
    }

    private void relay(SocketChannel c, Socket up) throws InterruptedException {
        Thread back = Thread.ofVirtual().name("egress-proxy-unix-back").start(() -> {
            try {
                InputStream in = up.getInputStream();
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    ByteBuffer b = ByteBuffer.wrap(buf, 0, n);
                    while (b.hasRemaining()) {
                        c.write(b);
                    }
                }
            } catch (IOException e) {
                // either side closed
            } finally {
                try {
                    c.shutdownOutput();
                } catch (IOException e) {
                    // closed
                }
            }
        });
        try {
            OutputStream out = up.getOutputStream();
            ByteBuffer b = ByteBuffer.allocate(16 * 1024);
            while (c.read(b) > 0) {
                out.write(b.array(), 0, b.position());
                out.flush();
                b.clear();
            }
            up.shutdownOutput();
        } catch (IOException e) {
            // either side closed
        }
        back.join();
    }

    @Override
    public void close() {
        if (!closed) {
            flushRefusals();
        }
        closed = true;
        try {
            server.close();
        } catch (IOException e) {
            // closing
        }
        ServerSocketChannel u = unix;
        if (u != null) {
            try {
                u.close();
                Files.deleteIfExists(unixPath);
            } catch (IOException e) {
                // closing
            }
        }
        acceptor.interrupt();
        closeAll(upstreams);
        afterUpstreamsClosed.run();
        closeAll(live);
    }

    private static void closeAll(Set<Closeable> sockets) {
        for (Closeable c : sockets) {
            try {
                c.close();
            } catch (IOException e) {
                // closing
            }
        }
    }

    /** The connections still open, for tests (spec 185). */
    int openConnections() {
        return live.size() + upstreams.size();
    }

    /** Spec 185: a connection's socket, closed by {@link #close} if it's still open then (and at once if that's past). */
    private <T extends Closeable> T track(T socket) throws IOException {
        return track(socket, live);
    }

    private <T extends Closeable> T track(T socket, Set<Closeable> in) throws IOException {
        in.add(socket);
        if (closed) {
            socket.close();
        }
        return socket;
    }

    private void acceptLoop() {
        while (!closed) {
            Socket c;
            try {
                c = server.accept();
            } catch (IOException e) {
                if (closed) {
                    return;
                }
                continue;
            }
            Thread.ofVirtual().name("egress-proxy-conn").start(() -> handle(c));
        }
    }

    // --- One client connection --------------------------------------------------------------

    private void handle(Socket client) {
        try (client) {
            track(client);
            client.setSoTimeout(HEAD_TIMEOUT_MS);
            Body body = new Body(new BufferedInputStream(client.getInputStream()));
            if (answered(client, body, client.getOutputStream())) {
                body.drain(client, drainNanos);
            }
        } catch (IOException e) {
            // the client or upstream went away
        } finally {
            live.remove(client);
        }
    }

    /**
     * Handles the one request of a connection.
     *
     * @return whether the proxy answered it itself; what the client still sends must then be read before the connection
     *     closes, or the client can lose the answer
     */
    private boolean answered(Socket client, Body body, OutputStream out) throws IOException {
        Head head;
        try {
            head = Head.read(body.in);
        } catch (BadHead e) {
            refuse(out, null, 400, "Bad Request", e.getMessage(), null, "");
            return true;
        } catch (SocketException e) {
            if (e.getMessage() != null && e.getMessage().startsWith("head over")) {
                // Spec 185: no answer fits after a head this long, but the refusal is still logged.
                refusedEvent(null, 431, HEAD_TOO_LONG, null);
            }
            throw e;
        }
        if (head == null) {
            return false;
        }
        body.declaredBy(head);
        String caller = caller(head);
        if (caller == null) {
            // Spec 185 (D-221): a 407 is logged too, so a tool that never sends its proxy credentials shows in the
            // log.
            String why = head.header("proxy-authorization") == null ? NO_CREDENTIALS : WRONG_CREDENTIALS;
            refuse(
                    out,
                    null,
                    407,
                    "Proxy Authentication Required",
                    why,
                    head.start(),
                    "Proxy-Authenticate: Basic realm=\"jharness\"\r\n");
            return true;
        }
        // Review R3 (RFC 9112 2.2): a bare CR or LF inside a line could carry a second Host or a Transfer-Encoding
        // past
        // these checks to an upstream that reads it as a line end; F3: so could NUL and the other controls.
        if (controlCharacter(head)) {
            refuse(out, caller, 400, "Bad Request", CONTROL_CHARACTER, head.start(), "");
            return true;
        }
        String[] start = head.start().split(" ");
        if (start.length == 3 && (start[0].isEmpty() || !start[0].chars().allMatch(Head::tokenChar))) {
            // Review F3 (RFC 9110 9.1): a method is a token.
            refuse(out, caller, 400, "Bad Request", METHOD_NOT_TOKEN, head.start(), "");
            return true;
        }
        if (start.length == 3 && !start[2].equals("HTTP/1.1") && !start[2].equals("HTTP/1.0")) {
            refuse(out, caller, 400, "Bad Request", BAD_VERSION, head.start(), "");
            return true;
        }
        if (start.length != 3) {
            refuse(out, caller, 400, "Bad Request", BAD_REQUEST_LINE, head.start(), "");
            return true;
        }
        if (start[0].equals("CONNECT")) {
            return connect(client, body, out, start[1], caller);
        }
        if (start[1].toLowerCase(Locale.ROOT).startsWith("http://")) {
            return plain(client, body, out, head, start[0], start[1], start[2], caller);
        }
        refuse(out, caller, 400, "Bad Request", NOT_PROXIED, head.start(), "");
        return true;
    }

    /**
     * Review R3, F3 (RFC 9110 5.5): a control character (NUL, a bare CR or LF, DEL and the rest) anywhere in the request
     * line or a header line; a tab is allowed inside a value. Names are checked as tokens when the head is read.
     */
    private static boolean controlCharacter(Head head) {
        if (head.start().chars().anyMatch(c -> c < 0x20 || c == 0x7f)) {
            return true;
        }
        for (String[] h : head.headers()) {
            if ((h[0] + h[1]).chars().anyMatch(c -> (c < 0x20 && c != '\t') || c == 0x7f)) {
                return true;
            }
        }
        return false;
    }

    /** The caller the credentials name: {@code main} for the session's own, null for none or wrong ones. */
    private String caller(Head head) {
        String v = head.header("proxy-authorization");
        if (v == null) {
            return null;
        }
        if (MessageDigest.isEqual(v.strip().getBytes(StandardCharsets.UTF_8), expected)) {
            return "main";
        }
        return callerByHeader.get(v.strip());
    }

    /** @return whether the proxy answered itself, as in {@link #answered} */
    private boolean connect(Socket client, Body body, OutputStream out, String authority, String caller)
            throws IOException {
        HostPort hp = HostPort.parse(authority, -1);
        if (hp == null) {
            refuse(out, caller, 400, "Bad Request", BAD_CONNECT_TARGET, "CONNECT " + authority, "");
            return true;
        }
        InetAddress ip = check(hp.host(), hp.port(), caller);
        if (ip == null) {
            respond(out, 403, "Forbidden", DENIED_HEADER);
            return true;
        }
        Socket up = track(new Socket(), upstreams);
        try (up) {
            try {
                beforeTunnelConnects.run();
                up.connect(new InetSocketAddress(ip, hp.port()), CONNECT_TIMEOUT_MS);
            } catch (IOException e) {
                // Spec 185: only a failure to reach the host is the host's; the client's own failures below aren't
                // logged as it.
                failed(caller, hp.host(), hp.port(), e);
                if (closed || client.isClosed()) {
                    return false;
                }
                badGateway(out, hp.host() + ":" + hp.port(), e);
                return true;
            }
            out.write("HTTP/1.1 200 Connection Established\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
            out.flush();
            client.setSoTimeout(0);
            Thread toUp = Thread.ofVirtual().name("egress-proxy-tunnel").start(() -> pipe(body.in, up));
            pipe(up.getInputStream(), client);
            toUp.join(1000);
        } catch (IOException e) {
            // Spec 163: the client went away before or after the 200; once the tunnel is up, its bytes are the
            // client's.
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            upstreams.remove(up);
        }
        return false;
    }

    /**
     * Spec 193 (D-225): the Host a plain-http request is sent with: the checked URL's host and its port if the URL names
     * one, without user info. The client's own Host lines are dropped.
     */
    static String hostHeader(URI u) {
        return u.getPort() < 0 ? u.getHost() : u.getHost() + ":" + u.getPort();
    }

    /** @return whether the proxy answered itself, as in {@link #answered} */
    private boolean plain(
            Socket client,
            Body body,
            OutputStream out,
            Head head,
            String method,
            String target,
            String version,
            String caller)
            throws IOException {
        URI u;
        try {
            u = URI.create(target);
        } catch (IllegalArgumentException e) {
            refuse(out, caller, 400, "Bad Request", BAD_URL, method + " " + target, "");
            return true;
        }
        if (u.getHost() == null) {
            refuse(out, caller, 400, "Bad Request", NO_HOST, method + " " + target, "");
            return true;
        }
        if (head.header("transfer-encoding") != null) {
            refuse(out, caller, 411, "Length Required", NO_LENGTH, method + " " + target, "");
            return true;
        }
        // Spec 193 (D-225, RFC 9112 6.3): one Content-Length of 1 to 18 plain digits, or the proxy and the server could
        // split the body differently; anything else is refused before any rule or connection.
        List<String> lengths = new ArrayList<>();
        for (String[] h : head.headers()) {
            if (h[0].equalsIgnoreCase("content-length")) {
                lengths.add(h[1]);
            }
        }
        if (lengths.size() > 1) {
            refuse(out, caller, 400, "Bad Request", TWO_LENGTHS, method + " " + target, "");
            return true;
        }
        if (lengths.size() == 1 && contentLength(lengths.getFirst()) < 0) {
            refuse(out, caller, 400, "Bad Request", BAD_LENGTH, method + " " + target, "");
            return true;
        }
        String host = u.getHost().startsWith("[")
                ? u.getHost().substring(1, u.getHost().length() - 1)
                : u.getHost();
        int port = u.getPort() < 0 ? 80 : u.getPort();
        InetAddress ip = check(host, port, caller);
        if (ip == null) {
            respond(out, 403, "Forbidden", DENIED_HEADER);
            return true;
        }
        String path = u.getRawPath() == null || u.getRawPath().isEmpty() ? "/" : u.getRawPath();
        if (u.getRawQuery() != null) {
            path += "?" + u.getRawQuery();
        }
        Socket up = track(new Socket(), upstreams);
        boolean relayed = false;
        boolean toClient = false;
        try (up) {
            up.connect(new InetSocketAddress(ip, port), CONNECT_TIMEOUT_MS);
            OutputStream uo = up.getOutputStream();
            StringBuilder req = new StringBuilder(method)
                    .append(' ')
                    .append(path)
                    .append(' ')
                    .append(version)
                    .append("\r\n");
            // Spec 193 (D-225): the Host is the target the rules checked, never one the client sent.
            req.append("Host: ").append(hostHeader(u)).append("\r\n");
            for (String[] h : head.headers()) {
                String n = h[0].toLowerCase(Locale.ROOT);
                if (n.startsWith("proxy-") || n.equals("connection") || n.equals("keep-alive") || n.equals("host")) {
                    continue;
                }
                req.append(h[0]).append(": ").append(h[1]).append("\r\n");
            }
            req.append("Connection: close\r\n\r\n");
            uo.write(req.toString().getBytes(StandardCharsets.ISO_8859_1));
            client.setSoTimeout(bodyTimeoutMs);
            body.copyTo(uo);
            uo.flush();
            client.setSoTimeout(0);
            InputStream ui = new BufferedInputStream(up.getInputStream());
            Head resp = Head.read(ui);
            if (resp == null) {
                throw new SocketException("the server closed the connection without an answer");
            }
            StringBuilder rh = new StringBuilder(resp.start()).append("\r\n");
            for (String[] h : resp.headers()) {
                String n = h[0].toLowerCase(Locale.ROOT);
                if (n.equals("connection") || n.equals("keep-alive")) {
                    continue;
                }
                rh.append(h[0]).append(": ").append(h[1]).append("\r\n");
            }
            rh.append("Connection: close\r\n\r\n");
            toClient = true;
            out.write(rh.toString().getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
            relayed = true;
            ui.transferTo(new FlushingStream(out));
            out.flush();
        } catch (ClientSide e) {
            // Spec 185: the client's body ended early or stalled; the host did nothing wrong, so no network.failed.
            if (!closed && !client.isClosed()) {
                refuse(out, caller, 400, "Bad Request", e.getMessage(), method + " " + target, "");
                return true;
            }
        } catch (IOException e) {
            // Spec 163: after the response head went out, a 502 would land inside the body; the client sees the cut
            // instead.
            // Spec 185: a failure writing to the client is the client's, not the host's.
            if (!relayed && !toClient) {
                failed(caller, host, port, e);
            }
            // Spec 202: once the proxy is closing, its connections are cut, not answered. close() closes the open
            // sockets in
            // no set order, so the upstream one can go first and fail this read while the client's is still open; a 502
            // written then reached a client that should only see its connection end.
            if (!relayed && !toClient && !closed && !client.isClosed()) {
                try {
                    badGateway(out, host + ":" + port, e);
                    return true;
                } catch (IOException ignored) {
                    // the client went away too
                }
            }
        } finally {
            upstreams.remove(up);
        }
        return false;
    }

    // --- Decisions --------------------------------------------------------------------------

    /** The checked address to connect to, or null when blocked (events emitted either way). */
    InetAddress check(String host, int port) {
        return check(host, port, "main");
    }

    InetAddress check(String host, int port, String caller) {
        InetAddress[] ips;
        try {
            ips = resolver.resolve(host);
        } catch (UnknownHostException e) {
            blocked(caller, host, port, null, "cannot resolve " + host);
            return null;
        }
        if (ips == null || ips.length == 0) {
            blocked(caller, host, port, null, "cannot resolve " + host);
            return null;
        }
        NetworkRules r = rules;
        boolean ask = false;
        String reason = null;
        for (InetAddress ip : ips) {
            NetworkRules.Decision d = r.decide(host, port, ip);
            switch (d.action()) {
                case DENY -> {
                    blocked(caller, host, port, ip, d.reason());
                    return null;
                }
                case ASK -> ask = true;
                case ALLOW -> {
                    if (reason == null) {
                        reason = d.reason();
                    }
                }
            }
        }
        InetAddress pinned = ips[0];
        String key = key(host, port);
        if (ask) {
            reason = askUser(host, port, pinned, key, caller);
            if (reason == null) {
                return null;
            }
        }
        bus.publish(originOf(caller), "network.allowed", event(host, port, pinned, reason));
        return pinned;
    }

    /** @return the reason for an allow, or null when the user (or no one) said no */
    private String askUser(String host, int port, InetAddress ip, String key, String caller) {
        if (sessionAllows.contains(key)) {
            return "allowed for this session";
        }
        CallerAsker asker = callerAsker;
        if (caller != null && !caller.equals("main") && asker != null) {
            // Another agent's or a plugin's connection: the question names it and goes where its other questions go. It
            // may
            // be held for a while, so it doesn't hold up the session's other questions.
            bus.publish(
                    originOf(caller),
                    "network.asked",
                    event(host, port, ip, "no rule matched").put("caller", caller));
            var detail = Json.object()
                    .put("host", host)
                    .put("port", port)
                    .put("ip", ip.getHostAddress())
                    .put("caller", caller);
            Always offered = offer(detail);
            Prompter.Answer a = asker.ask(
                    caller,
                    new Operation(
                            "network", Operation.Kind.NETWORK, "connect " + key + " (for " + caller + ")", detail));
            return answered(a, offered, caller, host, port, ip, key);
        }
        synchronized (asking) {
            if (sessionAllows.contains(key)) {
                return "allowed for this session";
            }
            bus.publish(origin.get(), "network.asked", event(host, port, ip, "no rule matched"));
            var detail = Json.object().put("host", host).put("port", port).put("ip", ip.getHostAddress());
            Always offered = offer(detail);
            return answered(
                    prompter.ask(new Operation("network", Operation.Kind.NETWORK, "connect " + key, detail)),
                    offered,
                    caller,
                    host,
                    port,
                    ip,
                    key);
        }
    }

    /** @param offered what the question said an "always" counts for; the save keeps to it */
    private String answered(
            Prompter.Answer a, Always offered, String caller, String host, int port, InetAddress ip, String key) {
        switch (a) {
            case ONCE -> {
                sessionAllows.add(key);
                return "allowed by the user for this session";
            }
            case ALWAYS -> {
                sessionAllows.add(key);
                try {
                    keepTo(offered);
                    appendProjectRule("allow " + ruleTarget(host, port));
                } catch (IOException e) {
                    notice(
                            caller,
                            "The rule for " + key + " wasn't saved, so it counts for this session only: "
                                    + e.getMessage());
                    return "allowed by the user for this session (could not save the rule: " + e.getMessage() + ")";
                }
                try {
                    reload();
                } catch (ConfigException e) {
                    notice(
                            caller,
                            "The rule for " + key + " was saved to " + projectRules
                                    + ", but the rules can't be read again, so for now it counts for this session: "
                                    + e.getMessage());
                }
                return "allowed by the user; saved to " + projectRules;
            }
            case UNATTENDED -> {
                blocked(
                        caller,
                        host,
                        port,
                        ip,
                        "no one could answer (no turn was running, or a background subagent asked)");
                return null;
            }
            case NOBODY -> {
                blocked(caller, host, port, ip, "no one could answer, as this run has no prompt");
                return null;
            }
            default -> {
                blocked(caller, host, port, ip, "denied by the user");
                return null;
            }
        }
    }

    /** Whether the project's rules are the user's own, as in the home folder; an "always" then counts in every project. */
    public void rulesCountEverywhere(java.util.function.BooleanSupplier everywhere) {
        this.everywhere = everywhere;
    }

    private volatile java.util.function.BooleanSupplier everywhere = () -> false;

    /** What an "always" counts for. */
    private enum Always {
        SESSION,
        PROJECT,
        EVERY_PROJECT
    }

    private Always always() {
        return RulesEditor.link(projectRules) != null
                ? Always.SESSION
                : everywhere.getAsBoolean() ? Always.EVERY_PROJECT : Always.PROJECT;
    }

    /** Decides what an "always" would count for, and says so in the question unless it is simply this project. */
    private Always offer(com.fasterxml.jackson.databind.node.ObjectNode detail) {
        Always a = always();
        switch (a) {
            case SESSION -> {
                Path link = RulesEditor.link(projectRules);
                detail.put(
                        "always", "for this session" + (link == null ? "" : " (" + link.getFileName() + " is a link)"));
            }
            case EVERY_PROJECT -> detail.put("always", "for every project");
            case PROJECT -> {
                if (!rules.trusted()) {
                    detail.put("always", "for this project, once you trust it");
                }
            }
        }
        return a;
    }

    /** Throws unless a save now counts for what the question said: the files may have changed while it waited. */
    private void keepTo(Always offered) throws IOException {
        RulesEditor.refuseLink(projectRules);
        if (always() != offered) {
            throw new IOException(projectRules + " changed while the question waited");
        }
    }

    private void notice(String caller, String text) {
        bus.publish(originOf(caller), "session.log_notice", Json.object().put("notice", text));
    }

    /** Appends a line to the project's rules file (D-047); never through a link, which a project could bring. */
    private void appendProjectRule(String line) throws IOException {
        Files.createDirectories(projectRules.getParent());
        String prefix = Files.exists(projectRules)
                        && Files.size(projectRules) > 0
                        && !Files.readString(projectRules, StandardCharsets.UTF_8)
                                .endsWith("\n")
                ? "\n"
                : "";
        Files.writeString(
                projectRules,
                prefix + line + "\n",
                StandardCharsets.UTF_8,
                StandardOpenOption.CREATE,
                StandardOpenOption.APPEND,
                java.nio.file.LinkOption.NOFOLLOW_LINKS);
    }

    static String key(String host, int port) {
        return (host.contains(":") ? "[" + host + "]" : host) + ":" + port;
    }

    static String ruleTarget(String host, int port) {
        return key(host.toLowerCase(Locale.ROOT), port);
    }

    /**
     * Spec 186 (D-222, review R3 of PR #294): every reason a refusal is logged with. Each is the proxy's own fixed text,
     * never a request's; {@link #refusedEvent} logs any other as {@link #OTHER_REFUSAL}, so no reason comes from input and
     * the limit's keys stay this few.
     */
    static final String NO_CREDENTIALS = "the request came without proxy credentials";

    static final String WRONG_CREDENTIALS = "the request's proxy credentials are not this session's";
    static final String HEAD_TOO_LONG = "the request head is over " + MAX_HEAD + " bytes";
    static final String BAD_REQUEST_LINE = "the request line is not METHOD TARGET VERSION";
    static final String NOT_PROXIED = "only CONNECT and absolute http:// requests are proxied";
    static final String BAD_CONNECT_TARGET = "the CONNECT target is not host:port";
    static final String BAD_URL = "the request's URL is not valid";
    static final String NO_HOST = "the request's URL has no host";
    static final String NO_LENGTH = "a request body must have a Content-Length";
    static final String BAD_LENGTH = "the request's Content-Length is not 1 to 18 digits";
    static final String TWO_LENGTHS = "the request has more than one Content-Length";
    static final String CONTROL_CHARACTER = "a line of the request head has a control character";
    static final String METHOD_NOT_TOKEN = "the request's method is not a token";
    static final String BAD_VERSION = "the request's version is not HTTP/1.0 or HTTP/1.1";
    static final String BODY_STALLED = "the request body stalled or broke off";
    static final String BODY_SHORT = "the request body ended before its Content-Length";
    static final String FOLDED_HEADER = "a header line is folded onto the one before it";
    static final String NO_HEADER_NAME = "a header line has no name or no colon";
    static final String BAD_HEADER_NAME = "a header name has whitespace or a character a name can't have";
    static final String TWO_AUTHORIZATIONS = "the request has more than one Proxy-Authorization header";
    static final String OTHER_REFUSAL = "the request was refused";
    static final java.util.Set<String> REFUSAL_REASONS = java.util.Set.of(
            NO_CREDENTIALS,
            WRONG_CREDENTIALS,
            HEAD_TOO_LONG,
            BAD_REQUEST_LINE,
            NOT_PROXIED,
            BAD_CONNECT_TARGET,
            BAD_URL,
            NO_HOST,
            NO_LENGTH,
            BAD_LENGTH,
            TWO_LENGTHS,
            CONTROL_CHARACTER,
            METHOD_NOT_TOKEN,
            BAD_VERSION,
            BODY_STALLED,
            BODY_SHORT,
            FOLDED_HEADER,
            NO_HEADER_NAME,
            BAD_HEADER_NAME,
            TWO_AUTHORIZATIONS,
            OTHER_REFUSAL);
    /** Spec 186: a summary names at most this many of the hosts it left out, each cut to {@link #SUMMARY_HOST_LENGTH}. */
    static final int SUMMARY_HOSTS = 3;

    static final int SUMMARY_HOST_LENGTH = 64;

    /**
     * Spec 185 (D-221): answers {@code status} and logs {@code network.refused}, for a request the proxy turned away before its
     * rules: no or wrong credentials, a request it can't read. {@code request} is the method and target, never a header.
     */
    private void refuse(
            OutputStream out, String caller, int status, String text, String reason, String request, String extra)
            throws IOException {
        refusedEvent(caller, status, reason, request);
        respond(out, status, text, extra);
    }

    /**
     * Spec 185: at most this many {@code network.refused} events a minute for each status and reason. Any local process can
     * open the proxy's port, so a flood of bad requests would otherwise flood the session log; past the limit, one summary line
     * says how many weren't logged. The reason is part of the key (re-review R1) because the JDK's HttpClient and Maven send
     * credentials only after a credential-less 407, a normal challenge each time; those can't use up the budget of a wrong
     * password or a refused head. Every reason is a fixed text of the proxy's, so the keys stay few.
     */
    static final int REFUSALS_PER_MINUTE = 20;

    static final long MINUTE_NANOS = 60_000_000_000L;
    private final Object refusalLock = new Object();
    private final java.util.Map<String, Counts> refusals = new java.util.TreeMap<>();

    /** One minute's refusals of one status and reason: logged, left out, and the first few hosts left out. */
    private static final class Counts {
        int logged;
        int left;
        final java.util.Set<String> hosts = new java.util.LinkedHashSet<>();
    }

    private long refusalWindow = Long.MIN_VALUE;
    /** Tests replace the clock that the refusal limit counts minutes with. */
    volatile java.util.function.LongSupplier nanos = System::nanoTime;

    /** @return whether this refusal is logged; publishes the last minute's summaries when a new minute starts */
    private boolean admitRefusal(int status, String reason, String request) {
        List<Object[]> summaries = new ArrayList<>();
        boolean admit;
        synchronized (refusalLock) {
            long now = nanos.getAsLong();
            if (refusalWindow == Long.MIN_VALUE || now - refusalWindow >= MINUTE_NANOS) {
                pending(summaries);
                refusalWindow = now;
            }
            Counts c = refusals.computeIfAbsent(status + " " + reason, k -> new Counts());
            admit = c.logged < REFUSALS_PER_MINUTE;
            if (admit) {
                c.logged++;
            } else {
                c.left++;
                String host = request == null ? null : summaryHost(request);
                if (host != null && c.hosts.size() < SUMMARY_HOSTS) {
                    c.hosts.add(host);
                }
            }
        }
        summaries.forEach(this::publishSuppressed);
        return admit;
    }

    /** Moves the counts of refusals not logged into {@code summaries} and clears them; call under {@link #refusalLock}. */
    private void pending(List<Object[]> summaries) {
        refusals.forEach((key, c) -> {
            if (c.left > 0) {
                int sp = key.indexOf(' ');
                summaries.add(new Object[] {
                    Integer.parseInt(key.substring(0, sp)), key.substring(sp + 1), c.left, List.copyOf(c.hosts)
                });
            }
        });
        refusals.clear();
    }

    private void publishSuppressed(Object[] x) {
        int count = (Integer) x[2];
        var e = Json.object()
                .put("status", (Integer) x[0])
                .put("reason", count + " more in a minute weren't logged one by one: " + x[1])
                .put("suppressed", count);
        @SuppressWarnings("unchecked")
        List<String> hosts = (List<String>) x[3];
        if (!hosts.isEmpty()) {
            // Spec 186 (review R3 of PR #294): which hosts the left-out requests went to, a few of them, apart from the
            // reason.
            var a = e.putArray("hosts");
            hosts.forEach(a::add);
        }
        bus.publish(origin.get(), "network.refused", e);
    }

    /** Spec 185: the summaries of refusals not yet logged, when the proxy closes. */
    private void flushRefusals() {
        List<Object[]> summaries = new ArrayList<>();
        synchronized (refusalLock) {
            pending(summaries);
        }
        summaries.forEach(this::publishSuppressed);
    }

    // package-private for EgressProxyTest (spec 193)
    void refusedEvent(String caller, int status, String given, String request) {
        String reason = REFUSAL_REASONS.contains(given) ? given : OTHER_REFUSAL;
        if (closed || !admitRefusal(status, reason, request)) {
            // Spec 185: a connection the close itself broke off isn't refused or failed; anything else is still logged.
            return;
        }
        var e = Json.object().put("status", status).put("reason", reason);
        if (request != null) {
            e.put("request", requestSummary(request));
        }
        if (caller != null && !caller.equals("main")) {
            e.put("caller", caller);
        }
        bus.publish(originOf(caller), "network.refused", e);
    }

    /**
     * The method and where the request goes, for an event: {@code CONNECT host:port} or {@code GET http://host:port}. The
     * path, the query and any user part are left out, since a URL can carry a token.
     */
    static String requestSummary(String request) {
        String[] p = request.replaceAll("\\p{Cntrl}", " ").strip().split(" +");
        String method = p[0].length() > 20 ? p[0].substring(0, 20) : p[0];
        if (p.length < 2) {
            return method;
        }
        String t = p[1];
        if (method.equals("CONNECT")) {
            t = t.substring(t.lastIndexOf('@') + 1);
            return method + " " + (t.length() > 200 ? t.substring(0, 200) : t);
        }
        try {
            URI u = URI.create(t);
            if (u.getScheme() != null && u.getHost() != null) {
                return method + " " + u.getScheme() + "://" + u.getHost() + (u.getPort() < 0 ? "" : ":" + u.getPort());
            }
        } catch (IllegalArgumentException ex) {
            // not a URL
        }
        return method + " (a target that is not an absolute URL)";
    }

    /**
     * Spec 186: the host and port a refused request went to, for a summary: {@code host:port} from {@link #requestSummary},
     * at most {@link #SUMMARY_HOST_LENGTH} characters; null when it names none.
     */
    static String summaryHost(String request) {
        String r = requestSummary(request);
        int sp = r.indexOf(' ');
        if (sp < 0 || r.endsWith("(a target that is not an absolute URL)")) {
            return null;
        }
        String t = r.substring(sp + 1);
        int scheme = t.indexOf("://");
        if (scheme >= 0) {
            t = t.substring(scheme + 3);
        }
        return t.isEmpty() ? null : t.length() > SUMMARY_HOST_LENGTH ? t.substring(0, SUMMARY_HOST_LENGTH) : t;
    }

    /** Spec 185: an allowed connection that failed upstream, answered with a 502, is logged as {@code network.failed}. */
    private void failed(String caller, String host, int port, IOException why) {
        if (closed) {
            return; // Spec 185: closing the proxy broke the connection off; the host did nothing wrong
        }
        String reason = why.getMessage() == null || why.getMessage().isBlank()
                ? why.getClass().getSimpleName()
                : why.getMessage();
        bus.publish(
                originOf(caller),
                "network.failed",
                Json.object().put("host", host).put("port", port).put("reason", reason.replaceAll("[\\r\\n]+", " ")));
    }

    private void blocked(String caller, String host, int port, InetAddress ip, String reason) {
        bus.publish(originOf(caller), "network.blocked", event(host, port, ip, reason));
    }

    /** The session's origin for main's connections; the caller's own for another agent's or a plugin's. */
    private Origin originOf(String caller) {
        Origin o = origin.get();
        return caller == null || caller.equals("main") ? o : new Origin(caller, o.turn());
    }

    private static com.fasterxml.jackson.databind.node.ObjectNode event(
            String host, int port, InetAddress ip, String reason) {
        var e = Json.object().put("host", host).put("port", port);
        if (ip != null) {
            e.put("ip", ip.getHostAddress());
        }
        return e.put("reason", reason);
    }

    // --- Plumbing ---------------------------------------------------------------------------

    /** Marks the proxy's own refusals, so a client can tell them from a server's 403 (spec 016). */
    public static final String DENIED = "X-JHarness-Proxy";

    private static final String DENIED_HEADER = DENIED + ": denied\r\n";

    private static void respond(OutputStream out, int code, String text, String extra) throws IOException {
        out.write(("HTTP/1.1 " + code + " " + text + "\r\n" + extra + "Content-Length: 0\r\nConnection: close\r\n\r\n")
                .getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    /** How long, and how much of, what a client still sends is read after the proxy's own answer. */
    static final long DRAIN_NANOS = 2_000_000_000L;

    static final long DRAIN_BYTES = 16L << 20;

    /** What follows a request's head on the client's connection, and how much of it is still to come. */
    static final class Body {
        final InputStream in;
        /** The bytes not read yet; {@link Long#MAX_VALUE} when their number isn't known. */
        private long left = Long.MAX_VALUE;

        Body(InputStream in) {
            this.in = in;
        }

        /**
         * Takes the length from the request's head. It isn't known for a chunked body, for a length the proxy refuses, and
         * after a CONNECT, whose client may send the tunnel's first bytes without waiting for the answer.
         */
        void declaredBy(Head head) {
            List<String> lengths = head.headers().stream()
                    .filter(h -> h[0].equalsIgnoreCase("content-length"))
                    .map(h -> h[1])
                    .toList();
            if (head.start().startsWith("CONNECT ") || head.header("transfer-encoding") != null || lengths.size() > 1) {
                return;
            }
            long n = lengths.isEmpty() ? 0 : contentLength(lengths.getFirst());
            left = n < 0 ? Long.MAX_VALUE : n;
        }

        /** Relays the whole body; what was read counts as read, also when writing it on fails. */
        void copyTo(OutputStream out) throws IOException {
            byte[] buf = new byte[8192];
            while (left > 0) {
                int r;
                try {
                    r = in.read(buf, 0, (int) Math.min(buf.length, left));
                } catch (IOException e) {
                    // A fixed reason: it keys the refusal limit (re-review R1).
                    throw new ClientSide(BODY_STALLED, e);
                }
                if (r < 0) {
                    throw new ClientSide(BODY_SHORT, null);
                }
                left -= r;
                out.write(buf, 0, r);
            }
        }

        /**
         * After the proxy's own answer, ends the output, so the client sees the answer's end at once, and reads what the
         * client still sends: closing a connection with unread bytes, or before more arrive, resets it, and the client then
         * often loses the answer. Bounded in time and bytes, so no client holds the connection open.
         */
        void drain(Socket client, long nanos) {
            long most = Math.min(left, DRAIN_BYTES);
            long end = System.nanoTime() + nanos;
            byte[] buf = new byte[16 * 1024];
            try {
                client.shutdownOutput();
                while (most > 0) {
                    long ms = (end - System.nanoTime()) / 1_000_000L;
                    if (ms <= 0) {
                        return;
                    }
                    client.setSoTimeout((int) ms);
                    int n = in.read(buf, 0, (int) Math.min(buf.length, most));
                    if (n < 0) {
                        return;
                    }
                    most -= n;
                }
            } catch (IOException e) {
                // The time is up, or the client went away: it had its answer.
            }
        }
    }

    /** Spec 163: a 502 that says what failed, so the client's error names it instead of an empty body. */
    static void badGateway(OutputStream out, String target, IOException why) throws IOException {
        String reason = why.getMessage() == null || why.getMessage().isBlank()
                ? why.getClass().getSimpleName()
                : why.getMessage();
        byte[] body = ("jharness egress proxy: cannot reach " + target + ": " + reason.replaceAll("[\\r\\n]+", " ")
                        + "\n")
                .getBytes(StandardCharsets.UTF_8);
        out.write(("HTTP/1.1 502 Bad Gateway\r\n" + DENIED
                        + ": upstream\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: " + body.length
                        + "\r\nConnection: close\r\n\r\n")
                .getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }

    /** Spec 185: reading the client's request body failed: the client's fault, not the host's. */
    static final class ClientSide extends IOException {
        private static final long serialVersionUID = 1L;

        ClientSide(String reason, Throwable cause) {
            super(reason, cause);
        }
    }

    /** Copies until EOF, then half-closes the other side so the peer sees the end. */
    private static void pipe(InputStream in, Socket to) {
        try {
            in.transferTo(new FlushingStream(to.getOutputStream()));
        } catch (IOException e) {
            // either side closed
        } finally {
            try {
                to.shutdownOutput();
            } catch (IOException | UnsupportedOperationException e) {
                // already closed
            }
        }
    }

    /** Flushes after every write, so streamed responses (SSE) reach the client as they arrive. */
    private static final class FlushingStream extends OutputStream {
        private final OutputStream out;

        FlushingStream(OutputStream out) {
            this.out = out;
        }

        @Override
        public void write(int b) throws IOException {
            out.write(b);
            out.flush();
        }

        @Override
        public void write(byte[] b, int off, int len) throws IOException {
            out.write(b, off, len);
            out.flush();
        }
    }

    record HostPort(String host, int port) {
        /** {@code host:port} or {@code [v6]:port}; {@code defaultPort} when the port is missing (-1 = required). */
        static HostPort parse(String s, int defaultPort) {
            String host;
            String port = null;
            if (s.startsWith("[")) {
                int c = s.indexOf(']');
                if (c < 0) {
                    return null;
                }
                host = s.substring(1, c);
                if (c + 1 < s.length()) {
                    if (s.charAt(c + 1) != ':') {
                        return null;
                    }
                    port = s.substring(c + 2);
                }
            } else {
                int c = s.lastIndexOf(':');
                if (c < 0) {
                    host = s;
                } else {
                    host = s.substring(0, c);
                    port = s.substring(c + 1);
                }
            }
            if (host.isEmpty()) {
                return null;
            }
            int p;
            if (port == null) {
                if (defaultPort < 0) {
                    return null;
                }
                p = defaultPort;
            } else {
                if (!port.matches("[0-9]{1,5}")) {
                    return null;
                }
                p = Integer.parseInt(port);
            }
            return p < 1 || p > 65535 ? null : new HostPort(host, p);
        }
    }

    /** Spec 185: a head the proxy reads to the end but refuses with a 400 for how it is written. */
    static final class BadHead extends SocketException {
        private static final long serialVersionUID = 1L;

        BadHead(String reason) {
            super(reason);
        }
    }

    /**
     * Review R2 (fifth round): a Content-Length value's number, or -1 unless it is 1 to 18 ASCII digits once the OWS at its
     * ends is off. One pass, no regex: the value is the peer's.
     */
    static long contentLength(String v) {
        String cl = Head.trimOws(v);
        if (cl.isEmpty() || cl.length() > 18) {
            return -1;
        }
        for (int i = 0; i < cl.length(); i++) {
            if (cl.charAt(i) < '0' || cl.charAt(i) > '9') {
                return -1;
            }
        }
        return Long.parseLong(cl);
    }

    /** A request or response head: the start line and headers, at most {@link #MAX_HEAD} bytes. */
    record Head(String start, List<String[]> headers) {

        /**
         * Review R4 (fourth round): OWS (spaces and tabs only) off both ends, in one pass from each; a regex here backtracks
         * over every long run of spaces inside a value.
         */
        static String trimOws(String v) {
            int from = 0;
            int to = v.length();
            while (from < to && (v.charAt(from) == ' ' || v.charAt(from) == '\t')) {
                from++;
            }
            while (to > from && (v.charAt(to - 1) == ' ' || v.charAt(to - 1) == '\t')) {
                to--;
            }
            return v.substring(from, to);
        }

        /** RFC 9110 5.6.2: the characters of a token, which a field name is. */
        static boolean tokenChar(int c) {
            return c > 32 && c < 127 && "()<>@,;:\\\"/[]?={}".indexOf(c) < 0;
        }

        String header(String name) {
            for (String[] h : headers) {
                if (h[0].equalsIgnoreCase(name)) {
                    return h[1];
                }
            }
            return null;
        }

        /** @return null on EOF before any byte; throws when the head is too long or malformed */
        static Head read(InputStream in) throws IOException {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            int prev3 = -1;
            int prev2 = -1;
            int prev1 = -1;
            while (true) {
                int b = in.read();
                if (b < 0) {
                    if (buf.size() == 0) {
                        return null;
                    }
                    throw new SocketException("connection closed inside the head");
                }
                buf.write(b);
                if (buf.size() > MAX_HEAD) {
                    throw new SocketException("head over " + MAX_HEAD + " bytes");
                }
                if (prev3 == '\r' && prev2 == '\n' && prev1 == '\r' && b == '\n') {
                    break;
                }
                prev3 = prev2;
                prev2 = prev1;
                prev1 = b;
            }
            String[] lines = buf.toString(StandardCharsets.ISO_8859_1).split("\r\n");
            List<String[]> headers = new ArrayList<>();
            for (int i = 1; i < lines.length; i++) {
                if (lines[i].isEmpty()) {
                    continue;
                }
                char first = lines[i].charAt(0);
                if (first == ' ' || first == '\t') {
                    // Spec 185, RFC 9112 5.2: obsolete line folding is refused, not joined.
                    throw new BadHead(FOLDED_HEADER);
                }
                int c = lines[i].indexOf(':');
                if (c <= 0) {
                    // Spec 185 (re-review R2): refused and logged like the other heads it can't read, not just closed.
                    throw new BadHead(NO_HEADER_NAME);
                }
                String name = lines[i].substring(0, c);
                if (!name.chars().allMatch(Head::tokenChar)) {
                    // Spec 185, RFC 9112 5.1: no whitespace between a field name and its colon.
                    throw new BadHead(BAD_HEADER_NAME);
                }
                // Review R5 (third round, RFC 9110 5.5): only OWS (spaces and tabs) is trimmed, so a control character
                // at
                // a value's end stays for the control check to refuse.
                headers.add(new String[] {name, trimOws(lines[i].substring(c + 1))});
            }
            Head h = new Head(lines[0], headers);
            if (h.headers.stream()
                            .filter(x -> x[0].equalsIgnoreCase("proxy-authorization"))
                            .count()
                    > 1) {
                // Spec 185: two sets of credentials; whichever was read first would win.
                throw new BadHead(TWO_AUTHORIZATIONS);
            }
            return h;
        }
    }
}
