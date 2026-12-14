package dev.jharness.lsp;

import java.io.IOException;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import dev.jharness.config.LanguageServerSettings;
import dev.jharness.events.Json;
import dev.jharness.process.ProcessRunner;

/**
 * One running language server for one root folder (spec 166, D-202): its process, its connection, the documents it has
 * open and the diagnostics it last published for each file. {@link LanguageServers} starts, watches and stops it.
 */
final class LspServer {

    /** Files larger than this aren't opened in the server. */
    static final long MAX_FILE = 4L << 20;
    static final Duration STOP_WAIT = Duration.ofMillis(500);

    enum State { STARTING, READY, STOPPED }

    /** What a wait for diagnostics found. */
    enum Waited { SETTLED, PARTIAL, STARTING, STOPPED }

    /** One diagnostic, with its line and column counted from 1. */
    record Diagnostic(int line, int column, int severity, String message, String source, String code) {
        boolean error() {
            return severity == 1;
        }

        boolean warning() {
            return severity == 2;
        }
    }

    /** What the server last published for a file. */
    record Published(List<Diagnostic> diagnostics, long atNanos, Integer version) {}

    /** What the manager hears back. */
    interface Events {
        void ready(LspServer s, long durationMs);

        /**
         * The server ended without being asked to, or failed to start.
         *
         * @param reason {@code crashed}, {@code limit} (killed over a limit) or {@code start_failed}
         */
        void ended(LspServer s, String why, String reason);
    }

    private static final class Doc {
        int version;
        long syncedNanos;
    }

    /** Why it was killed on purpose (a limit), for the message its end gives. */
    private volatile String killedFor;

    final LanguageServerSettings.Server config;
    /** The root's real path. */
    final Path root;
    private final Events events;
    private final Map<Path, Doc> docs = new LinkedHashMap<>();
    private final Map<Path, Published> published = new LinkedHashMap<>();
    /** Files to sync once the server is ready. */
    private final Set<Path> queued = new LinkedHashSet<>();
    private State state = State.STARTING;
    private volatile boolean stopping;
    private long lastPublishNanos;
    private volatile long lastUsedNanos = System.nanoTime();
    final long launchedNanos = System.nanoTime();
    private LspConnection conn;
    private ProcessRunner.Live live;

    LspServer(LanguageServerSettings.Server config, Path root, Events events) {
        this.config = config;
        this.root = root;
        this.events = events;
    }

    String name() {
        return config.name();
    }

    synchronized State state() {
        return state;
    }

    long lastUsedNanos() {
        return lastUsedNanos;
    }

    synchronized ProcessRunner.Live live() {
        return live;
    }

    synchronized int openFiles() {
        return docs.size();
    }

    /** The files it has open or waiting to open, for a restart. */
    synchronized List<Path> files() {
        List<Path> out = new ArrayList<>(docs.keySet());
        queued.stream().filter(p -> !docs.containsKey(p)).forEach(out::add);
        return out;
    }

    /** Takes the started process and runs the handshake on a thread of its own, so a slow server holds nothing up. */
    void attach(ProcessRunner.Live process) {
        ArrayNode folders = Json.array();
        Path base = root.getFileName();
        folders.addObject().put("uri", uri(root)).put("name", base == null ? "root" : base.toString());
        LspConnection c = new LspConnection(process.stdout(), process.stdin(), config.name(), new LspConnection.Listener() {
            @Override
            public void notification(String method, JsonNode params) {
                if (method.equals("textDocument/publishDiagnostics")) {
                    publish(params);
                }
            }

            @Override
            public void closed(String why) {
                ended(why);
            }
        }, folders);
        synchronized (this) {
            live = process;
            conn = c;
        }
        Thread.ofPlatform().daemon().name("lsp-init-" + config.name()).start(() -> handshake(c, folders));
    }

    private void handshake(LspConnection c, ArrayNode folders) {
        ObjectNode p = Json.object();
        // No processId: inside the sandbox's process namespace this process's id names nothing, and servers that watch it
        // would exit at once.
        p.putNull("processId");
        p.putObject("clientInfo").put("name", "jharness").put("version", "0.1");
        p.put("rootUri", uri(root)).put("rootPath", root.toString());
        p.set("workspaceFolders", folders);
        ObjectNode caps = p.putObject("capabilities");
        ObjectNode text = caps.putObject("textDocument");
        text.putObject("synchronization").put("dynamicRegistration", false).put("didSave", true).put("willSave", false);
        text.putObject("publishDiagnostics").put("relatedInformation", false).put("versionSupport", true);
        ObjectNode ws = caps.putObject("workspace");
        ws.put("configuration", true).put("workspaceFolders", true);
        caps.putObject("window").put("workDoneProgress", false);
        if (config.initializationOptions() != null) {
            p.set("initializationOptions", config.initializationOptions().deepCopy());
        }
        try {
            c.request("initialize", p, config.start());
            c.notify("initialized", Json.object());
        } catch (LspConnection.LspException e) {
            if (!stopping) {
                ended("it didn't start: " + e.getMessage());
            }
            return;
        }
        List<Path> flush;
        synchronized (this) {
            if (state != State.STARTING) {
                return;
            }
            state = State.READY;
            flush = new ArrayList<>(queued);
            queued.clear();
            notifyAll();
        }
        events.ready(this, (System.nanoTime() - launchedNanos) / 1_000_000);
        send(flush);
    }

    /** Opens, changes and saves these files in the server; queued until it is ready. */
    void sync(List<Path> files) {
        lastUsedNanos = System.nanoTime();
        synchronized (this) {
            if (state == State.STARTING) {
                queued.addAll(files);
                return;
            }
            if (state == State.STOPPED) {
                return;
            }
        }
        send(files);
    }

    private void send(List<Path> files) {
        LspConnection c;
        synchronized (this) {
            c = conn;
        }
        if (c == null) {
            return;
        }
        for (Path f : files) {
            try {
                syncOne(c, f);
            } catch (LspConnection.LspException e) {
                return;
            }
        }
    }

    private void syncOne(LspConnection c, Path f) throws LspConnection.LspException {
        String text = Files.isRegularFile(f) ? read(f) : null;
        ObjectNode id = Json.object().put("uri", uri(f));
        String method;
        ObjectNode params = Json.object();
        // The message is built under the lock and sent outside it: a server blocked writing to us must not hold up our reader.
        synchronized (this) {
            Doc d = docs.get(f);
            if (text == null) {
                if (d == null) {
                    return;
                }
                docs.remove(f);
                published.remove(f);
                method = "textDocument/didClose";
                params.set("textDocument", id);
            } else if (d == null) {
                d = new Doc();
                d.version = 1;
                d.syncedNanos = System.nanoTime();
                docs.put(f, d);
                method = "textDocument/didOpen";
                params.set("textDocument", id.deepCopy().put("languageId", languageId(f)).put("version", d.version).put("text", text));
            } else {
                d.version++;
                d.syncedNanos = System.nanoTime();
                method = "textDocument/didChange";
                params.set("textDocument", id.deepCopy().put("version", d.version));
                params.putArray("contentChanges").addObject().put("text", text);
            }
        }
        c.notify(method, params);
        if (text != null) {
            c.notify("textDocument/didSave", Json.object().set("textDocument", id));
        }
    }

    /** The file's text: UTF-8, or Latin-1 when it isn't; null when it is too large or unreadable. */
    static String read(Path f) {
        try {
            if (Files.size(f) > MAX_FILE) {
                return null;
            }
            byte[] b = Files.readAllBytes(f);
            try {
                return StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(b)).toString();
            } catch (CharacterCodingException e) {
                return new String(b, StandardCharsets.ISO_8859_1);
            }
        } catch (IOException e) {
            return null;
        }
    }

    String languageId(Path f) {
        if (config.languageId() != null) {
            return config.languageId();
        }
        Path name = f.getFileName();
        return name == null ? config.name() : languageIdFor(name.toString(), config.name());
    }

    static String languageIdFor(String file, String fallback) {
        String n = file.toLowerCase(Locale.ROOT);
        int dot = n.lastIndexOf('.');
        String ext = dot < 0 ? "" : n.substring(dot + 1);
        return switch (ext) {
            case "java" -> "java";
            case "ts", "mts", "cts" -> "typescript";
            case "tsx" -> "typescriptreact";
            case "js", "mjs", "cjs" -> "javascript";
            case "jsx" -> "javascriptreact";
            case "py", "pyi" -> "python";
            case "go" -> "go";
            case "rs" -> "rust";
            case "kt", "kts" -> "kotlin";
            case "c", "h" -> "c";
            case "cc", "cpp", "cxx", "hpp", "hh" -> "cpp";
            case "rb" -> "ruby";
            default -> fallback;
        };
    }

    static String uri(Path p) {
        return p.toUri().toString();
    }

    /** The path a server's file URI names, or null. */
    static Path path(String uri) {
        try {
            URI u = URI.create(uri);
            return u.getScheme() != null && u.getScheme().equals("file") ? Path.of(u).normalize() : null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    private void publish(JsonNode params) {
        Path f = path(params.path("uri").asText(""));
        if (f == null) {
            return;
        }
        List<Diagnostic> list = new ArrayList<>();
        for (JsonNode d : params.path("diagnostics")) {
            JsonNode start = d.path("range").path("start");
            String code = d.path("code").isMissingNode() || d.path("code").isNull() ? "" : d.path("code").asText();
            list.add(new Diagnostic(start.path("line").asInt(0) + 1, start.path("character").asInt(0) + 1, d.path("severity").asInt(1),
                    d.path("message").asText(""), d.path("source").asText(""), code));
        }
        Integer version = params.path("version").isInt() ? params.get("version").asInt() : null;
        synchronized (this) {
            long now = System.nanoTime();
            published.put(f, new Published(List.copyOf(list), now, version));
            lastPublishNanos = now;
            notifyAll();
        }
    }

    /** Whether the file's last publication came after its last sync and isn't for an older version. */
    private boolean fresh(Path f) {
        Published p = published.get(f);
        Doc d = docs.get(f);
        if (p == null) {
            return false;
        }
        if (d == null) {
            return true;
        }
        return p.atNanos() >= d.syncedNanos && (p.version() == null || p.version() >= d.version);
    }

    /**
     * Waits until every file has fresh diagnostics and the server has published nothing for {@code settle}, until the
     * deadline, until it stops, or until {@code stop} says so.
     */
    synchronized Waited await(Set<Path> files, long deadlineNanos, Duration settle, BooleanSupplier stop) {
        while (true) {
            long now = System.nanoTime();
            if (state == State.STOPPED) {
                return Waited.STOPPED;
            }
            boolean all = state == State.READY && files.stream().allMatch(this::fresh);
            if (all && now - lastPublishNanos >= settle.toNanos()) {
                return Waited.SETTLED;
            }
            if (now >= deadlineNanos || stop.getAsBoolean()) {
                return state == State.STARTING ? Waited.STARTING : Waited.PARTIAL;
            }
            long ms = Math.max(1, Math.min(50, (deadlineNanos - now) / 1_000_000));
            try {
                wait(ms);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return state == State.STARTING ? Waited.STARTING : Waited.PARTIAL;
            }
        }
    }

    /** The files' latest diagnostics that came after their last sync. */
    synchronized Map<Path, List<Diagnostic>> freshFor(Set<Path> files) {
        Map<Path, List<Diagnostic>> out = new LinkedHashMap<>();
        for (Path f : files) {
            if (fresh(f)) {
                out.put(f, published.get(f).diagnostics());
            }
        }
        return out;
    }

    /** Other files' diagnostics published since {@code sinceNanos}, with an error or a warning. */
    synchronized Map<Path, List<Diagnostic>> othersSince(long sinceNanos, Set<Path> except) {
        Map<Path, List<Diagnostic>> out = new LinkedHashMap<>();
        for (var e : published.entrySet()) {
            if (!except.contains(e.getKey()) && e.getValue().atNanos() >= sinceNanos
                    && e.getValue().diagnostics().stream().anyMatch(d -> d.error() || d.warning())) {
                out.put(e.getKey(), e.getValue().diagnostics());
            }
        }
        return out;
    }

    /** Why it ended by itself, once it has; null before or when stopped on purpose. */
    private volatile String endedFor;

    String endedFor() {
        return endedFor;
    }

    private void ended(String reported) {
        String why = reported;
        if (!stopping) {
            if (killedFor != null) {
                why = killedFor;
            }
            ProcessRunner.Live l = live();
            if (l != null) {
                l.awaitExit(java.time.Duration.ofMillis(500));
            }
            String err = l == null ? "" : l.stderr().strip();
            if (!err.isEmpty()) {
                why += " (stderr: " + (err.length() > 300 ? "…" + err.substring(err.length() - 300) : err) + ")";
            }
            endedFor = why;
        }
        synchronized (this) {
            if (state == State.STOPPED) {
                return;
            }
            state = State.STOPPED;
            notifyAll();
        }
        if (!stopping) {
            String reason = killedFor != null ? "limit" : "crashed";
            kill();
            events.ended(this, why, reason);
        }
    }

    /** The start failed before a process ran. */
    void failed(String why) {
        endedFor = why;
        synchronized (this) {
            state = State.STOPPED;
            notifyAll();
        }
        events.ended(this, why, "start_failed");
    }

    /** Ends it at once for {@code why}, such as a limit it went over; its end is reported with that reason. */
    void kill(String why) {
        killedFor = why;
        kill();
    }

    /** Ends it at once, with no goodbye: for a crash or a limit. */
    void kill() {
        ProcessRunner.Live l;
        LspConnection c;
        synchronized (this) {
            l = live;
            c = conn;
        }
        if (c != null) {
            c.close();
        }
        if (l != null) {
            l.close();
        }
    }

    /** Stops it on purpose: {@code shutdown} and {@code exit} if it is up, then the process tree goes. */
    void stop() {
        stopping = true;
        LspConnection c;
        boolean ready;
        synchronized (this) {
            c = conn;
            ready = state == State.READY;
            state = State.STOPPED;
            notifyAll();
        }
        if (c != null && ready) {
            try {
                c.request("shutdown", null, STOP_WAIT);
                c.notify("exit", null);
            } catch (LspConnection.LspException e) {
                // It goes anyway.
            }
        }
        kill();
    }

    boolean stopping() {
        return stopping;
    }
}
