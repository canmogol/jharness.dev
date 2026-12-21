package dev.jharness.events;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.node.TextNode;
import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.OpenOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.FileAttribute;
import java.nio.file.attribute.PosixFileAttributes;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;

/**
 * Spec 206 (D-235): the model body log, {@code <session>.bodies.jsonl} beside the session log. One JSON line per model
 * request (written before it is sent) and per response (written when it ends, fails or is cancelled). Secret header values,
 * the given secret values and secret-looking URL parts are always {@code [redacted]}. The file is created mode 0600 with
 * {@code O_EXCL} and never through a link; a body or stream over {@link #MAX_BODY} is cut, and the file stops at
 * {@link #maxFile} with one notice line. Lines are written on the log's own thread, which nothing interrupts: an interrupt
 * (Esc) on the caller's thread would close a {@link FileChannel}.
 */
public final class BodyLog implements AutoCloseable {

    /** The most bytes of one request body or response stream logged. */
    public static final long MAX_BODY = 8L * 1024 * 1024;
    /** The most bytes of one body log. */
    public static final long MAX_FILE = 256L * 1024 * 1024;
    /** Captured past {@link #MAX_BODY}, so redaction that shortens the text still leaves a full cut. */
    static final int SLACK = 64 * 1024;
    /** Shorter secret values aren't replaced in text: a 1-character one would mask every match (as spec 193). */
    public static final int MIN_SECRET = 4;

    public static final String REDACTED = "[redacted]";
    public static final String SUFFIX = ".bodies.jsonl";
    public static final String COMPLETE = "complete";
    public static final String ERROR = "error";
    public static final String CANCELLED = "cancelled";

    private static final Set<String> SECRET_HEADERS =
            Set.of("x-api-key", "authorization", "proxy-authorization", "cookie", "set-cookie");
    private static final List<String> SECRET_HEADER_PARTS = List.of("key", "token", "secret");
    private static final List<String> SECRET_QUERY_PARTS =
            List.of("key", "token", "secret", "auth", "password", "sig", "credential");
    private static final Set<PosixFilePermission> FILE = PosixFilePermissions.fromString("rw-------");

    private final Path path;
    private final long maxFile;
    /** Ids differ between runs that append to one file (a resumed session). */
    private final String prefix = String.format("%08x", RANDOM.nextInt());

    private static final java.security.SecureRandom RANDOM = new java.security.SecureRandom();
    /** The folder the file goes in. */
    private final Path folder;

    private final AtomicLong next = new AtomicLong();
    private final List<String> secrets = new CopyOnWriteArrayList<>();
    private final ExecutorService writer;
    private volatile Consumer<String> notices = n -> {};

    // Touched only on the writer thread.
    private FileChannel channel;
    private long size;
    /** Set once the log won't write again: refused, full or closed. */
    private boolean stopped;

    private boolean failing;
    private volatile boolean closed;
    private final java.util.concurrent.atomic.AtomicBoolean used = new java.util.concurrent.atomic.AtomicBoolean();

    BodyLog(Path path, long maxFile) {
        this.path = path.toAbsolutePath();
        this.folder = java.util.Objects.requireNonNull(this.path.getParent(), "a body log needs a folder");
        this.maxFile = maxFile;
        this.writer = Executors.newSingleThreadExecutor(
                Thread.ofPlatform().daemon().name("jharness-body-log").factory());
    }

    /** The body log beside a session's log; the file is made when the first line is written. */
    public static BodyLog open(Path home, Path workspace, String session) {
        return new BodyLog(pathFor(home, workspace, session), MAX_FILE);
    }

    /** Tests: a log at {@code file} with its own file cap. */
    public static BodyLog at(Path file, long maxFile) {
        return new BodyLog(file, maxFile);
    }

    public static Path pathFor(Path home, Path workspace, String session) {
        return SessionLog.pathFor(home, workspace, session).resolveSibling(session + SUFFIX);
    }

    /** The body log beside a session log file ({@code <id>.jsonl}). */
    public static Path beside(Path sessionLog) {
        String n = String.valueOf(sessionLog.getFileName());
        String id = n.endsWith(".jsonl") ? n.substring(0, n.length() - ".jsonl".length()) : n;
        return sessionLog.resolveSibling(id + SUFFIX);
    }

    public Path path() {
        return path;
    }

    /** Values replaced wherever they appear in every exchange (the session's tokens and the reviewer's key). */
    public void secrets(Collection<String> values) {
        for (String v : values) {
            if (v != null && !v.isBlank() && !secrets.contains(v)) {
                secrets.add(v);
            }
        }
    }

    /** Where a failure to write and the cap are said, once each; called on the log's thread. */
    public void onNotice(Consumer<String> notices) {
        this.notices = notices;
    }

    /**
     * Writes the request line and returns the exchange its response belongs to.
     *
     * @param secrets values to redact in this exchange (the profile's key), besides the session's
     */
    public Exchange request(
            String agent,
            String profile,
            int attempt,
            String method,
            URI url,
            Map<String, List<String>> headers,
            String body,
            Collection<String> secrets) {
        if (closed) {
            return Exchange.NONE;
        }
        List<String> all = secretList(secrets);
        String id = prefix + "-" + next.incrementAndGet();
        ObjectNode o = Json.object()
                .put("kind", "request")
                .put("id", id)
                .put("time", Instant.now().toString());
        o.put("agent", agent)
                .put("profile", profile)
                .put("attempt", attempt)
                .put("method", method)
                .put("url", redactUrl(url, all));
        o.set("headers", headers(headers, all));
        if (body != null) {
            String red = redact(body, all);
            long full = body.getBytes(StandardCharsets.UTF_8).length;
            byte[] b = red.getBytes(StandardCharsets.UTF_8);
            if (b.length > MAX_BODY) {
                o.put("body", cut(b, MAX_BODY)).put("truncated", true).put("size", full);
            } else {
                JsonNode parsed;
                try {
                    parsed = Json.parse(red);
                } catch (IllegalArgumentException e) {
                    parsed = TextNode.valueOf(red);
                }
                o.set("body", parsed);
            }
        }
        if (!write(o)) {
            return Exchange.NONE;
        }
        return new Exchange(this, id, all);
    }

    private List<String> secretList(Collection<String> extra) {
        List<String> all = new ArrayList<>(secrets);
        if (extra != null) {
            for (String v : extra) {
                if (v != null && !v.isBlank() && !all.contains(v)) {
                    all.add(v);
                }
            }
        }
        return List.copyOf(all);
    }

    /** One request and its response; {@link #NONE} when nothing was logged. */
    public static final class Exchange {

        /** Logs nothing; its streams pass through. */
        public static final Exchange NONE = new Exchange(null, null, List.of());

        private final BodyLog log;
        private final String id;
        private final List<String> secrets;
        private final long started = System.nanoTime();
        private final ByteArrayOutputStream captured = new ByteArrayOutputStream();
        private long total;
        private int status;
        private Map<String, List<String>> headers = Map.of();
        private boolean ended;

        private Exchange(BodyLog log, String id, List<String> secrets) {
            this.log = log;
            this.id = id;
            this.secrets = secrets;
        }

        /** The id on both lines and on {@code model.request} and {@code model.response}, or null when nothing was logged. */
        public String id() {
            return id;
        }

        public boolean logged() {
            return id != null;
        }

        /** The response's status and headers, once they came. */
        public synchronized void received(int status, Map<String, List<String>> headers) {
            this.status = status;
            this.headers = headers == null ? Map.of() : headers;
        }

        /** {@code in}, keeping a copy of what is read from it for the response line. */
        public InputStream capture(InputStream in) {
            if (id == null) {
                return in;
            }
            return new FilterInputStream(in) {
                @Override
                public int read() throws IOException {
                    int b = super.read();
                    if (b >= 0) {
                        keep(new byte[] {(byte) b}, 0, 1);
                    }
                    return b;
                }

                @Override
                public int read(byte[] b, int off, int len) throws IOException {
                    int n = super.read(b, off, len);
                    if (n > 0) {
                        keep(b, off, n);
                    }
                    return n;
                }
            };
        }

        /** Bytes of the response read some other way (a whole body). */
        public void bytes(byte[] b) {
            if (id != null && b != null) {
                keep(b, 0, b.length);
            }
        }

        private synchronized void keep(byte[] b, int off, int len) {
            total += len;
            long room = MAX_BODY + SLACK - captured.size();
            if (room > 0) {
                captured.write(b, off, (int) Math.min(room, len));
            }
        }

        /** Writes the response line, once: {@link BodyLog#COMPLETE}, {@link BodyLog#ERROR} with the reason, or {@link BodyLog#CANCELLED}. */
        public void ended(String end, String reason) {
            if (id == null) {
                return;
            }
            ObjectNode o;
            synchronized (this) {
                if (ended) {
                    return;
                }
                ended = true;
                o = Json.object()
                        .put("kind", "response")
                        .put("id", id)
                        .put("time", Instant.now().toString());
                if (status > 0) {
                    o.put("status", status);
                } else {
                    o.putNull("status");
                }
                o.set("headers", BodyLog.headers(headers, secrets));
                o.put("durationMs", (System.nanoTime() - started) / 1_000_000);
                byte[] raw = captured.toByteArray();
                String text = redact(redactStream(new String(raw, StandardCharsets.UTF_8), secrets), secrets);
                boolean cut = total > raw.length;
                if (cut) {
                    // The capture stopped inside the stream: a secret it ends in the middle of loses what it shows.
                    text = dropSecretPrefix(text, secrets);
                }
                byte[] b = text.getBytes(StandardCharsets.UTF_8);
                if (b.length > MAX_BODY || cut || total > MAX_BODY) {
                    o.put("stream", cut(b, MAX_BODY)).put("truncated", true).put("size", total);
                } else {
                    o.put("stream", text);
                }
                o.put("end", end);
                if (reason != null && !ERROR.equals(end) && !CANCELLED.equals(end)) {
                    reason = null;
                }
                if (reason != null) {
                    o.put("reason", redact(reason, secrets));
                }
            }
            log.write(o);
        }
    }

    /** Header values by name, lower-cased; secret ones are {@code [redacted]}, the rest have secret values replaced. */
    static ObjectNode headers(Map<String, List<String>> headers, List<String> secrets) {
        ObjectNode o = Json.object();
        TreeMap<String, String> sorted = new TreeMap<>();
        headers.forEach((k, v) -> {
            if (k != null) {
                String n = k.toLowerCase(Locale.ROOT);
                String joined = String.join(", ", v);
                sorted.merge(n, joined, (a, b) -> a + ", " + b);
            }
        });
        sorted.forEach((k, v) -> o.put(k, secretHeader(k) ? REDACTED : redact(v, secrets)));
        return o;
    }

    /** {@code x-api-key}, {@code authorization}, {@code proxy-authorization}, cookies, and any name holding key, token or secret. */
    public static boolean secretHeader(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        return SECRET_HEADERS.contains(n) || SECRET_HEADER_PARTS.stream().anyMatch(n::contains);
    }

    /** The URL with its user part and secret-looking query values {@code [redacted]}, and secret values replaced. */
    static String redactUrl(URI url, List<String> secrets) {
        if (url == null) {
            return null;
        }
        String s = url.toString();
        String user = url.getRawUserInfo();
        if (user != null) {
            s = s.replace(user + "@", REDACTED + "@");
        }
        String q = url.getRawQuery();
        if (q != null) {
            StringBuilder b = new StringBuilder();
            for (String part : q.split("&", -1)) {
                if (!b.isEmpty()) {
                    b.append('&');
                }
                int eq = part.indexOf('=');
                String name = (eq < 0 ? part : part.substring(0, eq)).toLowerCase(Locale.ROOT);
                if (eq >= 0 && SECRET_QUERY_PARTS.stream().anyMatch(name::contains)) {
                    b.append(part, 0, eq + 1).append(REDACTED);
                } else {
                    b.append(part);
                }
            }
            s = s.replace("?" + q, "?" + b);
        }
        return redact(s, secrets);
    }

    /** Every secret of at least {@link #MIN_SECRET} characters replaced: as is, JSON-escaped and URL-encoded. */
    public static String redact(String text, List<String> secrets) {
        if (text == null || text.isEmpty() || secrets.isEmpty()) {
            return text;
        }
        String out = text;
        for (String v : variants(secrets)) {
            out = out.replace(v, REDACTED);
        }
        return out;
    }

    /** Each secret's forms, longest first, so a longer form is replaced before a shorter one inside it. */
    private static List<String> variants(List<String> secrets) {
        List<String> v = new ArrayList<>();
        for (String s : secrets) {
            if (s == null || s.length() < MIN_SECRET) {
                continue;
            }
            String j = jsonEscaped(s);
            for (String f :
                    List.of(s, s.strip(), j, j.replace("/", "\\/"), URLEncoder.encode(s, StandardCharsets.UTF_8))) {
                if (f.length() >= MIN_SECRET && !v.contains(f)) {
                    v.add(f);
                }
            }
        }
        v.sort(Comparator.comparingInt(String::length).reversed());
        return v;
    }

    private static String jsonEscaped(String s) {
        String w = Json.write(TextNode.valueOf(s));
        return w.substring(1, w.length() - 1);
    }

    /** One string in a stream: a JSON string value of a {@code data:} line, or a data line that isn't JSON. */
    private static final class Piece {
        final int line;
        final JsonNode root;
        final com.fasterxml.jackson.databind.node.ContainerNode<?> parent;
        final String field;
        final int index;
        String value;
        boolean changed;

        Piece(
                int line,
                JsonNode root,
                com.fasterxml.jackson.databind.node.ContainerNode<?> parent,
                String field,
                int index,
                String value) {
            this.line = line;
            this.root = root;
            this.parent = parent;
            this.field = field;
            this.index = index;
            this.value = value;
        }
    }

    /**
     * Review F1 of #338: a key the model repeats comes split across stream events. Each {@code data:} line's JSON string
     * values are joined, in order, with the values at the same place in the other events (the JSON path, an object in a list
     * or the event itself taken by its {@code index} field when it has one: Anthropic's content blocks, OpenAI's choices and
     * tool calls); data lines that aren't JSON are joined with each other. A secret found in a joined text is cut out of every
     * piece it spans, {@code [redacted]} going where it starts; a joined text that ends in the first 4 or more characters of a
     * secret loses them too. Other lines stay byte for byte.
     */
    static String redactStream(String text, List<String> secrets) {
        List<String> forms = variants(secrets);
        if (forms.isEmpty() || !text.contains("data:")) {
            return text;
        }
        String[] lines = text.split("\n", -1);
        java.util.LinkedHashMap<String, List<Piece>> groups = new java.util.LinkedHashMap<>();
        for (int i = 0; i < lines.length; i++) {
            String l = lines[i];
            if (!l.startsWith("data:")) {
                continue;
            }
            String cr = l.endsWith("\r") ? "\r" : "";
            String payload = l.substring(5, l.length() - cr.length());
            if (payload.startsWith(" ")) {
                payload = payload.substring(1);
            }
            JsonNode n = null;
            if (payload.startsWith("{") || payload.startsWith("[")) {
                try {
                    n = Json.parse(payload);
                } catch (IllegalArgumentException e) {
                    n = null;
                }
            }
            if (n == null) {
                groups.computeIfAbsent("raw", k -> new ArrayList<>()).add(new Piece(i, null, null, null, -1, payload));
            } else {
                walk(i, n, n, place(n, ""), groups);
            }
        }
        boolean any = false;
        for (List<Piece> g : groups.values()) {
            any |= cutSecrets(g, forms);
        }
        if (!any) {
            return text;
        }
        java.util.Map<Integer, Piece> byLine = new java.util.TreeMap<>();
        for (List<Piece> g : groups.values()) {
            for (Piece p : g) {
                if (p.changed) {
                    if (p.root == null) {
                        byLine.put(p.line, p);
                    } else {
                        if (p.parent instanceof ObjectNode o) {
                            o.put(p.field, p.value);
                        } else if (p.parent instanceof com.fasterxml.jackson.databind.node.ArrayNode a) {
                            a.set(p.index, TextNode.valueOf(p.value));
                        }
                        byLine.putIfAbsent(p.line, p);
                    }
                }
            }
        }
        for (Piece p : byLine.values()) {
            String l = lines[p.line];
            String cr = l.endsWith("\r") ? "\r" : "";
            lines[p.line] = "data: " + (p.root == null ? p.value : Json.write(p.root)) + cr;
        }
        return String.join("\n", lines);
    }

    /** Where a node sits: its path, an object with a whole-number {@code index} taken by it. */
    private static String place(JsonNode n, String path) {
        JsonNode i = n.isObject() ? n.get("index") : null;
        return i != null && i.isIntegralNumber() ? path + "#" + i.asLong() : path;
    }

    private static void walk(
            int line, JsonNode root, JsonNode n, String path, java.util.Map<String, List<Piece>> groups) {
        if (n instanceof ObjectNode o) {
            for (var e : o.properties()) {
                JsonNode c = e.getValue();
                String p = path + "/" + e.getKey();
                if (c.isTextual()) {
                    groups.computeIfAbsent(p, k -> new ArrayList<>())
                            .add(new Piece(line, root, o, e.getKey(), -1, c.asText()));
                } else {
                    walk(line, root, c, place(c, p), groups);
                }
            }
        } else if (n instanceof com.fasterxml.jackson.databind.node.ArrayNode a) {
            for (int i = 0; i < a.size(); i++) {
                JsonNode c = a.get(i);
                String p = path + "/" + i;
                if (c.isTextual()) {
                    groups.computeIfAbsent(p, k -> new ArrayList<>())
                            .add(new Piece(line, root, a, null, i, c.asText()));
                } else {
                    walk(
                            line,
                            root,
                            c,
                            c.isObject()
                                            && c.get("index") != null
                                            && c.get("index").isIntegralNumber()
                                    ? path + "/#" + c.get("index").asLong()
                                    : p,
                            groups);
                }
            }
        }
    }

    /** Cuts each secret out of the pieces of one joined text; true if any piece changed. */
    private static boolean cutSecrets(List<Piece> pieces, List<String> forms) {
        StringBuilder b = new StringBuilder();
        for (Piece p : pieces) {
            b.append(p.value);
        }
        String joined = b.toString();
        List<long[]> spans = new ArrayList<>();
        for (String f : forms) {
            for (int at = joined.indexOf(f); at >= 0; at = joined.indexOf(f, at + 1)) {
                spans.add(new long[] {at, at + f.length()});
            }
            for (int k = Math.min(f.length() - 1, joined.length()); k >= MIN_SECRET; k--) {
                if (joined.endsWith(f.substring(0, k))) {
                    spans.add(new long[] {joined.length() - k, joined.length()});
                    break;
                }
            }
        }
        if (spans.isEmpty()) {
            return false;
        }
        spans.sort(Comparator.comparingLong(x -> x[0]));
        List<long[]> merged = new ArrayList<>();
        for (long[] sp : spans) {
            if (!merged.isEmpty() && sp[0] <= merged.getLast()[1]) {
                merged.getLast()[1] = Math.max(merged.getLast()[1], sp[1]);
            } else {
                merged.add(sp.clone());
            }
        }
        // Each piece's characters, kept or cut; [redacted] where a span starts. The spans are sorted and apart, and the
        // pieces come in order, so one cursor walks both (review R1 of #338: linear, not per character per span).
        int start = 0;
        int cursor = 0;
        for (Piece p : pieces) {
            int end = start + p.value.length();
            StringBuilder out = new StringBuilder(p.value.length());
            int i = start;
            while (i < end) {
                while (cursor < merged.size() && merged.get(cursor)[1] <= i) {
                    cursor++;
                }
                if (cursor == merged.size() || merged.get(cursor)[0] >= end) {
                    out.append(joined, i, end);
                    break;
                }
                long[] sp = merged.get(cursor);
                if (i < sp[0]) {
                    out.append(joined, i, (int) sp[0]);
                    i = (int) sp[0];
                }
                if (i == sp[0]) {
                    out.append(REDACTED);
                }
                i = (int) Math.min(sp[1], end);
            }
            String v = out.toString();
            if (!v.equals(p.value)) {
                p.value = v;
                p.changed = true;
            }
            start = end;
        }
        return pieces.stream().anyMatch(p -> p.changed);
    }

    /** {@code text} without a tail that is the start of a secret. */
    static String dropSecretPrefix(String text, List<String> secrets) {
        String out = text;
        for (String v : variants(secrets)) {
            for (int k = Math.min(v.length() - 1, out.length()); k > 0; k--) {
                if (out.endsWith(v.substring(0, k))) {
                    out = out.substring(0, out.length() - k);
                    break;
                }
            }
        }
        return out;
    }

    /** The first {@code max} bytes as text; a character cut in two is dropped. */
    static String cut(byte[] b, long max) {
        int n = (int) Math.min(b.length, max);
        while (n > 0 && n < b.length && (b[n] & 0xC0) == 0x80) {
            n--;
        }
        return new String(b, 0, n, StandardCharsets.UTF_8);
    }

    /** Hands the line to the log's thread and waits for it; false when it wasn't written. */
    private boolean write(ObjectNode line) {
        if (closed) {
            return false;
        }
        byte[] bytes = (Json.write(line) + "\n").getBytes(StandardCharsets.UTF_8);
        Future<Boolean> f;
        used.set(true);
        try {
            f = writer.submit(() -> writeNow(bytes));
        } catch (java.util.concurrent.RejectedExecutionException e) {
            return false;
        }
        boolean interrupted = false;
        try {
            while (true) {
                try {
                    return f.get();
                } catch (InterruptedException e) {
                    // The write goes on on the log's thread; the caller's interrupt is kept for it.
                    interrupted = true;
                } catch (ExecutionException e) {
                    return false;
                }
            }
        } finally {
            if (interrupted) {
                Thread.currentThread().interrupt();
            }
        }
    }

    private boolean writeNow(byte[] line) {
        if (stopped) {
            return false;
        }
        try {
            if (channel == null) {
                openChannel();
            }
            if (size + line.length > maxFile) {
                stopped = true;
                String n = "the model body log reached " + mib(maxFile) + "; later bodies aren't logged";
                byte[] note = (Json.write(Json.object()
                                        .put("kind", "notice")
                                        .put("time", Instant.now().toString())
                                        .put("notice", n))
                                + "\n")
                        .getBytes(StandardCharsets.UTF_8);
                writeFully(note);
                notices.accept(n);
                return false;
            }
            writeFully(line);
            if (failing) {
                failing = false;
            }
            return true;
        } catch (IOException | RuntimeException e) {
            if (channel == null) {
                // The file can't be made or is not one to write to: stop, said once.
                stopped = true;
                notices.accept("cannot write the model body log " + path + ": " + e.getMessage()
                        + "; bodies are not being logged");
                return false;
            }
            try {
                channel.truncate(size);
            } catch (IOException ignored) {
                // The reader skips a torn line.
            }
            if (!failing) {
                failing = true;
                notices.accept("cannot write the model body log " + path + ": " + e.getMessage()
                        + "; bodies are not being logged");
            }
            return false;
        }
    }

    private void writeFully(byte[] b) throws IOException {
        ByteBuffer buf = ByteBuffer.wrap(b);
        while (buf.hasRemaining()) {
            channel.write(buf);
        }
        size += b.length;
    }

    private static String mib(long bytes) {
        return bytes % (1024 * 1024) == 0 ? bytes / (1024 * 1024) + " MiB" : bytes + " bytes";
    }

    /**
     * Creates the file 0600 with {@code O_EXCL}, so it never exists at a wider mode and a planted link is refused; a file
     * already there (a resumed session) is opened without following a link and must be a regular file with no group or
     * other permissions.
     */
    private void openChannel() throws IOException {
        SessionLog.createPrivateDirs(sessionsBase(), folder);
        boolean posix = FileSystems.getDefault().supportedFileAttributeViews().contains("posix");
        FileAttribute<?>[] attrs =
                posix ? new FileAttribute<?>[] {PosixFilePermissions.asFileAttribute(FILE)} : new FileAttribute<?>[0];
        Set<OpenOption> create = Set.of(
                StandardOpenOption.CREATE_NEW,
                StandardOpenOption.WRITE,
                StandardOpenOption.APPEND,
                LinkOption.NOFOLLOW_LINKS);
        try {
            channel = FileChannel.open(path, create, attrs);
            size = 0;
            return;
        } catch (FileAlreadyExistsException e) {
            // A resumed session's log, or something planted: checked below.
        }
        FileChannel c = FileChannel.open(
                path, Set.of(StandardOpenOption.READ, StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS));
        try {
            if (posix) {
                PosixFileAttributes a =
                        Files.readAttributes(path, PosixFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
                if (!a.isRegularFile()) {
                    throw new IOException("it is not a regular file");
                }
                if (!FILE.containsAll(a.permissions())) {
                    throw new IOException("others may read it (mode " + PosixFilePermissions.toString(a.permissions())
                            + "); delete it");
                }
                if (!a.owner().equals(Files.getOwner(folder, LinkOption.NOFOLLOW_LINKS))) {
                    throw new IOException("another user owns it");
                }
            }
            long len = c.size();
            // Only this thread writes, so the position stays at the end (READ can't go with APPEND).
            c.position(len);
            if (len > 0) {
                ByteBuffer last = ByteBuffer.allocate(1);
                c.read(last, len - 1);
                if (last.get(0) != '\n') {
                    // A line torn by a crash: the next one starts on its own.
                    c.write(ByteBuffer.wrap(new byte[] {'\n'}));
                    len++;
                }
            }
            channel = c;
            size = len;
        } catch (IOException | RuntimeException e) {
            c.close();
            throw e;
        }
    }

    /** {@code <home>/.jharness}: the folders from it down are made 0700, as the session log's are. */
    private Path sessionsBase() {
        for (Path p = folder; p != null; p = p.getParent()) {
            Path name = p.getFileName();
            Path up = p.getParent();
            if (name != null && up != null && name.toString().equals(".jharness")) {
                return up;
            }
        }
        return folder;
    }

    /** Whether the log was written to (its file exists). */
    public boolean exists() {
        return Files.exists(path, LinkOption.NOFOLLOW_LINKS);
    }

    @Override
    public void close() {
        if (closed) {
            return;
        }
        closed = true;
        if (!used.get()) {
            writer.shutdown();
            return;
        }
        Future<?> f = writer.submit(() -> {
            stopped = true;
            if (channel != null) {
                try {
                    channel.close();
                } catch (IOException ignored) {
                    // Nothing more to write.
                }
            }
        });
        writer.shutdown();
        try {
            f.get();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (ExecutionException ignored) {
            // Closed as far as it could be.
        }
    }
}
