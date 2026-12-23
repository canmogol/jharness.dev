package dev.jharness.lsp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.LanguageServerSettings;
import dev.jharness.events.Json;
import dev.jharness.process.ProcessRunner;
import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.Function;

/**
 * One running language server for one root folder (spec 166, D-202): its process, its connection, the documents it has
 * open and the diagnostics it last published for each file. {@link LanguageServers} starts, watches and stops it.
 */
final class LspServer {

    /** Files larger than this aren't opened in the server. */
    static final long MAX_FILE = 4L << 20;

    static final Duration STOP_WAIT = Duration.ofMillis(500);

    enum State {
        STARTING,
        READY,
        STOPPED
    }

    /** What a wait for diagnostics found. */
    enum Waited {
        SETTLED,
        PARTIAL,
        STARTING,
        STOPPED
    }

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
    record Published(List<Diagnostic> diagnostics, long atNanos, Integer version, JsonNode raw) {}

    /** What the manager hears back. */
    interface Events {
        void ready(LspServer s, long durationMs);

        /**
         * The server ended without being asked to, or failed to start.
         *
         * @param reason {@code crashed}, {@code limit} (killed over a limit) or {@code start_failed}
         */
        void ended(LspServer s, String why, String reason);

        /** Spec 180: the server asked to apply an edit outside a command the host runs, and was told no. */
        default void applyEditRefused(LspServer s, String why) {}
    }

    private static final class Doc {
        int version;
        long syncedNanos;
        /** Spec 180: the text the server has, as the host last sent it. */
        String text;
        /** Open for as long as the server runs, because an agent changed the file or asked about it. */
        boolean kept;
    }

    /** Spec 180: a {@code workspace/applyEdit} the server sent while a command runs, waiting for its answer. */
    record EditRequest(LspConnection conn, JsonNode id, JsonNode params) {}

    /** The most {@code workspace/applyEdit} requests one command may send (D-229). */
    static final int MAX_APPLY_EDITS = 10;

    /** Spec 180: while not null, a command the host sent runs and its {@code applyEdit}s go here. */
    private java.util.concurrent.BlockingQueue<EditRequest> window;
    /** The server's {@code capabilities} from {@code initialize}. */
    private JsonNode capabilities = Json.object();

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
    /** Spec 225: when it started, by the clock file times use. */
    private final long launchedMillis = System.currentTimeMillis();
    /** Spec 225: files it doesn't have open that it was told changed on disk, and the change time it was told about. */
    private final Map<Path, java.nio.file.attribute.FileTime> toldChanged = new LinkedHashMap<>();
    /** Spec 225: whether a request has waited for its first diagnostics, which come once it has loaded the project. */
    private boolean waitedToLoad;
    /** Spec 225: whether it published anything yet. */
    private boolean publishedAny;
    /** Spec 225: whether it had published nothing when the longest wait for it ended: it may never publish. */
    private boolean silent;

    /** The text the host may give a server of a file, or null for none: {@link LanguageServers#textFor}. */
    private final Function<Path, String> reader;
    /**
     * Held from reading a file to sending its text, and while who uses it is decided: so the server never gets an older
     * text after a newer one, and a file is never closed as someone starts to use it. Never taken by the thread that reads
     * the server's output.
     */
    private final Object sending = new Object();
    /**
     * Spec 225: the renames that need a file open, each known by its own set of borrowed files. By path and not by
     * document, so a file closed and opened again meanwhile is still theirs. Guarded by {@link #sending}.
     */
    private final Map<Path, Set<Object>> borrowers = new java.util.HashMap<>();

    private LspConnection conn;
    private ProcessRunner.Live live;

    LspServer(LanguageServerSettings.Server config, Path root, Function<Path, String> reader, Events events) {
        this.reader = reader;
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

    /** The files it has open or waiting to open, for a restart; not those only a rename opened. */
    synchronized List<Path> files() {
        List<Path> out = new ArrayList<>();
        docs.forEach((f, d) -> {
            if (d.kept) {
                out.add(f);
            }
        });
        queued.stream().filter(p -> !docs.containsKey(p)).forEach(out::add);
        return out;
    }

    /** Takes the started process and runs the handshake on a thread of its own, so a slow server holds nothing up. */
    void attach(ProcessRunner.Live process) {
        ArrayNode folders = Json.array();
        Path base = root.getFileName();
        folders.addObject().put("uri", uri(root)).put("name", base == null ? "root" : base.toString());
        LspConnection c = new LspConnection(
                process.stdout(),
                process.stdin(),
                config.name(),
                new LspConnection.Listener() {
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

                    @Override
                    public void applyEdit(LspConnection conn, JsonNode id, JsonNode params) {
                        editRequested(conn, id, params);
                    }
                },
                folders);
        // Spec 202: stopped (the session closing, /lsp off) while its process was starting: nothing may outlive the
        // stop.
        boolean stopped;
        synchronized (this) {
            stopped = stopping;
            if (!stopped) {
                live = process;
                conn = c;
            }
        }
        if (stopped) {
            c.close();
            process.close();
            return;
        }
        Thread.ofPlatform().daemon().name("lsp-init-" + config.name()).start(() -> handshake(c, folders));
    }

    private void handshake(LspConnection c, ArrayNode folders) {
        ObjectNode p = Json.object();
        // No processId: inside the sandbox's process namespace this process's id names nothing, and servers that watch
        // it
        // would exit at once.
        p.putNull("processId");
        p.putObject("clientInfo").put("name", "jharness").put("version", "0.1");
        p.put("rootUri", uri(root)).put("rootPath", root.toString());
        p.set("workspaceFolders", folders);
        ObjectNode caps = p.putObject("capabilities");
        ObjectNode text = caps.putObject("textDocument");
        text.putObject("synchronization")
                .put("dynamicRegistration", false)
                .put("didSave", true)
                .put("willSave", false);
        text.putObject("publishDiagnostics").put("relatedInformation", false).put("versionSupport", true);
        ObjectNode ws = caps.putObject("workspace");
        ws.put("configuration", true).put("workspaceFolders", true);
        // Spec 180 (D-229): edits come back for the host to apply; only file creates and renames, and an edit fails
        // whole.
        ws.put("applyEdit", true);
        ObjectNode we = ws.putObject("workspaceEdit");
        we.put("documentChanges", true).put("failureHandling", "abort").put("normalizesLineEndings", false);
        we.putArray("resourceOperations").add("create").add("rename");
        ws.putObject("executeCommand").put("dynamicRegistration", false);
        text.putObject("rename").put("dynamicRegistration", false).put("prepareSupport", false);
        ObjectNode ca = text.putObject("codeAction");
        ca.put("dynamicRegistration", false).put("isPreferredSupport", true).put("dataSupport", true);
        ArrayNode kinds = ca.putObject("codeActionLiteralSupport")
                .putObject("codeActionKind")
                .putArray("valueSet");
        for (String k : List.of(
                "",
                "quickfix",
                "refactor",
                "refactor.extract",
                "refactor.inline",
                "refactor.rewrite",
                "source",
                "source.organizeImports",
                "source.fixAll")) {
            kinds.add(k);
        }
        ca.putObject("resolveSupport").putArray("properties").add("edit");
        text.putObject("documentSymbol")
                .put("dynamicRegistration", false)
                .put("hierarchicalDocumentSymbolSupport", true);
        caps.putObject("general").putArray("positionEncodings").add("utf-16");
        caps.putObject("window").put("workDoneProgress", false);
        if (config.initializationOptions() != null) {
            p.set("initializationOptions", config.initializationOptions().deepCopy());
        }
        try {
            JsonNode init = c.request("initialize", p, config.start());
            synchronized (this) {
                capabilities = init.path("capabilities").isObject() ? init.get("capabilities") : Json.object();
            }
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

    /** Gives the server the text of a file on disk, or closes it when there is none, and keeps it open for the agents. */
    private void syncOne(LspConnection c, Path f) throws LspConnection.LspException {
        synchronized (sending) {
            give(c, f, textFor(f));
            keep(f);
        }
    }

    private synchronized void keep(Path f) {
        Doc d = docs.get(f);
        if (d != null) {
            d.kept = true;
        }
    }

    /** Whether the sandbox this server runs in hides a file from it; false before it runs. */
    boolean hides(Path f) {
        ProcessRunner.Live l = live();
        return l != null && l.hides(f);
    }

    /**
     * A file's text for this server, null for none: every text it gets of a file is read here. Nothing its sandbox hides,
     * whichever way the file came up.
     */
    private String textFor(Path f) {
        return live() == null || hides(f) ? null : reader.apply(f);
    }

    /** Sends a file's text, null to close it. Call holding {@link #sending}. */
    private void give(LspConnection c, Path f, String text) throws LspConnection.LspException {
        ObjectNode id = Json.object().put("uri", uri(f));
        String method;
        ObjectNode params = Json.object();
        // The message is built under this lock and sent outside it: a server blocked writing to us must not hold up our
        // reader, which takes it too.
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
                d.text = text;
                docs.put(f, d);
                // A reopened file starts from version 1 again: what the server published before doesn't count.
                published.remove(f);
                method = "textDocument/didOpen";
                params.set(
                        "textDocument",
                        id.deepCopy()
                                .put("languageId", languageId(f))
                                .put("version", d.version)
                                .put("text", text));
            } else {
                d.version++;
                d.syncedNanos = System.nanoTime();
                d.text = text;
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

    // --- Spec 180: requests for api.code ---------------------------------------------------------

    /** The server's {@code capabilities} from {@code initialize}; empty before it is ready. */
    synchronized JsonNode capabilities() {
        return capabilities;
    }

    /** Waits until the server is ready, stops, or the deadline passes; returns its state then, read under the same lock. */
    synchronized State awaitReady(long deadlineNanos) {
        while (state == State.STARTING) {
            long ms = (deadlineNanos - System.nanoTime()) / 1_000_000;
            if (ms <= 0) {
                return state;
            }
            try {
                wait(Math.min(ms, 50));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return state;
            }
        }
        return state;
    }

    /** The version and text the server has of a file, or null when it doesn't have it open. */
    record Sent(int version, String text) {}

    synchronized Sent sent(Path f) {
        Doc d = docs.get(f);
        return d == null ? null : new Sent(d.version, d.text);
    }

    /**
     * Sends the file's text on disk if the server has another or none, so a request about it sees what the agent sees.
     * Returns what the server then has; null when the file can't be opened (too large, unreadable, gone).
     */
    Sent ensureSynced(Path f) throws LspConnection.LspException {
        lastUsedNanos = System.nanoTime();
        synchronized (sending) {
            Sent now = giveNewer(f);
            if (now != null) {
                keep(f);
            }
            return now;
        }
    }

    /** Sends the text on disk unless the server has it; what it then has, null for none. Call holding {@link #sending}. */
    private Sent giveNewer(Path f) throws LspConnection.LspException {
        LspConnection c;
        synchronized (this) {
            c = conn;
        }
        if (c == null) {
            throw new LspConnection.LspException("the server isn't running");
        }
        String text = textFor(f);
        if (text == null) {
            return null;
        }
        Sent has = sent(f);
        if (has == null || !text.equals(has.text())) {
            give(c, f, text);
        }
        return sent(f);
    }

    /**
     * Spec 225: gives the server a file's text for one request, unless it has it. Whether the server has it now; false when
     * the host may not read it. It stays open at least until {@link #giveBack} after the request.
     *
     * @param borrowed the request's own files, which this one is added to; the set itself stands for the request
     */
    boolean borrow(Path f, Set<Path> borrowed) throws LspConnection.LspException {
        synchronized (sending) {
            if (giveNewer(f) == null) {
                return false;
            }
            borrowed.add(f);
            borrowers
                    .computeIfAbsent(f, k -> Collections.newSetFromMap(new IdentityHashMap<>()))
                    .add(borrowed);
        }
        return true;
    }

    /**
     * Spec 225: closes the files a request borrowed, so the server reads them from disk again; not those another request
     * has borrowed too, or that an agent uses by now.
     */
    void giveBack(Set<Path> borrowed) {
        for (Path f : borrowed) {
            synchronized (sending) {
                Set<Object> by = borrowers.get(f);
                if (by == null || !by.remove(borrowed) || !by.isEmpty()) {
                    continue;
                }
                borrowers.remove(f);
                LspConnection c;
                synchronized (this) {
                    c = conn;
                    Doc d = docs.get(f);
                    if (d == null || d.kept) {
                        continue;
                    }
                }
                try {
                    give(c, f, null);
                } catch (LspConnection.LspException e) {
                    return; // It ended; so did its open files.
                }
            }
        }
    }

    /**
     * Spec 225: waits until these files have diagnostics for the text the server has and it was quiet for {@code settle}: a
     * server publishes them once it has loaded the project, and one asked earlier answers from the files it has seen. At
     * most {@code wait}; the first time at most {@code request}, since loading takes longer than checking a file. A server
     * that published nothing at all in that first wait may never do so: it isn't waited for until it does. Whether they
     * have them.
     */
    boolean awaitLoaded(Set<Path> files) {
        Duration most;
        boolean first;
        synchronized (this) {
            if (silent && !publishedAny) {
                return false;
            }
            first = !waitedToLoad;
            most = waitedToLoad ? config.maxWait() : config.edits().request();
            waitedToLoad = true;
        }
        long now = System.nanoTime();
        long usual = now + config.maxWait().toNanos();
        // A project file with an error may be why nothing comes: then it isn't worth the longer wait.
        BooleanSupplier stop = () -> System.nanoTime() >= usual && projectError() != null;
        Waited w = await(files, now + most.toNanos(), config.settle(), stop);
        synchronized (this) {
            // The whole wait went by, so it wasn't cut short by an interrupt.
            silent |= first && w == Waited.PARTIAL && System.nanoTime() - now >= most.toNanos();
        }
        return w == Waited.SETTLED;
    }

    /** File times are coarser than the clock and can lag behind it. */
    private static final long FILE_TIME_LAG_MS = 100;

    /**
     * Spec 225: whether a file the server doesn't have open changed on disk since the server started or was last told so
     * here, so that it may hold an older text. If so it is told now, and the next answer is for the new one.
     */
    boolean mayHoldOldText(Path f) {
        java.nio.file.attribute.FileTime changed;
        try {
            // The status change time: tools that restore a file's modification time can't set this one.
            changed = (java.nio.file.attribute.FileTime)
                    Files.getAttribute(f, "unix:ctime", java.nio.file.LinkOption.NOFOLLOW_LINKS);
        } catch (IOException | RuntimeException e) {
            return true;
        }
        LspConnection c;
        synchronized (this) {
            if (changed.toMillis() < launchedMillis - FILE_TIME_LAG_MS || changed.equals(toldChanged.get(f))) {
                return false;
            }
            c = conn;
            toldChanged.put(f, changed);
        }
        try {
            if (c != null) {
                ObjectNode p = Json.object();
                p.putArray("changes").addObject().put("uri", uri(f)).put("type", 2);
                c.notify("workspace/didChangeWatchedFiles", p);
            }
        } catch (LspConnection.LspException e) {
            // It ended; the next request starts it again.
        }
        return true;
    }

    /** Spec 225: a project file (one of the root markers) with an error, and the first one: the project didn't load. */
    synchronized Map.Entry<Path, Diagnostic> projectError() {
        for (var e : published.entrySet()) {
            Path name = e.getKey().getFileName();
            if (name != null && config.rootMarkers().contains(name.toString())) {
                for (Diagnostic d : e.getValue().diagnostics()) {
                    if (d.error()) {
                        return Map.entry(e.getKey(), d);
                    }
                }
            }
        }
        return null;
    }

    /** One request to the ready server. */
    JsonNode request(String method, JsonNode params, Duration timeout) throws LspConnection.LspException {
        lastUsedNanos = System.nanoTime();
        LspConnection c;
        synchronized (this) {
            c = state == State.READY ? conn : null;
        }
        if (c == null) {
            throw new LspConnection.LspException("the server isn't running");
        }
        return c.request(method, params, timeout);
    }

    /** What a command's run gave. */
    record CommandRun(JsonNode result, int applyEdits) {}

    /**
     * Runs {@code workspace/executeCommand} and, while it runs, hands each {@code workspace/applyEdit} the server sends to
     * {@code onEdit} on this thread, answering the server with what it returns; at most {@link #MAX_APPLY_EDITS}, later
     * ones refused. Edits after the command answered are refused as outside a command.
     */
    CommandRun runCommand(JsonNode command, Duration timeout, java.util.function.Function<JsonNode, JsonNode> onEdit)
            throws LspConnection.LspException {
        lastUsedNanos = System.nanoTime();
        LspConnection c;
        java.util.concurrent.BlockingQueue<EditRequest> q = new java.util.concurrent.LinkedBlockingQueue<>();
        synchronized (this) {
            c = state == State.READY ? conn : null;
            if (c == null) {
                throw new LspConnection.LspException("the server isn't running");
            }
            if (window != null) {
                throw new LspConnection.LspException("another command of this server is running");
            }
            window = q;
        }
        int edits = 0;
        try {
            ObjectNode params =
                    Json.object().put("command", command.path("command").asText());
            if (command.has("arguments")) {
                params.set("arguments", command.get("arguments"));
            }
            LspConnection.Pending p = c.requestAsync("workspace/executeCommand", params);
            long deadline = System.nanoTime() + timeout.toNanos();
            while (true) {
                // Read before polling: an edit the server sent before its answer is already queued when the answer is
                // done.
                boolean answered = p.answer().isDone();
                EditRequest r;
                try {
                    r = answered ? q.poll() : q.poll(20, java.util.concurrent.TimeUnit.MILLISECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new LspConnection.LspException("interrupted");
                }
                if (r != null) {
                    edits++;
                    JsonNode answer;
                    if (edits > MAX_APPLY_EDITS) {
                        answer = LspConnection.refusedEdit("a command may send at most " + MAX_APPLY_EDITS + " edits");
                    } else {
                        long asked = System.nanoTime();
                        try {
                            answer = onEdit.apply(r.params());
                        } catch (RuntimeException e) {
                            answer = LspConnection.refusedEdit(String.valueOf(e.getMessage()));
                        } finally {
                            // Review F5: the user's time on the edit's question isn't the server's.
                            deadline += System.nanoTime() - asked;
                        }
                    }
                    r.conn().reply(r.id(), answer);
                    continue;
                }
                if (answered) {
                    return new CommandRun(c.await(p, Duration.ofMillis(1)), Math.min(edits, MAX_APPLY_EDITS));
                }
                if (System.nanoTime() >= deadline) {
                    throw new LspConnection.LspException(
                            "workspace/executeCommand took longer than " + Math.max(1, timeout.toSeconds()) + " s");
                }
            }
        } finally {
            List<EditRequest> late = new ArrayList<>();
            synchronized (this) {
                window = null;
            }
            q.drainTo(late);
            for (EditRequest r : late) {
                r.conn().reply(r.id(), LspConnection.refusedEdit("the command it came with had ended"));
            }
        }
    }

    /** The reader thread got a {@code workspace/applyEdit}: queued for the running command, else refused at once. */
    private void editRequested(LspConnection c, JsonNode id, JsonNode params) {
        java.util.concurrent.BlockingQueue<EditRequest> q;
        synchronized (this) {
            q = window;
        }
        if (q != null) {
            q.add(new EditRequest(c, id, params));
            return;
        }
        String why =
                "JHarness applies a language server's edits only for api.code, and only while a command it ran is running";
        c.reply(id, LspConnection.refusedEdit(why));
        events.applyEditRefused(this, why);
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
            return u.getScheme() != null && u.getScheme().equals("file")
                    ? Path.of(u).normalize()
                    : null;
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
            String code = d.path("code").isMissingNode() || d.path("code").isNull()
                    ? ""
                    : d.path("code").asText();
            list.add(new Diagnostic(
                    start.path("line").asInt(0) + 1,
                    start.path("character").asInt(0) + 1,
                    d.path("severity").asInt(1),
                    d.path("message").asText(""),
                    d.path("source").asText(""),
                    code));
        }
        Integer version = params.path("version").isInt() ? params.get("version").asInt() : null;
        synchronized (this) {
            Published kept = published.get(f);
            if (version != null && !docs.containsKey(f)) {
                // Review F6: a version names an open document's text; one for a file closed since is late, and kept it
                // would make the guard below drop every publication of the reopened file until its version caught up.
                return;
            }
            if (version != null && kept != null && kept.version() != null && version < kept.version()) {
                // Spec 180: a publication for an older version that arrives late (a server's threads can reorder them)
                // never replaces a newer one, or the file would wait for fresh diagnostics until the deadline.
                return;
            }
            long now = System.nanoTime();
            published.put(
                    f,
                    new Published(
                            List.copyOf(list),
                            now,
                            version,
                            params.path("diagnostics").isArray()
                                    ? params.get("diagnostics").deepCopy()
                                    : Json.array()));
            lastPublishNanos = now;
            publishedAny = true;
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
            // A file its sandbox hides was never opened: there is nothing to wait for.
            boolean all = state == State.READY && files.stream().allMatch(f -> fresh(f) || hides(f));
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

    /** Spec 180: the file's last published diagnostics as the server sent them, if they are fresh; empty otherwise. */
    synchronized JsonNode rawFor(Path f) {
        return fresh(f) ? published.get(f).raw() : Json.array();
    }

    /** Other files' diagnostics published since {@code sinceNanos}, with an error or a warning. */
    synchronized Map<Path, List<Diagnostic>> othersSince(long sinceNanos, Set<Path> except) {
        Map<Path, List<Diagnostic>> out = new LinkedHashMap<>();
        for (var e : published.entrySet()) {
            if (!except.contains(e.getKey())
                    && e.getValue().atNanos() >= sinceNanos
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

    static final int STDERR_CHARS = 300;
    /** A line that names an error, as Java, Python and Node write it. */
    private static final java.util.regex.Pattern ERROR_LINE =
            java.util.regex.Pattern.compile("(?:Caused by: )?[\\w.$]*(?:Exception|Error)\\b.*");

    /**
     * Spec 225: what a server's stderr says went wrong, at most {@link #STDERR_CHARS}: all of it when it is short, else
     * the last line naming an error (a trace's last {@code Caused by} is its root), else its end. A long stack trace's end
     * alone says nothing.
     */
    static String cause(String err) {
        if (err.length() <= STDERR_CHARS) {
            return err;
        }
        String found = null;
        for (String line : err.split("\n")) {
            String l = line.strip();
            if (ERROR_LINE.matcher(l).matches()) {
                found = l;
            }
        }
        if (found == null) {
            return "…" + err.substring(err.length() - STDERR_CHARS);
        }
        return found.length() > STDERR_CHARS ? found.substring(0, STDERR_CHARS) + "…" : found;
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
                why += " (stderr: " + cause(err) + ")";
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
}
