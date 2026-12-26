package dev.jharness.sandbox;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventException;
import dev.jharness.events.Json;
import dev.jharness.net.http.HttpException;
import dev.jharness.net.http.HttpOperations;
import dev.jharness.process.GitOperations;
import dev.jharness.process.OperationException;
import dev.jharness.process.ProcessResult;
import dev.jharness.process.Search;
import dev.jharness.security.Decision;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Operation;
import dev.jharness.security.Workspace;
import java.io.IOException;
import java.nio.channels.SeekableByteChannel;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;
import org.graalvm.polyglot.HostAccess;

/**
 * The host side of {@code api} (constitution Articles II and VI). Every method takes and returns
 * strings and never throws: it returns {@code {"value":"…"}} or {@code {"error":"…"}}, and the JS
 * shim in {@link AgentIsolate} turns errors into JS {@code Error}s. Each call resolves its paths,
 * passes the permission gate, runs, and emits {@code permission.decided} and {@code api.call}.
 */
public final class HostApi {

    static final long MAX_READ_BYTES = 1L << 20;
    static final long MAX_WRITE_BYTES = 10L << 20;

    private final ApiServices s;
    private final RunClock clock;
    /**
     * Spec 165: the workspace folders the call being made works in, set while its paths are resolved and put on its
     * {@code api.call} as {@code folders}; cleared by {@link #call} and {@link #reject}. One run is on one thread.
     */
    private final java.util.Set<String> touching = new java.util.LinkedHashSet<>();

    HostApi(ApiServices services, RunClock clock) {
        this.s = services;
        this.clock = clock;
    }

    private interface Body {
        String run() throws Exception;
    }

    /** Asks the gate (not counted toward the wall clock), runs the body, emits events, wraps the result. */
    private String call(String api, Operation.Kind kind, String summary, ObjectNode detail, Body body) {
        return call(api, kind, summary, detail, Json.object(), body);
    }

    /** @param more what the body adds to the call's {@code api.call} event, however it ends */
    private String call(
            String api, Operation.Kind kind, String summary, ObjectNode detail, ObjectNode more, Body body) {
        List<String> folders = List.copyOf(touching);
        touching.clear();
        Hooks hooks = s.hooks();
        String agent = s.origin().get().agent();
        if (hooks != null) {
            // Pre-tool hooks (spec 034) run in their own isolates, outside this run's clock, before the gate.
            String blocked;
            clock.pause();
            try {
                blocked = hooks.preTool(agent, api, kind.wire(), summary, detail);
            } finally {
                clock.resume();
            }
            if (blocked != null) {
                s.bus()
                        .publish(
                                s.origin().get(),
                                "api.call",
                                Json.object()
                                        .put("api", api)
                                        .put("status", "blocked")
                                        .put("summary", summary)
                                        .put("error", blocked));
                post(hooks, agent, api, kind, summary, "blocked", null, blocked);
                return error("blocked by hook " + blocked);
            }
        }
        Decision d;
        clock.pause();
        try {
            d = s.gate().decide(new Operation(api, kind, summary, detail));
        } finally {
            clock.resume();
        }
        var decided = Json.object()
                .put("api", api)
                .put("kind", kind.wire())
                .put("allowed", d.allowed())
                .put("reason", d.reason())
                .put("summary", summary);
        if (d.by() != null) {
            // Spec 120: who answered the question.
            decided.put("by", d.by());
        }
        s.bus().publish(s.origin().get(), "permission.decided", decided);
        if (!d.allowed()) {
            s.bus()
                    .publish(
                            s.origin().get(),
                            "api.call",
                            Json.object()
                                    .put("api", api)
                                    .put("status", "denied")
                                    .put("summary", summary));
            post(hooks, agent, api, kind, summary, "denied", null, d.reason());
            return error("permission denied: " + d.reason());
        }
        try {
            String v = asCaller(body);
            var ok = Json.object().put("api", api).put("status", "ok").put("summary", summary);
            ok.setAll(more);
            putFolders(ok, folders);
            s.bus().publish(s.origin().get(), "api.call", ok);
            post(hooks, agent, api, kind, summary, "ok", v, null);
            return Json.write(Json.object().put("value", v));
        } catch (Exception e) {
            String msg = message(e);
            var failed = Json.object()
                    .put("api", api)
                    .put("status", "error")
                    .put("summary", summary)
                    .put("error", msg);
            failed.setAll(more);
            putFolders(failed, folders);
            s.bus().publish(s.origin().get(), "api.call", failed);
            post(hooks, agent, api, kind, summary, "error", null, msg);
            return error(msg);
        }
    }

    private void post(
            Hooks hooks,
            String agent,
            String api,
            Operation.Kind kind,
            String summary,
            String status,
            String result,
            String err) {
        if (hooks == null) {
            return;
        }
        clock.pause();
        try {
            hooks.postTool(agent, api, kind.wire(), summary, status, result, err);
        } finally {
            clock.resume();
        }
    }

    /**
     * The refusals the caller's gate makes without a question (a narrowed agent's or a plugin's
     * tools, plan mode for a plugin), checked before a method does any work ahead of the gate, such as loading submitted code
     * to check it. Null when the method may go on; else the error to return, published as a denial.
     */
    private String precheck(String api) {
        Decision d = s.gate().precheck(new Operation(api, Operation.Kind.CONFIG, api, Json.object()));
        if (d == null || d.allowed()) {
            return null;
        }
        s.bus()
                .publish(
                        s.origin().get(),
                        "permission.decided",
                        Json.object()
                                .put("api", api)
                                .put("kind", Operation.Kind.CONFIG.wire())
                                .put("allowed", false)
                                .put("reason", d.reason())
                                .put("summary", api));
        s.bus()
                .publish(
                        s.origin().get(),
                        "api.call",
                        Json.object().put("api", api).put("status", "denied").put("summary", api));
        return error("permission denied: " + d.reason());
    }

    /**
     * Runs an allowed call's body as this caller, so what it starts carries the caller: the
     * egress proxy's questions for its HTTP requests and its processes' connections name it and go where its other
     * questions go (a plugin's are held and take yes or no).
     */
    private String asCaller(Body body) throws Exception {
        String agent = s.origin().get().agent();
        if (agent.equals(dev.jharness.security.Caller.current())) {
            return body.run();
        }
        Exception[] failed = new Exception[1];
        String v = dev.jharness.security.Caller.as(agent, () -> {
            try {
                return body.run();
            } catch (Exception e) {
                failed[0] = e;
                return null;
            }
        });
        if (failed[0] != null) {
            throw failed[0];
        }
        return v;
    }

    /** For failures before the gate (bad arguments, paths outside the workspace). */
    private String reject(String api, Exception e) {
        touching.clear();
        String msg = message(e);
        s.bus()
                .publish(
                        s.origin().get(),
                        "api.call",
                        Json.object()
                                .put("api", api)
                                .put("status", "error")
                                .put("summary", api)
                                .put("error", msg));
        return error(msg);
    }

    /**
     * Spec 165: marks the folder a call works in: a file's parent, or the folder itself. Only workspace subfolders, as real
     * paths; never a mount or the root.
     */
    private void touch(FilePolicy.Target t, boolean folder) {
        if (t == null || t.mounted()) {
            return;
        }
        touchFolder(folder ? t.relative() : parentOf(t.relative()));
    }

    private void touchFolder(String rel) {
        if (rel != null && !rel.isEmpty() && !rel.equals(".") && !rel.startsWith("..") && !rel.startsWith("/")) {
            touching.add(rel);
        }
    }

    private static String parentOf(String rel) {
        int i = rel == null ? -1 : rel.lastIndexOf('/');
        return i <= 0 ? null : rel.substring(0, i);
    }

    /** Spec 165: the marked folders on the call's event. */
    private void putFolders(ObjectNode event, List<String> folders) {
        if (!folders.isEmpty()) {
            var a = event.putArray("folders");
            folders.forEach(a::add);
        }
    }

    /** What the agent reads of a failure; an I/O error has its file's whole path, which is left out for a hidden one. */
    private String message(Exception e) {
        String m = plainMessage(e);
        for (Throwable t = e; m != null && t != null; t = t.getCause()) {
            if (t instanceof java.nio.file.FileSystemException f) {
                for (String path : new String[] {f.getFile(), f.getOtherFile()}) {
                    if (hiddenPath(path)) {
                        m = m.replace(path, "a file hidden from the agent");
                    }
                }
            }
        }
        return m;
    }

    private static String plainMessage(Exception e) {
        if (e instanceof Workspace.PathException
                || e instanceof OperationException
                || e instanceof EventException
                || e instanceof IllegalArgumentException
                || e instanceof HttpException
                || e instanceof dev.jharness.mcp.McpClient.McpException
                || e instanceof dev.jharness.lsp.CodeEdits.Failed
                || e instanceof dev.jharness.lsp.WorkspaceEdits.Refused) {
            return e.getMessage();
        }
        if (e instanceof java.nio.file.NoSuchFileException n) {
            return "no such file: " + n.getFile();
        }
        return e.getClass().getSimpleName() + ": " + e.getMessage();
    }

    private boolean hiddenPath(String path) {
        if (path == null || path.isEmpty()) {
            return false;
        }
        try {
            return s.files().hidden(s.workspace().root().resolve(path));
        } catch (RuntimeException e) {
            return true;
        }
    }

    private static String error(String msg) {
        return Json.write(Json.object().put("error", msg));
    }

    private static ObjectNode args(String json) {
        if (json == null || json.isBlank() || json.equals("undefined") || json.equals("null")) {
            return Json.object();
        }
        return Json.parseObject(json);
    }

    private static String optText(ObjectNode a, String f) {
        JsonNode n = a.get(f);
        if (n == null || n.isNull()) {
            return null;
        }
        if (!n.isTextual()) {
            throw new IllegalArgumentException("\"" + f + "\" must be a string");
        }
        return n.asText();
    }

    private int turn() {
        return s.origin().get().turn();
    }

    /** The file's current text for a diff, or null if it is missing, too large or not UTF-8. */
    private String currentText(Path p) {
        try {
            if (!Files.isRegularFile(p)) {
                return null;
            }
            byte[] b = workspaceBytes(p, MAX_READ_BYTES);
            return b == null
                    ? null
                    : StandardCharsets.UTF_8
                            .newDecoder()
                            .onMalformedInput(CodingErrorAction.REPORT)
                            .decode(java.nio.ByteBuffer.wrap(b))
                            .toString();
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    /**
     * The file a checked path names, opened through the folders from its root (the
     * workspace or its mount) without following a link, so a folder swapped since the check for a link to the JHarness
     * folder or out of the workspace is refused, never read through.
     */
    private SeekableByteChannel open(Path p, boolean mounted, String rel) throws IOException {
        Path root = s.workspace().root();
        if (mounted) {
            root = s.files().mounts().stream()
                    .filter(p::startsWith)
                    .max(java.util.Comparator.comparingInt(Path::getNameCount))
                    .orElseThrow(() -> new IllegalArgumentException(rel + " is in no mount now"));
        }
        try {
            return PlainFiles.openForReading(root, p);
        } catch (PlainFiles.NotPlain e) {
            throw new IllegalArgumentException(
                    rel + " changed after it was checked (" + e.getMessage() + "); nothing was read");
        }
    }

    /** A workspace file's bytes, read as {@link #open} does; null when it is larger than {@code max}. */
    private byte[] workspaceBytes(Path p, long max) throws IOException {
        try (SeekableByteChannel ch = open(p, false, s.workspace().relative(p))) {
            long size = ch.size();
            return size > max ? null : Reads.all(ch, size);
        }
    }

    /** Saves a checkpoint, writes, records the result and emits {@code file.changed} (D-044). */
    private void change(Path p, String rel, String diff, byte[] bytes) throws IOException {
        change(p, rel, diff, bytes, null);
    }

    /** Spec 227: as above; a new file gets the permission bits {@code perms} from its creation (null for the default). */
    private void change(
            Path p,
            String rel,
            String diff,
            byte[] bytes,
            java.util.Set<java.nio.file.attribute.PosixFilePermission> perms)
            throws IOException {
        if (s.checkpoints() != null) {
            s.checkpoints().beforeChange(turn(), p, rel);
        }
        save(p, rel, bytes, perms);
        if (s.checkpoints() != null) {
            s.checkpoints().afterChange(turn(), p);
        }
        changed(rel, diff);
    }

    /** Writes the file through the folders from the workspace root, none followed if it is a link. */
    private void save(
            Path p, String rel, byte[] bytes, java.util.Set<java.nio.file.attribute.PosixFilePermission> perms)
            throws IOException {
        try {
            PlainFiles.save(s.workspace().root(), p, bytes, perms);
        } catch (PlainFiles.NotPlain e) {
            throw new IllegalArgumentException(
                    rel + " changed after it was checked (" + e.getMessage() + "); nothing was written");
        }
    }

    private void changed(String rel, String diff) {
        s.bus()
                .publish(
                        s.origin().get(),
                        "file.changed",
                        Json.object().put("path", rel).put("diff", diff));
    }

    private java.util.function.BiPredicate<Path, Path> oneEntry() {
        return s.checkpoints() == null ? CaseRename::oneEntry : s.checkpoints().oneEntry();
    }

    /** Gives the file its name in another letter case, by one rename; for {@code /undo} it is a move like any other. */
    private void respell(Path src, String relFrom, Path dst, String relTo, String diff) throws IOException {
        Checkpoints cp = s.checkpoints();
        boolean known = cp != null && cp.changed(turn(), src);
        boolean first = false;
        try {
            if (cp != null) {
                cp.respelled(src, dst);
                first = cp.beforeChange(turn(), dst, relTo);
                cp.beforeChange(turn(), src, relFrom, s.files().hidden(relFrom));
            }
            PlainFiles.respell(s.workspace().root(), src, dst, oneEntry());
        } catch (IOException | RuntimeException x) {
            if (cp != null) {
                if (first) {
                    cp.forget(turn(), dst);
                }
                if (!known) {
                    cp.forgetUnchanged(turn(), src);
                }
            }
            if (x instanceof PlainFiles.NotPlain) {
                throw new IllegalArgumentException(
                        relFrom + " changed after it was checked (" + x.getMessage() + "); nothing was moved");
            }
            throw x;
        }
        if (cp != null) {
            cp.afterChange(turn(), dst);
            cp.moved(turn(), java.util.Map.of(src, dst));
            cp.afterChange(turn(), src);
        }
        changed(relTo, diff);
    }

    /**
     * Writes the file under its new name, then removes the old one, with checkpoints. A move whose old file can't be
     * removed is taken back, so the text stays in one place that undo knows of; {@code file.changed} for the new name
     * comes only once the new file is there to stay.
     */
    private void move(Path src, String relFrom, Path dst, String relTo, String diff, PlainFiles.Kept text)
            throws IOException {
        Checkpoints cp = s.checkpoints();
        // Whether the turn had changed the old file before this move, so its record isn't this move's to drop.
        boolean known = cp != null && cp.changed(turn(), src);
        boolean first = cp != null && cp.beforeChange(turn(), dst, relTo);
        try {
            create(dst, text);
        } catch (IOException | RuntimeException x) {
            if (first) {
                cp.forget(turn(), dst);
            }
            if (x instanceof PlainFiles.NotPlain) {
                throw new IllegalArgumentException(
                        relTo + " changed after it was checked (" + x.getMessage() + "); nothing was moved");
            }
            throw x;
        }
        try {
            if (cp != null) {
                cp.afterChange(turn(), dst);
            }
            remove(src, relFrom, dst);
        } catch (IOException | RuntimeException x) {
            if (takenBack(src, dst, text.data())) {
                if (first) {
                    cp.forget(turn(), dst);
                } else if (cp != null) {
                    cp.afterChange(turn(), dst);
                }
                if (cp != null && !known) {
                    cp.forgetUnchanged(turn(), src);
                }
                throw new IOException(
                        relFrom + " wasn't moved: the old file couldn't be removed (" + message(x) + ")", x);
            }
            changed(relTo, diff);
            if (!PlainFiles.exists(src)) {
                // Removed all the same; only the record of it failed.
                throw x;
            }
            if (cp != null) {
                cp.copied(turn(), java.util.Map.of(src, dst));
            }
            throw new IOException(
                    "the move stopped half way (" + message(x) + "): both " + relFrom + " and " + relTo
                            + " are there now",
                    x);
        }
        changed(relTo, diff);
    }

    /** Writes a moved file under its new name, never over a file that someone else put there since it was checked. */
    private void create(Path dst, PlainFiles.Kept text) throws IOException {
        if (dev.jharness.lsp.NonBlockingFolder.supported()) {
            PlainFiles.write(s.workspace().root(), dst, text.data(), true, text.perms());
        } else {
            PlainFiles.save(s.workspace().root(), dst, text.data(), text.perms());
        }
    }

    /** Removes the new file of a failed move, but only while both files hold just the text that was moved. */
    private boolean takenBack(Path src, Path dst, byte[] text) {
        Path root = s.workspace().root();
        try {
            if (!java.util.Arrays.equals(text, PlainFiles.read(root, src))
                    || !java.util.Arrays.equals(text, PlainFiles.read(root, dst))) {
                return false;
            }
            PlainFiles.delete(root, dst);
            return true;
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    /** Drops results the deny list hides; a second line of defence behind the search exclusions. */
    private void filter(ObjectNode result, String field, java.util.function.Function<JsonNode, String> path) {
        var arr = (com.fasterxml.jackson.databind.node.ArrayNode) result.get(field);
        for (int i = arr.size() - 1; i >= 0; i--) {
            if (s.files().hidden(path.apply(arr.get(i)))) {
                arr.remove(i);
            }
        }
    }

    private static int max(ObjectNode a) {
        JsonNode n = a.get("max");
        if (n == null) {
            return Search.DEFAULT_MAX;
        }
        if (!n.canConvertToInt() || n.asInt() < 1 || n.asInt() > Search.MAX) {
            throw new IllegalArgumentException("\"max\" must be 1 to " + Search.MAX);
        }
        return n.asInt();
    }

    // ---------------------------------------------------------------------------------------------

    @HostAccess.Export
    public String readContext() {
        return call("readContext", Operation.Kind.READ, "read workspace context", Json.object(), () -> {
            ObjectNode o = Json.object();
            o.put("workspace", s.workspace().root().toString());
            o.put("os", System.getProperty("os.name"));
            o.put("arch", System.getProperty("os.arch"));
            o.put("date", LocalDate.now(ZoneId.systemDefault()).toString());
            if (s.git() != null && Files.isDirectory(s.workspace().root().resolve(".git"))) {
                ProcessResult st = s.git().run(Json.object().put("op", "status"), s.files()::hidden);
                if (st.exitCode() == 0) {
                    String[] lines = st.output().split("\n");
                    String branch = lines.length > 0 && lines[0].startsWith("## ") ? lines[0].substring(3) : "";
                    branch = branch.replaceFirst("^No commits yet on ", "");
                    int dots = branch.indexOf("...");
                    branch = dots >= 0 ? branch.substring(0, dots) : branch.replaceFirst(" .*", "");
                    boolean dirty = java.util.Arrays.stream(lines).skip(1).anyMatch(l -> !l.isBlank());
                    o.putObject("git").put("branch", branch).put("dirty", dirty);
                } else {
                    o.putNull("git");
                }
            } else {
                o.putNull("git");
            }
            var mounts = o.putArray("mounts");
            s.files().mounts().forEach(m -> mounts.add(m.toString()));
            var files = o.putArray("files");
            try (Stream<Path> st = Files.list(s.workspace().root())) {
                st.filter(p -> !s.files().hidden(p.getFileName().toString()))
                        .map(p -> p.getFileName().toString() + (Files.isDirectory(p) ? "/" : ""))
                        .sorted()
                        .limit(200)
                        .forEach(files::add);
            }
            return Json.write(o);
        });
    }

    @HostAccess.Export
    public String readFile(String path, String json) {
        Path p;
        String rel;
        ObjectNode o;
        boolean mounted;
        try {
            FilePolicy.Target t = s.files().read(path);
            p = t.path();
            rel = t.display();
            mounted = t.mounted();
            touch(t, false);
            o = args(json);
            Reads.checkTextOptions(o);
        } catch (RuntimeException e) {
            return reject("readFile", e);
        }
        String what = Reads.describe(o);
        return call(
                "readFile",
                Operation.Kind.READ,
                "read " + rel + what,
                Json.object().put("path", rel),
                () -> {
                    if (!Files.isRegularFile(p)) {
                        throw new IllegalArgumentException(
                                Files.isDirectory(p) ? rel + " is a folder" : "no such file: " + rel);
                    }
                    try (SeekableByteChannel ch = open(p, mounted, rel)) {
                        if (!o.isEmpty()) {
                            // Spec 061: a part of the file, by lines or bytes, as UTF-8 text.
                            return Reads.text(ch, rel, o);
                        }
                        long size = ch.size();
                        if (size > MAX_READ_BYTES) {
                            throw new IllegalArgumentException(
                                    rel + " is " + size + " bytes; readFile reads up to " + MAX_READ_BYTES
                                            + " at a time: read it in parts with {fromLine, lines} or {offset, length}, or use api.readBytes for binary files");
                        }
                        try {
                            return StandardCharsets.UTF_8
                                    .newDecoder()
                                    .onMalformedInput(CodingErrorAction.REPORT)
                                    .decode(java.nio.ByteBuffer.wrap(Reads.all(ch, size)))
                                    .toString();
                        } catch (CharacterCodingException e) {
                            throw new IllegalArgumentException(
                                    rel
                                            + " is not UTF-8 text; api.readBytes reads it as base64 or hex, or in another charset");
                        }
                    }
                });
    }

    @HostAccess.Export
    public String readBytes(String path, String json) {
        Path p;
        String rel;
        ObjectNode o;
        boolean mounted;
        try {
            FilePolicy.Target t = s.files().read(path);
            p = t.path();
            rel = t.display();
            mounted = t.mounted();
            touch(t, false);
            o = args(json);
            Reads.checkByteOptions(o);
        } catch (RuntimeException e) {
            return reject("readBytes", e);
        }
        return call(
                "readBytes",
                Operation.Kind.READ,
                "read bytes of " + rel + Reads.describe(o),
                Json.object().put("path", rel),
                () -> {
                    if (!Files.isRegularFile(p)) {
                        throw new IllegalArgumentException(
                                Files.isDirectory(p) ? rel + " is a folder" : "no such file: " + rel);
                    }
                    try (SeekableByteChannel ch = open(p, mounted, rel)) {
                        return Json.write(Reads.bytes(ch, rel, o));
                    }
                });
    }

    @HostAccess.Export
    public String writeFile(String path, String content) {
        Path p;
        String rel;
        try {
            FilePolicy.Target t = s.files().write(path);
            p = t.path();
            rel = t.display();
            touch(t, false);
            if (content == null) {
                throw new IllegalArgumentException("content is missing");
            }
        } catch (RuntimeException e) {
            return reject("writeFile", e);
        }
        byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
        boolean existed = Files.exists(p);
        String diff = Diffs.unified(rel, existed ? currentText(p) : null, content);
        return call(
                "writeFile",
                Operation.Kind.WRITE,
                "write " + rel + " (" + bytes.length + " bytes)",
                Json.object().put("path", rel).put("bytes", bytes.length).put("diff", diff),
                () -> {
                    if (bytes.length > MAX_WRITE_BYTES) {
                        throw new IllegalArgumentException(
                                "content is " + bytes.length + " bytes; the limit is " + MAX_WRITE_BYTES);
                    }
                    if (Files.isDirectory(p)) {
                        throw new IllegalArgumentException(rel + " is a folder");
                    }
                    change(p, rel, diff, bytes);
                    return Json.write(Json.object().put("path", rel).put("bytes", bytes.length));
                });
    }

    @HostAccess.Export
    public String editFile(String path, String oldText, String newText) {
        Path p;
        String rel;
        try {
            FilePolicy.Target t = s.files().write(path);
            p = t.path();
            rel = t.display();
            touch(t, false);
            if (oldText == null || oldText.isEmpty() || newText == null) {
                throw new IllegalArgumentException("editFile needs a non-empty oldText and a newText");
            }
        } catch (RuntimeException e) {
            return reject("editFile", e);
        }
        String before = currentText(p);
        String diff = before == null || before.indexOf(oldText) < 0
                ? ""
                : Diffs.unified(
                        rel,
                        before,
                        before.replaceFirst(
                                java.util.regex.Pattern.quote(oldText),
                                java.util.regex.Matcher.quoteReplacement(newText)));
        return call(
                "editFile",
                Operation.Kind.WRITE,
                "edit " + rel,
                Json.object().put("path", rel).put("diff", diff),
                () -> {
                    if (!Files.isRegularFile(p)) {
                        throw new IllegalArgumentException("no such file: " + rel);
                    }
                    byte[] old = workspaceBytes(p, MAX_WRITE_BYTES);
                    if (old == null) {
                        throw new IllegalArgumentException(rel + " is too large to edit");
                    }
                    String text;
                    try {
                        text = StandardCharsets.UTF_8
                                .newDecoder()
                                .onMalformedInput(CodingErrorAction.REPORT)
                                .decode(java.nio.ByteBuffer.wrap(old))
                                .toString();
                    } catch (CharacterCodingException e) {
                        throw new IllegalArgumentException(rel + " is not UTF-8 text");
                    }
                    int first = text.indexOf(oldText);
                    if (first < 0) {
                        throw new IllegalArgumentException("oldText was not found in " + rel);
                    }
                    if (text.indexOf(oldText, first + 1) >= 0) {
                        int n = 0;
                        for (int i = text.indexOf(oldText); i >= 0; i = text.indexOf(oldText, i + 1)) {
                            n++;
                        }
                        throw new IllegalArgumentException("oldText occurs " + n + " times in " + rel
                                + "; include more context so it occurs once");
                    }
                    String after = text.substring(0, first) + newText + text.substring(first + oldText.length());
                    change(p, rel, Diffs.unified(rel, text, after), after.getBytes(StandardCharsets.UTF_8));
                    return Json.write(Json.object().put("path", rel).put("replacements", 1));
                });
    }

    /** The most files one {@code deleteFolder} may remove (spec 056), so undo stays complete and the question readable. */
    static final int MAX_DELETE_FILES = 1000;

    /** {@code api.help(name)} (spec 086): a method or type in full, or the user's commands; a read that changes nothing. */
    @HostAccess.Export
    public String help(String name) {
        String guide = s.planning() == null ? null : s.planning().guide();
        String n = name == null ? "" : name.strip();
        return call(
                "help",
                Operation.Kind.READ,
                "help " + n,
                Json.object().put("name", n),
                () -> ApiDocs.shipped().help(n, guide));
    }

    /** {@code api.stat(path)} (spec 079): whether a path exists, and its type, size and time; a read. */
    @HostAccess.Export
    public String stat(String path) {
        Path p;
        String rel;
        try {
            FilePolicy.Target t = s.files().read(path);
            p = t.path();
            rel = t.display();
            touch(t, Files.isDirectory(p));
        } catch (RuntimeException e) {
            return reject("stat", e);
        }
        return call("stat", Operation.Kind.READ, "stat " + rel, Json.object().put("path", rel), () -> {
            var o = Json.object().put("path", rel);
            if (!Files.exists(p, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                return Json.write(o.put("exists", false).putNull("type"));
            }
            var a = Files.readAttributes(
                    p, java.nio.file.attribute.BasicFileAttributes.class, java.nio.file.LinkOption.NOFOLLOW_LINKS);
            o.put("exists", true)
                    .put(
                            "type",
                            a.isDirectory()
                                    ? "folder"
                                    : a.isRegularFile() ? "file" : a.isSymbolicLink() ? "link" : "other");
            if (a.isRegularFile()) {
                o.put("bytes", a.size());
            }
            o.put("modified", a.lastModifiedTime().toInstant().toString());
            return Json.write(o);
        });
    }

    /**
     * {@code api.moveFile(from, to)} (spec 079): moves or renames one file, decided like a write of both paths. The
     * target must not exist; {@code /undo} brings both back.
     */
    @HostAccess.Export
    public String moveFile(String from, String to) {
        Path src;
        Path dst;
        String relFrom;
        String relTo;
        long size;
        boolean respells;
        try {
            if (from == null || to == null) {
                throw new IllegalArgumentException("moveFile needs from and to");
            }
            FilePolicy.Target a = s.files().delete(from);
            FilePolicy.Target b = s.files().write(to);
            src = a.path();
            dst = b.path();
            relFrom = a.display();
            relTo = b.display();
            touch(a, false);
            touch(b, false);
            if (Files.isDirectory(src, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                throw new IllegalArgumentException(relFrom + " is a folder; moveFile moves one file");
            }
            if (!Files.isRegularFile(src, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                throw new IllegalArgumentException("no such file: " + relFrom);
            }
            Path spelled = CaseRename.target(s.workspace(), src, to, oneEntry());
            respells = spelled != null;
            if (respells) {
                // The new name at its real place too, as it may have been given through a link.
                dst = spelled;
                relTo = s.workspace().relative(spelled);
                s.files().write(relTo);
            } else if (src.equals(dst)) {
                throw new IllegalArgumentException("from and to are the same file");
            } else if (Files.exists(dst, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                throw new IllegalArgumentException(relTo + " already exists; delete it first or pick another name");
            }
            size = Files.size(src);
            if (size > Checkpoints.MAX_BYTES) {
                throw new IllegalArgumentException(relFrom + " is " + size + " bytes; moveFile moves up to "
                        + Checkpoints.MAX_BYTES + ", so that undo can bring it back");
            }
        } catch (RuntimeException | IOException e) {
            return reject("moveFile", e);
        }
        String text = currentText(src);
        String diff = text == null ? "" : Diffs.unified(relTo, null, text);
        return moveFile(src, relFrom, dst, relTo, size, respells, diff);
    }

    /** @param respells whether the new name is the file's own in another letter case, on a disk that takes both for one */
    private String moveFile(
            Path src, String relFrom, Path dst, String relTo, long size, boolean respells, String diff) {
        return call(
                "moveFile",
                Operation.Kind.WRITE,
                "move " + relFrom + " to " + relTo + " (" + size + " bytes)",
                Json.object().put("path", relTo).put("from", relFrom).put("bytes", size),
                () -> {
                    if (!Files.isRegularFile(src, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                        throw new IllegalArgumentException("no such file: " + relFrom);
                    }
                    if (!respells && Files.exists(dst, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                        throw new IllegalArgumentException(relTo + " already exists");
                    }
                    if (Files.size(src) > Checkpoints.MAX_BYTES) {
                        throw new IllegalArgumentException(relFrom + " grew past " + Checkpoints.MAX_BYTES + " bytes");
                    }
                    PlainFiles.Kept moved;
                    try {
                        moved = PlainFiles.keep(s.workspace().root(), src);
                    } catch (PlainFiles.NotPlain e) {
                        throw new IllegalArgumentException(
                                relFrom + " changed after it was checked (" + e.getMessage() + "); nothing was moved");
                    }
                    if (moved == null) {
                        throw new IllegalArgumentException("no such file: " + relFrom);
                    }
                    if (respells) {
                        respell(src, relFrom, dst, relTo, diff);
                    } else {
                        move(src, relFrom, dst, relTo, diff, moved);
                    }
                    s.bus()
                            .publish(
                                    s.origin().get(),
                                    "file.changed",
                                    Json.object()
                                            .put("path", relFrom)
                                            .put("diff", "")
                                            .put("deleted", true)
                                            .put("movedTo", relTo));
                    return Json.write(
                            Json.object().put("from", relFrom).put("to", relTo).put("bytes", size));
                });
    }

    @HostAccess.Export
    public String deleteFile(String path) {
        Path p;
        String rel;
        long size;
        try {
            FilePolicy.Target t = s.files().delete(path);
            p = t.path();
            rel = t.display();
            touch(t, false);
            if (Files.isDirectory(p, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                throw new IllegalArgumentException(rel + " is a folder; use api.deleteFolder");
            }
            if (!Files.isRegularFile(p, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                throw new IllegalArgumentException("no such file: " + rel);
            }
            size = Files.size(p);
            if (size > Checkpoints.MAX_BYTES) {
                throw new IllegalArgumentException(rel + " is " + size + " bytes; deleteFile deletes up to "
                        + Checkpoints.MAX_BYTES + ", so that undo can bring it back");
            }
        } catch (RuntimeException | IOException e) {
            return reject("deleteFile", e);
        }
        String before = currentText(p);
        String diff = before == null ? "" : Diffs.unified(rel, before, null);
        return call(
                "deleteFile",
                Operation.Kind.WRITE,
                "delete " + rel + " (" + size + " bytes)",
                Json.object()
                        .put("path", rel)
                        .put("bytes", size)
                        .put("diff", diff)
                        .put("deleted", true),
                () -> {
                    if (!Files.isRegularFile(p, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                        throw new IllegalArgumentException("no such file: " + rel);
                    }
                    remove(p, rel);
                    s.bus()
                            .publish(
                                    s.origin().get(),
                                    "file.changed",
                                    Json.object()
                                            .put("path", rel)
                                            .put("diff", diff)
                                            .put("deleted", true));
                    return Json.write(Json.object().put("path", rel).put("bytes", size));
                });
    }

    @HostAccess.Export
    public String deleteFolder(String path) {
        Path p;
        String rel;
        List<Path> files = new java.util.ArrayList<>();
        List<Path> folders = new java.util.ArrayList<>();
        long bytes = 0;
        try {
            FilePolicy.Target t = s.files().delete(path);
            p = t.path();
            rel = t.display();
            touch(t, false);
            if (!Files.isDirectory(p, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                throw new IllegalArgumentException(
                        Files.exists(p, java.nio.file.LinkOption.NOFOLLOW_LINKS)
                                ? rel + " is not a folder; use api.deleteFile"
                                : "no such folder: " + rel);
            }
            bytes = contents(p, rel, files, folders);
        } catch (RuntimeException | IOException e) {
            return reject("deleteFolder", e);
        }
        int count = files.size();
        long total = bytes;
        ObjectNode detail = Json.object().put("path", rel).put("files", count).put("bytes", total);
        var first = detail.putArray("first");
        // A hidden file is counted but never named. Deny-listed files in a build folder aren't hidden (spec 217,
        // D-251).
        List<String> named = files.stream()
                .map(f -> s.workspace().relative(f))
                .filter(f -> !s.files().hidden(f))
                .limit(20)
                .toList();
        named.forEach(first::add);
        String summary = "delete folder " + rel + "/ and its " + count + (count == 1 ? " file" : " files") + " ("
                + total + " bytes)"
                + (count == 0
                        ? ""
                        : named.isEmpty()
                                ? ": …"
                                : ": " + String.join(", ", named) + (count > named.size() ? ", …" : ""));
        return call("deleteFolder", Operation.Kind.DELETE, summary, detail, () -> {
            for (Path f : files) {
                if (Files.isRegularFile(f, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                    remove(f, s.workspace().relative(f));
                }
            }
            // Deepest first, so each folder is empty when it goes.
            for (int i = folders.size() - 1; i >= 0; i--) {
                try {
                    PlainFiles.removeFolder(s.workspace().root(), folders.get(i));
                } catch (java.nio.file.NoSuchFileException e) {
                    // Gone already.
                }
            }
            s.bus()
                    .publish(
                            s.origin().get(),
                            "folder.deleted",
                            Json.object().put("path", rel).put("files", count).put("bytes", total));
            return Json.write(Json.object().put("path", rel).put("files", count).put("bytes", total));
        });
    }

    /**
     * Collects what the folder {@code top} holds, itself first and each folder before what is in it, and returns the files'
     * bytes; refuses when something in it keeps it. Each entry is asked about before it is opened, so a hidden folder that
     * can't be opened is refused as a hidden one. Links aren't followed: one could lead out of the workspace, and undo can't
     * bring one back.
     */
    private long contents(Path top, String rel, List<Path> files, List<Path> folders) throws IOException {
        long bytes = 0;
        java.util.Deque<Path> todo = new java.util.ArrayDeque<>(List.of(top));
        while (!todo.isEmpty()) {
            Path x = todo.pop();
            String r = s.workspace().relative(x);
            // Spec 213 (D-249): what a build folder (node_modules, target) holds doesn't keep it.
            if (s.files().keepsFolder(r)
                    || r.equals(".git")
                    || r.endsWith("/.git")
                    || r.contains("/.git/")
                    || r.startsWith(".git/")) {
                throw new IllegalArgumentException(
                        rel + " holds " + shown(r) + ", which is off limits; the folder can't be deleted");
            }
            if (Files.isSymbolicLink(x)) {
                throw new IllegalArgumentException(
                        s.files().hidden(r)
                                ? rel + " holds " + shown(r) + "; the folder can't be deleted"
                                : rel + " holds the link " + r + "; delete it with api.deleteFile first");
            }
            if (Files.isDirectory(x, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                folders.add(x);
                try (var entries = Files.newDirectoryStream(x)) {
                    entries.forEach(todo::push);
                } catch (java.nio.file.DirectoryIteratorException e) {
                    throw e.getCause();
                }
            } else if (Files.isRegularFile(x, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                long n = Files.size(x);
                if (n > Checkpoints.MAX_BYTES) {
                    throw new IllegalArgumentException(
                            shown(r) + " is " + n + " bytes; a folder can be deleted only if every file is up to "
                                    + Checkpoints.MAX_BYTES + ", so that undo can bring it back");
                }
                bytes += n;
                files.add(x);
                if (files.size() > MAX_DELETE_FILES) {
                    throw new IllegalArgumentException(
                            rel + " has more than " + MAX_DELETE_FILES + " files; delete smaller folders");
                }
            } else {
                throw new IllegalArgumentException(rel + " holds " + shown(r) + ", which is not a file or folder");
            }
        }
        return bytes;
    }

    /**
     * What a message about a folder's content calls the workspace path {@code r}: a file the policy hides isn't named, but
     * for git's and JHarness's own folders, whose names say nothing.
     */
    private String shown(String r) {
        String name = r.substring(r.lastIndexOf('/') + 1);
        return s.files().hidden(r) && !name.equals(".git") && !name.equals(".jharness")
                ? "something hidden from the agent"
                : r;
    }

    /** Saves a checkpoint, then deletes the file (spec 056). */
    private void remove(Path p, String rel) throws IOException {
        remove(p, rel, null);
    }

    /** As above, for a file already copied to {@code movedTo} (null when it is only deleted). */
    private void remove(Path p, String rel, Path movedTo) throws IOException {
        // A file the policy hides is never named. A deny-listed one in a build folder isn't hidden (spec 217, D-251).
        boolean hidden = s.files().hidden(rel);
        if (s.checkpoints() != null) {
            s.checkpoints().beforeChange(turn(), p, rel, hidden);
        }
        // Through the folders from the workspace root, none followed if it is a link.
        try {
            PlainFiles.remove(s.workspace().root(), p);
        } catch (PlainFiles.NotPlain e) {
            throw new IllegalArgumentException(
                    hidden
                            ? "a file on the deny list changed after it was checked; it was not deleted"
                            : rel + " changed after it was checked (" + e.getMessage() + "); nothing was deleted");
        }
        if (s.checkpoints() != null) {
            if (movedTo != null) {
                s.checkpoints().moved(turn(), java.util.Map.of(p, movedTo));
            }
            s.checkpoints().afterChange(turn(), p);
        }
    }

    @HostAccess.Export
    public String listFiles(String json) {
        ObjectNode a;
        Path dir;
        String rel;
        int max;
        String glob;
        boolean given;
        try {
            a = args(json);
            String path = a.has("path") ? optText(a, "path") : ".";
            FilePolicy.Target t = s.files().read(path);
            given = s.files().givenInBuildFolder(path);
            dir = t.path();
            rel = t.display();
            touch(t, true);
            glob = optText(a, "glob");
            max = max(a);
        } catch (RuntimeException e) {
            return reject("listFiles", e);
        }
        return call("listFiles", Operation.Kind.READ, "list " + rel + (glob == null ? "" : " " + glob), a, () -> {
            if (!Files.isDirectory(dir)) {
                throw new IllegalArgumentException(rel + " is not a folder");
            }
            ObjectNode r = s.search().listFiles(dir, glob, max, given);
            filter(r, "files", n -> n.asText());
            return Json.write(r);
        });
    }

    @HostAccess.Export
    public String grep(String json) {
        ObjectNode a;
        Path dir;
        String rel;
        String pattern;
        String glob;
        int max;
        boolean ignoreCase;
        boolean given;
        try {
            a = args(json);
            pattern = optText(a, "pattern");
            if (pattern == null || pattern.isEmpty()) {
                throw new IllegalArgumentException("grep needs a \"pattern\"");
            }
            String path = a.has("path") ? optText(a, "path") : ".";
            FilePolicy.Target t = s.files().read(path);
            given = s.files().givenInBuildFolder(path);
            dir = t.path();
            rel = t.display();
            touch(t, Files.isDirectory(dir));
            glob = optText(a, "glob");
            max = max(a);
            JsonNode ic = a.get("ignoreCase");
            if (ic != null && !ic.isBoolean()) {
                throw new IllegalArgumentException("\"ignoreCase\" must be true or false");
            }
            ignoreCase = ic != null && ic.asBoolean();
        } catch (RuntimeException e) {
            return reject("grep", e);
        }
        return call("grep", Operation.Kind.READ, "grep " + pattern + " in " + rel, a, () -> {
            ObjectNode r = s.search().grep(pattern, dir, glob, ignoreCase, max, given);
            filter(r, "matches", n -> n.path("path").asText());
            r.remove("unsearched");
            return Json.write(r);
        });
    }

    /** Spec 227: saves the files a git restore is about to change, as every other change of a file is saved. */
    private final class GitUndo implements GitOperations.Undo {

        /** Each file and what the disk said of it right before it was saved. */
        private final java.util.Map<Path, String> files = new java.util.LinkedHashMap<>();
        /** Those this call saved first; a file saved earlier in the turn keeps that copy whatever git does. */
        private final java.util.Set<Path> saved = new java.util.HashSet<>();
        /** The files git changed, by name. */
        private List<String> changed = List.of();

        @Override
        public int maxFiles() {
            return MAX_DELETE_FILES;
        }

        @Override
        public long maxBytes() {
            return Checkpoints.MAX_BYTES;
        }

        @Override
        public boolean changedSince(String file) {
            return s.checkpoints().changedSince(turn(), s.workspace().root().resolve(file));
        }

        @Override
        public void save(List<String> names) {
            try {
                for (String n : names) {
                    dev.jharness.process.Interrupted.check("git restore");
                    FilePolicy.Target t = s.files().write(n);
                    String stamp = s.checkpoints().stamp(t.path());
                    if (s.checkpoints().beforeChange(turn(), t.path(), t.display())) {
                        saved.add(t.path());
                    }
                    files.put(t.path(), stamp);
                }
            } catch (RuntimeException e) {
                // git doesn't start without every copy, so none is needed.
                try {
                    s.checkpoints().unchanged(turn(), files.keySet(), saved);
                } catch (RuntimeException x) {
                    // Why the save ended counts, above all that the user stopped it.
                    e.addSuppressed(x);
                }
                throw e;
            }
        }

        @Override
        public int settle() {
            changed = s.checkpoints().settle(turn(), files, saved);
            return changed.size();
        }
    }

    @HostAccess.Export
    public String git(String json) {
        ObjectNode a;
        GitUndo undo = s.checkpoints() == null ? null : new GitUndo();
        Operation.Kind kind;
        String summary;
        try {
            if (s.git() == null) {
                throw new IllegalArgumentException("git is not installed");
            }
            a = args(json);
            kind = GitOperations.kind(a);
            if (a.path("op").asText().equals("clone")) {
                // The new folder must pass the file policy like any write (spec 017), as the agent wrote it too: the
                // target
                // has its links resolved, and a .jharness that is a link is off limits by its name.
                String target = s.git().cloneTarget(a);
                s.files().write(a.hasNonNull("dir") ? a.get("dir").asText() : target);
                s.files().write(target);
            }
            String gitOp = a.path("op").asText();
            // Spec 114: staging and unstaging only record files as they are, so project configuration may be staged.
            boolean stages = gitOp.equals("add")
                    || gitOp.equals("restore") && a.path("staged").asBoolean(false);
            for (JsonNode p : a.path("paths")) {
                // add and restore change files; every path must pass the file policy.
                if (kind == Operation.Kind.GIT_WRITE && stages) {
                    s.files().stage(p.asText());
                } else if (kind == Operation.Kind.GIT_WRITE) {
                    s.files().write(p.asText());
                } else {
                    s.files().read(p.asText());
                }
            }
            // After the path checks, since for add and restore it lists the files (spec 227).
            // For fetch, pull and push this reads the remote's URL, and refuses non-HTTPS remotes and offline mode.
            try {
                summary = outsideRunClock(() -> s.git().summary(a, s.files()::hidden, undo));
            } catch (OperationException e) {
                GitOperations.Unmapped u = GitOperations.unmapped(e.getMessage());
                if (u != null) {
                    // Spec 134: a pull request with no token for its repository; the agent's message names the keys,
                    // the user's view the short form.
                    String secret = GitOperations.suggestedSecret(u.target().split("/", 2)[0]);
                    credentialsNeeded(
                            "pr",
                            u.target(),
                            null,
                            null,
                            false,
                            "opening a " + u.noun() + " on " + u.target() + " needs a " + u.product()
                                    + " token: add \"git\": {\"credentials\": {\"" + u.target() + "\": \"" + secret
                                    + "\"}} to ~/.jharness/settings.json, put "
                                    + secret
                                    + " in ~/.jharness/secrets (0600) or the environment, and restart JHarness");
                }
                throw e;
            }
        } catch (RuntimeException e) {
            return reject("git", e);
        }
        String op = a.path("op").asText();
        if (op.equals("pr")) {
            return pullRequest(a, kind, summary);
        }
        if (GitOperations.pullRead(a)) {
            return pullRead(a, kind, summary);
        }
        ObjectNode more = Json.object();
        return call("git", kind, summary, a, more, () -> {
            if (s.checkpoints() != null && kind == Operation.Kind.GIT_WRITE) {
                // Spec 136: undo doesn't move a fast-forwarded branch back; its note names the op, and the result names
                // the old commit.
                s.checkpoints()
                        .touchedGit(
                                turn(),
                                op.equals("switch") && a.path("update").asBoolean(false) ? "switch with update" : op);
            }
            // Spec 216 (D-250): status, diff and show leave out what the file policy hides from file calls.
            ProcessResult result = outsideRunClock(() -> s.git()
                    .run(a, s.files()::hidden, undo, l -> left(l, undo == null ? List.of() : undo.changed, more)));
            // Spec 134: a missing or refused token says how the user fixes it, to the agent and in the user's view.
            GitOperations.CredentialHint hint = result.exitCode() != 0 && GitOperations.network(a)
                    ? outsideRunClock(() -> s.git().credentialHint(a, result))
                    : null;
            if (hint != null) {
                credentialsNeeded(hint.op(), hint.target(), hint.key(), hint.secret(), hint.refused(), hint.notice());
            }
            String r = GitOperations.toJson(result, hint == null ? null : hint.message());
            return r;
        });
    }

    /** Notes on the call's event what its result can't tell a turn that the user stops: see {@link GitOperations.Left}. */
    private void left(GitOperations.Left l, List<String> restored, ObjectNode event) {
        if (!l.stopped() && !l.files() && restored.isEmpty()) {
            return;
        }
        ObjectNode git = event.putObject("git")
                .put("op", l.op())
                .put("stopped", l.stopped())
                .put("files", l.files());
        if (l.stopped()) {
            git.put("left", l.user()).put("leftForAgent", l.agent());
        }
        if (!restored.isEmpty()) {
            var a = git.putArray("restored");
            restored.forEach(a::add);
        }
        if (l.files() && s.checkpoints() != null) {
            s.checkpoints().gitChangedFiles(turn(), l.op());
        }
    }

    /**
     * Spec 114: {@code api.git({op: "pr"})} opens a GitHub pull request. The request was checked and its summary built
     * (repository, branches, title) before this; it asks as a git write, then posts through the session's HTTP client.
     * Spec 135: the result carries {@code exitCode} 0 and an {@code output} line, as other git results do; a refusal throws.
     * Spec 172: the remote's host picks the adapter (GitHub, GitHub Enterprise Server, GitLab, Gitea, Forgejo).
     */
    private String pullRequest(ObjectNode a, Operation.Kind kind, String summary) {
        GitOperations.PullRequest p;
        try {
            if (s.http() == null) {
                throw new IllegalArgumentException(
                        "pull requests need network access, which this session doesn't have");
            }
            p = s.git().pullRequest(a, s.files()::hidden);
        } catch (RuntimeException e) {
            return reject("git", e);
        }
        return call("git", kind, summary, a, () -> {
            ObjectNode r;
            try {
                r = outsideRunClock(() -> s.http()
                        .forges()
                        .open(
                                p.forge(),
                                p.where(),
                                p.proposal(),
                                s.git().token(p),
                                s.git().tokenSource(p),
                                s.git().timeout(a)));
            } catch (HttpException e) {
                if (e.status() == 401 || e.status() == 403) {
                    credentialsNeeded(
                            "pr",
                            p.where().host() + "/" + p.repository(),
                            null,
                            null,
                            true,
                            p.forge().product() + " refused the "
                                    + p.forge().noun() + " on " + p.repository() + " (HTTP " + e.status() + ") with "
                                    + s.git().tokenSource(p)
                                    + ": check it hasn't expired and has "
                                    + p.forge().permissions() + "; after changing it, restart JHarness");
                }
                throw e;
            }
            ObjectNode created = Json.object()
                    .put("repository", r.get("repository").asText())
                    .put("number", r.get("number").asInt())
                    .put("url", r.get("url").asText())
                    .put("base", p.base())
                    .put("head", p.head());
            if (p.forge().kind().equals("github") && p.where().host().equals(GitOperations.GITHUB)) {
                s.bus().publish(s.origin().get(), "github.pr_created", created);
            } else {
                // Spec 172: every other host, with its kind and host.
                s.bus()
                        .publish(
                                s.origin().get(),
                                "git.pr_created",
                                created.put("provider", p.forge().kind())
                                        .put("host", p.where().host()));
            }
            return Json.write(r);
        });
    }

    /**
     * Spec 200: {@code api.git({op: "prList"})} and {@code api.git({op: "prView"})} read pull requests through the remote's
     * host's API with the git host's token (none if the user mapped none). Git reads: they don't ask, and plan mode allows
     * them; offline mode refuses them. Each emits {@code git.pr_listed} or {@code git.pr_viewed}.
     */
    private String pullRead(ObjectNode a, Operation.Kind kind, String summary) {
        GitOperations.PullTarget p;
        try {
            if (s.http() == null) {
                throw new IllegalArgumentException(
                        "reading pull requests needs network access, which this session doesn't have");
            }
            p = s.git().pullTarget(a, s.files()::hidden);
        } catch (RuntimeException e) {
            return reject("git", e);
        }
        return call("git", kind, summary, a, () -> {
            String token = s.git().token(p.where());
            String source = s.git().tokenSource(p.where());
            ObjectNode r;
            try {
                r = outsideRunClock(() -> p.op().equals("prList")
                        ? s.http()
                                .forges()
                                .list(
                                        p.forge(),
                                        p.where(),
                                        p.max(),
                                        token,
                                        source,
                                        s.git().timeout(a))
                        : s.http()
                                .forges()
                                .view(
                                        p.forge(),
                                        p.where(),
                                        p.number(),
                                        token,
                                        source,
                                        s.git().timeout(a)));
            } catch (HttpException e) {
                if (e.status() == 401 || e.status() == 403) {
                    credentialsNeeded(
                            p.op(),
                            p.where().host() + "/" + p.where().fullName(),
                            null,
                            null,
                            token != null,
                            p.forge().product()
                                    + " refused reading " + p.forge().noun() + "s on "
                                    + p.where().fullName() + " (HTTP " + e.status() + ") with " + source
                                    + (token == null
                                            ? ": map a token for " + p.where().host() + "/"
                                                    + p.where().fullName() + " in git.credentials"
                                            : ": check it hasn't expired and can read the repository")
                                    + "; after changing it, restart JHarness");
                }
                throw e;
            }
            ObjectNode ev = Json.object()
                    .put("provider", p.forge().kind())
                    .put("host", p.where().host())
                    .put("repository", p.where().fullName());
            if (p.op().equals("prList")) {
                s.bus()
                        .publish(
                                s.origin().get(),
                                "git.pr_listed",
                                ev.put("count", r.get("count").asInt())
                                        .put("truncated", r.get("truncated").asBoolean()));
            } else {
                s.bus()
                        .publish(
                                s.origin().get(),
                                "git.pr_viewed",
                                ev.put("number", r.get("number").asInt())
                                        .put("state", r.get("state").asText())
                                        .put(
                                                "checks",
                                                r.path("checks").path("state").asText())
                                        .put(
                                                "review",
                                                r.path("review").path("state").asText()));
            }
            return Json.write(r);
        });
    }

    /**
     * Spec 134: {@code git.credentials_needed}: a git or GitHub call failed for want of a token, or with one that was refused.
     * Names the target, key and secret name only; the TUI shows {@code notice}.
     */
    private void credentialsNeeded(
            String op, String target, String key, String secret, boolean refused, String notice) {
        ObjectNode b = Json.object().put("op", op).put("refused", refused).put("notice", notice);
        if (target != null) {
            b.put("target", target);
        }
        if (key != null) {
            b.put("key", key);
        }
        if (secret != null) {
            b.put("secret", secret);
        }
        s.bus().publish(s.origin().get(), "git.credentials_needed", b);
    }

    /** {@code api.tool(name, request)} (spec 028, D-067): checked first, then approved, then run in the OS sandbox. */
    @HostAccess.Export
    public String tool(String name, String json) {
        ObjectNode a;
        ObjectNode detail;
        String summary;
        boolean background;
        String waitFor;
        String tool = name == null ? "" : name;
        try {
            if (s.builds() == null) {
                throw new IllegalArgumentException("tools are not available in this session");
            }
            if (tool.isBlank()) {
                throw new IllegalArgumentException(
                        "api.tool needs a tool name first, such as api.tool(\"maven\", {op: \"test\"}); api.tools() lists them");
            }
            a = json != null && !json.startsWith("{") ? Json.object().put("op", json) : args(json);
            // Spec 092: background and waitFor are the call's, not the tool's fields.
            JsonNode bg = a.remove("background");
            if (bg != null && !bg.isBoolean()) {
                throw new IllegalArgumentException("\"background\" must be true or false");
            }
            background = bg != null && bg.asBoolean();
            JsonNode w = a.remove("waitFor");
            if (w != null
                    && (!background
                            || !w.isTextual()
                            || w.asText().isEmpty()
                            || w.asText().length() > 200)) {
                throw new IllegalArgumentException(
                        background
                                ? "\"waitFor\" must be text of 1 to 200 characters that the output will contain"
                                : "\"waitFor\" goes with background: true");
            }
            waitFor = w == null ? null : w.asText();
            s.builds().check(tool, a);
            if (background) {
                s.builds().checkRoom();
            }
            detail = s.builds().detail(tool, a);
            summary = s.builds().summary(tool, a);
            // Spec 165: a tool run in a folder (spec 150) works in it.
            touchFolder(detail.path("folder").asText(null));
            if (background) {
                detail.put("background", true);
                summary = summary + ", in the background";
                // Spec 093: an operation that serves a port says where the user can open it.
                String serving = s.builds().serving(tool, a);
                if (serving != null) {
                    detail.put("serving", serving);
                    summary = summary + ", " + serving;
                }
            }
        } catch (RuntimeException e) {
            return reject("tool", e);
        }
        if (background) {
            String agent = s.origin().get().agent();
            String wf = waitFor;
            return call(
                    "tool",
                    Operation.Kind.BUILD,
                    summary,
                    detail,
                    () -> outsideRunClock(() -> s.builds().startBackground(tool, a, agent, wf)));
        }
        return call(
                "tool",
                Operation.Kind.BUILD,
                summary,
                detail,
                () -> s.builds().toJson(tool, outsideRunClock(() -> s.builds().run(tool, a))));
    }

    /** {@code api.processes()} (spec 092): the session's background processes. */
    @HostAccess.Export
    public String processes() {
        return call(
                "processes",
                Operation.Kind.READ,
                "list background processes",
                Json.object(),
                () -> s.builds() == null ? "[]" : s.builds().processesJson());
    }

    /** {@code api.processOutput({id, from})} (spec 092): a background process's output, the latest or from an offset. */
    @HostAccess.Export
    public String processOutput(String json) {
        String id;
        Long from;
        try {
            if (s.builds() == null) {
                throw new IllegalArgumentException("background processes are not available in this session");
            }
            ObjectNode a = json != null && !json.startsWith("{") ? Json.object().put("id", json) : args(json);
            for (var it = a.fieldNames(); it.hasNext(); ) {
                String f = it.next();
                if (!f.equals("id") && !f.equals("from")) {
                    throw new IllegalArgumentException("unknown field \"" + f + "\"; expected id, from");
                }
            }
            id = optText(a, "id");
            if (id == null || id.isBlank()) {
                throw new IllegalArgumentException(
                        "processOutput needs a process id, such as api.processOutput({id: \"p1\"})");
            }
            JsonNode f = a.get("from");
            if (f != null && !f.isNull() && (!f.isIntegralNumber() || f.asLong() < 0)) {
                throw new IllegalArgumentException(
                        "\"from\" must be a whole number of characters, such as the last result's next");
            }
            from = f == null || f.isNull() ? null : f.asLong();
        } catch (RuntimeException e) {
            return reject("processOutput", e);
        }
        return call(
                "processOutput",
                Operation.Kind.READ,
                "read the output of " + id,
                Json.object().put("id", id),
                () -> s.builds().processOutput(id, from));
    }

    /** {@code api.stopProcess(id)} (spec 092): stops a background process and what it started. */
    @HostAccess.Export
    public String stopProcess(String id) {
        if (s.builds() == null) {
            return reject(
                    "stopProcess",
                    new IllegalArgumentException("background processes are not available in this session"));
        }
        if (id == null || id.isBlank()) {
            return reject("stopProcess", new IllegalArgumentException("stopProcess needs a process id, such as p1"));
        }
        return call(
                "stopProcess",
                Operation.Kind.SESSION,
                "stop " + id,
                Json.object().put("id", id),
                () -> s.builds().stopProcess(id));
    }

    /** {@code api.tools()} (spec 028, D-067): the defined tools, their operations and fields, and whether each can run here. */
    @HostAccess.Export
    public String tools() {
        return call(
                "tools",
                Operation.Kind.READ,
                "list tools",
                Json.object(),
                () -> s.builds() == null ? "[]" : s.builds().list());
    }

    /** Process runs have their own timeout (D-028), so they don't count against the run's wall clock. */
    private <T> T outsideRunClock(java.util.function.Supplier<T> body) {
        clock.pause();
        try {
            return body.get();
        } finally {
            clock.resume();
        }
    }

    /** {@code api.http} (spec 016): GET and HEAD need only the network rules; other methods ask. */
    @HostAccess.Export
    public String http(String json) {
        HttpOperations.Request r;
        try {
            if (s.http() == null) {
                throw new IllegalArgumentException("http is not available in this session");
            }
            r = s.http().check(args(json));
        } catch (RuntimeException e) {
            return reject("http", e);
        }
        return call(
                "http",
                r.kind(),
                r.summary(),
                r.detail(),
                () -> Json.write(outsideRunClock(() -> s.http().http(r))));
    }

    /** {@code api.fetch} (spec 016): a GET whose page comes back as Markdown-like text. */
    @HostAccess.Export
    public String fetch(String json) {
        HttpOperations.Request r;
        try {
            if (s.http() == null) {
                throw new IllegalArgumentException("fetch is not available in this session");
            }
            r = s.http().checkFetch(args(json));
        } catch (RuntimeException e) {
            return reject("fetch", e);
        }
        return call(
                "fetch",
                r.kind(),
                "fetch " + r.uri(),
                r.detail(),
                () -> Json.write(outsideRunClock(() -> s.http().fetch(r))));
    }

    /** {@code api.spawnAgent} (spec 026): runs a subagent on a task; its own api calls ask as usual. */
    @HostAccess.Export
    public String spawnAgent(String json) {
        ObjectNode a;
        String summary;
        try {
            if (s.subagents() == null) {
                throw new IllegalArgumentException(
                        "spawnAgent is not available here (a subagent can't start other agents)");
            }
            a = args(json);
            String task = optText(a, "task");
            if (task == null || task.isBlank()) {
                throw new IllegalArgumentException("spawnAgent needs a \"task\"");
            }
            String agent = optText(a, "agent");
            String model = optText(a, "model");
            String t = task.strip().replaceAll("\\s+", " ");
            summary = "spawn " + (agent != null ? "agent " + agent : "a subagent")
                    + (model != null ? " on " + model : "") + ": " + (t.length() > 80 ? t.substring(0, 80) + "…" : t);
        } catch (RuntimeException e) {
            return reject("spawnAgent", e);
        }
        ObjectNode detail = Json.object().put("agent", a.path("agent").asText("default"));
        if (a.hasNonNull("model")) {
            detail.put("model", a.path("model").asText());
        }
        return call("spawnAgent", Operation.Kind.AGENT, summary, detail, () -> {
            try {
                return outsideRunClock(() -> {
                    try {
                        return s.subagents().spawn(a);
                    } catch (RuntimeException e) {
                        throw e;
                    } catch (Exception e) {
                        throw new IllegalStateException(e);
                    }
                });
            } catch (IllegalStateException e) {
                throw e.getCause() instanceof Exception x ? x : e;
            }
        });
    }

    /** {@code api.models} (spec 026): the model profiles {@code spawnAgent} can run a subagent with. */
    @HostAccess.Export
    public String models() {
        if (s.subagents() == null) {
            return reject(
                    "models",
                    new IllegalArgumentException("models is not available here (a subagent can't start other agents)"));
        }
        return call(
                "models",
                Operation.Kind.READ,
                "list model profiles",
                Json.object(),
                () -> s.subagents().models());
    }

    /** {@code api.agents} (spec 027): this session's subagents. */
    @HostAccess.Export
    public String agents() {
        if (s.subagents() == null) {
            return reject(
                    "agents",
                    new IllegalArgumentException("agents is not available here (a subagent can't start other agents)"));
        }
        return call(
                "agents",
                Operation.Kind.READ,
                "list subagents",
                Json.object(),
                () -> s.subagents().agents());
    }

    /** {@code api.stopAgent} (spec 027): stops a running background subagent; spec 148: or closes an idle one. */
    @HostAccess.Export
    public String stopAgent(String name) {
        if (s.subagents() == null) {
            return reject(
                    "stopAgent",
                    new IllegalArgumentException(
                            "stopAgent is not available here (a subagent can't start other agents)"));
        }
        if (name == null || name.isBlank()) {
            return reject("stopAgent", new IllegalArgumentException("stopAgent needs a subagent name, such as sub-1"));
        }
        return call(
                "stopAgent",
                Operation.Kind.AGENT,
                "stop " + name,
                Json.object().put("agent", name),
                () -> agentCall(() -> s.subagents().stopAgent(name)));
    }

    private interface AgentCall {
        String run() throws Exception;
    }

    /** Runs a subagent call outside the run clock, passing its own exceptions through. */
    private String agentCall(AgentCall c) throws Exception {
        try {
            return outsideRunClock(() -> {
                try {
                    return c.run();
                } catch (RuntimeException e) {
                    throw e;
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
            });
        } catch (IllegalStateException e) {
            throw e.getCause() instanceof Exception x ? x : e;
        }
    }

    /**
     * {@code api.mcp(request)} (spec 037, D-023, D-076): {@code {server, tool, input, timeoutMs}} calls a tool
     * after approval; {@code {list: true}} or {@code {server, list: true}} lists the tools without asking.
     */
    // --- Spec 180 (D-229): api.code -------------------------------------------------------------

    private static final java.util.Map<String, java.util.Set<String>> CODE_FIELDS = java.util.Map.of(
            "rename", java.util.Set.of("op", "path", "line", "column", "symbol", "newName"),
            "organizeImports", java.util.Set.of("op", "path"),
            "actions", java.util.Set.of("op", "path", "line", "column", "endLine", "endColumn", "only"),
            "apply", java.util.Set.of("op", "id"));

    /** A file of a checked plan, with its workspace path as events and results name it. */
    private record Checked(dev.jharness.lsp.WorkspaceEdits.FileChange change, String rel, String movedFrom) {}

    /**
     * {@code api.code(request)} (spec 180): rename, organize imports, list code actions and apply one, through the language
     * servers of spec 166. The server's WorkspaceEdit is a plan; every path in it must be one {@code api.editFile} could
     * write, then the whole edit is asked as one write and applied through checkpoints and {@code file.changed}, or not at
     * all. An action's command is asked as a build, and each edit the server sends while it runs is checked and asked again.
     */
    @HostAccess.Export
    public String code(String json) {
        ObjectNode a;
        String op;
        try {
            if (s.code() == null) {
                throw new IllegalArgumentException(
                        "api.code isn't available here; the main agent and subagents have it");
            }
            a = args(json);
            op = optText(a, "op");
            if (op == null || !CODE_FIELDS.containsKey(op)) {
                throw new IllegalArgumentException(
                        "api.code needs op: \"rename\", \"organizeImports\", \"actions\" or \"apply\"");
            }
            for (var it = a.fieldNames(); it.hasNext(); ) {
                String f = it.next();
                if (!CODE_FIELDS.get(op).contains(f)) {
                    throw new IllegalArgumentException("api.code " + op + " does not take \"" + f + "\" (takes: "
                            + String.join(", ", new java.util.TreeSet<>(CODE_FIELDS.get(op))) + ")");
                }
            }
        } catch (RuntimeException e) {
            return reject("code", e);
        }
        dev.jharness.lsp.CodeEdits.Edit edit;
        try {
            if (op.equals("actions")) {
                FilePolicy.Target t = codeTarget(a, false);
                int line = codeInt(a, "line", true);
                Integer column = codeOptInt(a, "column");
                Integer endLine = codeOptInt(a, "endLine");
                Integer endColumn = codeOptInt(a, "endColumn");
                String only = optText(a, "only");
                return call(
                        "code",
                        Operation.Kind.READ,
                        "list code actions for " + t.display() + ":" + line,
                        Json.object().put("path", t.display()),
                        () -> Json.write(s.code().actions(t.path(), line, column, endLine, endColumn, only)));
            }
            switch (op) {
                case "rename" -> {
                    FilePolicy.Target t = codeTarget(a, true);
                    String newName = optText(a, "newName");
                    String symbol = optText(a, "symbol");
                    Integer line = codeOptInt(a, "line");
                    Integer column = codeOptInt(a, "column");
                    if (symbol != null && (line != null || column != null)) {
                        throw new IllegalArgumentException("rename takes symbol or line and column, not both");
                    }
                    edit = s.code().rename(t.path(), line, column, symbol, newName, this::uses);
                }
                case "organizeImports" ->
                    edit = s.code().organizeImports(codeTarget(a, true).path());
                default -> {
                    String id = optText(a, "id");
                    if (id == null) {
                        throw new IllegalArgumentException(
                                "apply needs the id of an action api.code({op: \"actions\", …}) listed");
                    }
                    edit = s.code().action(id);
                }
            }
        } catch (dev.jharness.lsp.WorkspaceEdits.Refused r) {
            codeRefused(op, r.server(), "edit", r.getMessage());
            return reject(
                    "code", new IllegalArgumentException("refused the language server's edit: " + r.getMessage()));
        } catch (dev.jharness.lsp.CodeEdits.Failed e) {
            return reject("code", new IllegalArgumentException(e.getMessage()));
        } catch (RuntimeException e) {
            return reject("code", e);
        }
        return applyCode(edit);
    }

    /** The file a request names: one the agent could write (rename, organize imports) or read (actions), never in a mount. */
    private FilePolicy.Target codeTarget(ObjectNode a, boolean write) {
        String path = optText(a, "path");
        if (path == null) {
            throw new IllegalArgumentException("api.code needs a path");
        }
        FilePolicy.Target t = write ? s.files().write(path) : s.files().read(path);
        if (t.mounted()) {
            throw new IllegalArgumentException(
                    path + " is in a mounted folder; language servers work on workspace files");
        }
        touch(t, false);
        return t;
    }

    /** Folders of installed packages: a rename opens nothing in them. */
    private static final Set<String> PACKAGE_FOLDERS =
            Set.of("node_modules", "bower_components", "site-packages", "dist-packages");
    /** Folders that often hold a build's output, and sometimes sources: searched after the others. */
    private static final Set<String> OUTPUT_FOLDERS = Set.of("target", "build", "dist", "out");

    /**
     * Spec 225: the workspace files that hold a name a rename changes, by {@code api.grep}'s search. Outside a git
     * repository, or without {@code rg}, that search doesn't leave out ignored folders, whose many files come before
     * {@code src}: so the project's likely sources are searched for first, on their own.
     */
    private dev.jharness.lsp.CodeEdits.Uses uses(String word) {
        String pattern = "(?:^|[^\\w$])" + word.replace("$", "\\$") + "(?:$|[^\\w$])";
        int max = dev.jharness.process.Search.MAX;
        Set<String> skipped = new java.util.HashSet<>(PACKAGE_FOLDERS);
        skipped.addAll(OUTPUT_FOLDERS);
        Set<Path> project = matched(s.search().grepOutside(pattern, skipped, max));
        ObjectNode all = s.search().grep(pattern, s.workspace().root(), null, false, max, false);
        Set<Path> others = new java.util.LinkedHashSet<>();
        for (Path p : matched(all)) {
            boolean installed = false;
            for (Path name : s.workspace().root().relativize(p)) {
                installed |= PACKAGE_FOLDERS.contains(name.toString());
            }
            (installed ? others : project).add(p);
        }
        return new dev.jharness.lsp.CodeEdits.Uses(
                List.copyOf(project),
                List.copyOf(others),
                !all.path("truncated").asBoolean(),
                java.util.stream.StreamSupport.stream(all.path("unsearched").spliterator(), false)
                        .map(p -> s.workspace().root().resolve(p.asText()))
                        .toList());
    }

    private Set<Path> matched(ObjectNode found) {
        Set<Path> out = new java.util.LinkedHashSet<>();
        found.path("matches")
                .forEach(
                        m -> out.add(s.workspace().root().resolve(m.path("path").asText())));
        return out;
    }

    private static int codeInt(ObjectNode a, String f, boolean required) {
        Integer v = codeOptInt(a, f);
        if (v == null && required) {
            throw new IllegalArgumentException("api.code needs " + f + " (from 1)");
        }
        return v == null ? 0 : v;
    }

    private static Integer codeOptInt(ObjectNode a, String f) {
        JsonNode n = a.get(f);
        if (n == null || n.isNull()) {
            return null;
        }
        if (!n.canConvertToInt() || !n.isIntegralNumber() || n.asInt() < 1) {
            throw new IllegalArgumentException("\"" + f + "\" must be a whole number from 1");
        }
        return n.asInt();
    }

    private void codeRefused(String op, String server, String via, String reason) {
        s.bus()
                .publish(
                        s.origin().get(),
                        "code.refused",
                        Json.object()
                                .put("op", op)
                                .put("server", server == null ? "" : server)
                                .put("via", via)
                                .put("reason", reason));
    }

    /**
     * Every file of a plan checked as {@code api.editFile} and {@code api.moveFile} check theirs: in the workspace, not
     * through a link, not denied, not under {@code .jharness/}, not in a mount, small enough for {@code /undo}.
     */
    private List<Checked> checkPlan(dev.jharness.lsp.WorkspaceEdits.Plan plan) {
        List<Checked> out = new java.util.ArrayList<>();
        java.util.Map<Path, String> rels = new java.util.HashMap<>();
        for (var c : plan.changes()) {
            // The server chose the file, not the agent.
            if (s.files().hidden(c.path()) || c.movedFrom() != null && s.files().hidden(c.movedFrom())) {
                throw new Workspace.PathException(
                        "the edit changes " + dev.jharness.lsp.WorkspaceEdits.HIDDEN + "; api.code doesn't apply that");
            }
            FilePolicy.Target t = c.after() == null
                    ? s.files().delete(c.path().toString())
                    : s.files().write(c.path().toString());
            if (t.mounted() || !t.path().equals(c.path())) {
                throw new Workspace.PathException(
                        c.path() + " goes through a link; api.code edits only plain workspace paths");
            }
            if (c.before() != null && c.before().getBytes(StandardCharsets.UTF_8).length > Checkpoints.MAX_BYTES) {
                throw new IllegalArgumentException(t.display() + " is larger than " + Checkpoints.MAX_BYTES
                        + " bytes, so that undo couldn't bring it back");
            }
            if (c.after() != null && c.after().getBytes(StandardCharsets.UTF_8).length > MAX_WRITE_BYTES) {
                throw new IllegalArgumentException(
                        "the edit makes " + t.display() + " larger than " + MAX_WRITE_BYTES + " bytes");
            }
            rels.put(c.path(), t.display());
        }
        for (var c : plan.changes()) {
            out.add(new Checked(
                    c,
                    rels.get(c.path()),
                    c.movedFrom() == null
                            ? null
                            : rels.getOrDefault(c.movedFrom(), c.movedFrom().toString())));
        }
        return out;
    }

    /** Asks for and applies the edit's plan, then runs its command; one result for both. */
    private String applyCode(dev.jharness.lsp.CodeEdits.Edit e) {
        List<Checked> checked;
        try {
            checked = checkPlan(e.plan());
        } catch (RuntimeException x) {
            codeRefused(e.op(), e.server(), "edit", message(x));
            return reject("code", new IllegalArgumentException("refused the language server's edit: " + message(x)));
        }
        ObjectNode result =
                Json.object().put("op", e.op()).put("server", e.server()).put("title", e.title());
        if (checked.isEmpty() && e.commandName() == null) {
            result.putArray("files");
            result.put("edits", 0).put("message", "nothing to change");
            if (e.note() != null) {
                result.put("note", e.note());
            }
            return call("code", Operation.Kind.READ, e.title() + ": nothing to change", Json.object(), () -> {
                if (!e.unchanged().isEmpty()) {
                    codeApplied(e, List.of());
                }
                return Json.write(result);
            });
        }
        if (!checked.isEmpty()) {
            String r = call("code", Operation.Kind.WRITE, codeSummary(e, checked), codeDetail(checked), () -> {
                writePlan(e, checked);
                ObjectNode done = codeResult(result.deepCopy(), checked);
                if (e.note() != null) {
                    done.put("note", e.note());
                }
                return Json.write(done);
            });
            JsonNode v = Json.parse(r);
            if (!v.has("value") || e.commandName() == null) {
                return r;
            }
            result.setAll((ObjectNode) Json.parse(v.get("value").asText()));
        } else {
            result.putArray("files");
            result.put("edits", 0);
        }
        String c = call(
                "code",
                Operation.Kind.BUILD,
                "run " + e.server() + "'s command " + e.commandName() + " (" + e.commandTitle() + ")",
                Json.object()
                        .put("op", "lsp " + e.server() + " " + e.commandName())
                        .put("server", e.server())
                        .put("command", e.commandName()),
                () -> {
                    ObjectNode cmd = runCode(e);
                    result.set("command", cmd);
                    return Json.write(result);
                });
        JsonNode cv = Json.parse(c);
        if (cv.has("error") && !checked.isEmpty()) {
            return error(cv.get("error").asText() + " (the action's edit of " + checked.size() + " file"
                    + (checked.size() == 1 ? "" : "s") + " was applied before its command)");
        }
        return c;
    }

    /** Runs the edit's command; each edit the server sends meanwhile is planned, checked, asked and applied like any other. */
    private ObjectNode runCode(dev.jharness.lsp.CodeEdits.Edit e) throws Exception {
        long t0 = System.nanoTime();
        int[] edits = {0};
        ObjectNode ev = Json.object()
                .put("server", e.server())
                .put("command", e.commandName())
                .put("title", e.commandTitle());
        dev.jharness.lsp.CodeEdits.CommandResult r;
        try {
            r = s.code().runCommand(e, we -> serverEdit(e, we, edits));
        } catch (dev.jharness.lsp.CodeEdits.Failed x) {
            // The edits it sent and the user allowed were written; say so, here and in the event.
            s.bus()
                    .publish(
                            s.origin().get(),
                            "code.command",
                            ev.put("applyEdits", edits[0])
                                    .put("outcome", "failed")
                                    .put("error", x.getMessage())
                                    .put("durationMs", (System.nanoTime() - t0) / 1_000_000));
            throw new IllegalArgumentException(x.getMessage()
                    + (edits[0] == 0
                            ? "; none of its edits were applied"
                            : "; " + edits[0] + (edits[0] == 1 ? " edit" : " edits")
                                    + " it sent before were applied (/undo brings them back)"));
        }
        s.bus()
                .publish(
                        s.origin().get(),
                        "code.command",
                        ev.put("applyEdits", r.applyEdits())
                                .put("outcome", "ok")
                                .put("durationMs", (System.nanoTime() - t0) / 1_000_000));
        return Json.object()
                .put("name", e.commandName())
                .put("title", e.commandTitle())
                .put("edits", edits[0]);
    }

    /** A {@code workspace/applyEdit} during a command: the same checks and a question of its own; the answer for the server. */
    private JsonNode serverEdit(dev.jharness.lsp.CodeEdits.Edit e, JsonNode workspaceEdit, int[] applied) {
        List<Checked> checked;
        try {
            checked = checkPlan(s.code().plan(e, workspaceEdit));
        } catch (dev.jharness.lsp.WorkspaceEdits.Refused | RuntimeException x) {
            String why = x instanceof RuntimeException re ? message(re) : x.getMessage();
            codeRefused("applyEdit", e.server(), "applyEdit", why);
            return Json.object().put("applied", false).put("failureReason", why);
        }
        if (checked.isEmpty()) {
            return Json.object().put("applied", true);
        }
        String r = call(
                "code",
                Operation.Kind.WRITE,
                "apply " + e.server() + "'s edit from its command " + e.commandName() + ": " + filesShort(checked),
                codeDetail(checked),
                () -> {
                    writePlan(e, checked);
                    return "applied";
                });
        JsonNode v = Json.parse(r);
        if (v.has("error")) {
            return Json.object()
                    .put("applied", false)
                    .put("failureReason", v.get("error").asText());
        }
        applied[0]++;
        return Json.object().put("applied", true);
    }

    private static String filesShort(List<Checked> checked) {
        List<String> shown = checked.stream()
                .filter(c -> c.change().after() != null)
                .map(Checked::rel)
                .toList();
        int edits = checked.stream().mapToInt(c -> c.change().edits()).sum();
        String names = String.join(", ", shown.stream().limit(3).toList()) + (shown.size() > 3 ? ", …" : "");
        return shown.size() + (shown.size() == 1 ? " file" : " files") + ", " + edits
                + (edits == 1 ? " edit" : " edits") + " (" + names + ")";
    }

    private static String codeSummary(dev.jharness.lsp.CodeEdits.Edit e, List<Checked> checked) {
        return e.title() + " by " + e.server() + ": " + filesShort(checked);
    }

    /**
     * The question's detail: one file's {@code path} (saved rules and accept-edits as for editFile), else every path in
     * {@code paths}; each rename in {@code moves} as {@code {from, to}} (the action reviewer's rule checks and hooks see a
     * rename's old name as a delete, as for moveFile); the diff.
     */
    private static ObjectNode codeDetail(List<Checked> checked) {
        ObjectNode d = Json.object();
        if (checked.size() == 1) {
            d.put("path", checked.getFirst().rel());
        } else {
            var paths = d.putArray("paths");
            checked.forEach(c -> paths.add(c.rel()));
        }
        if (checked.stream().anyMatch(c -> c.movedFrom() != null)) {
            var moves = d.putArray("moves");
            checked.stream()
                    .filter(c -> c.movedFrom() != null)
                    .forEach(c -> moves.addObject().put("from", c.movedFrom()).put("to", c.rel()));
        }
        StringBuilder diff = new StringBuilder();
        for (Checked c : checked) {
            if (c.change().after() == null) {
                continue;
            }
            String before = c.change().before();
            if (c.movedFrom() != null) {
                diff.append("renamed ")
                        .append(c.movedFrom())
                        .append(" to ")
                        .append(c.rel())
                        .append('\n');
                before = checked.stream()
                        .filter(o -> o.change().path().equals(c.change().movedFrom()))
                        .map(o -> o.change().before())
                        .findFirst()
                        .orElse(null);
            }
            diff.append(Diffs.unified(c.rel(), before, c.change().after()));
        }
        d.put("diff", diff.toString());
        return d;
    }

    private static ObjectNode codeResult(ObjectNode result, List<Checked> checked) {
        var files = result.putArray("files");
        int edits = 0;
        for (Checked c : checked) {
            if (c.change().after() == null) {
                continue;
            }
            ObjectNode f = files.addObject()
                    .put("path", c.rel())
                    .put("edits", c.change().edits());
            if (c.change().created()) {
                f.put("created", true);
            }
            if (c.movedFrom() != null) {
                f.put("movedFrom", c.movedFrom());
            }
            edits += c.change().edits();
        }
        result.put("edits", edits);
        return result;
    }

    /**
     * Why a file of a checked plan may not be written now, or null: the checks of {@link #checkPlan} again, on the path as
     * it is now, and its text must be what the plan was made from.
     */
    private String recheck(Checked c) {
        Path p = c.change().path();
        try {
            FilePolicy.Target t = c.change().after() == null
                    ? s.files().delete(p.toString())
                    : s.files().write(p.toString());
            if (t.mounted() || !t.path().equals(p)) {
                return c.rel() + " goes through a link now; nothing was written";
            }
            if (!plainPath(s.workspace().root(), p)) {
                return c.rel() + " goes through a link now; nothing was written";
            }
        } catch (RuntimeException x) {
            return c.rel() + " can't be written now (" + message(x) + "); nothing was written";
        }
        String now;
        try {
            now = dev.jharness.lsp.WorkspaceEdits.read(s.workspace().root(), p, Long.MAX_VALUE);
        } catch (dev.jharness.lsp.WorkspaceEdits.Refused r) {
            now = "\0" + r.getMessage();
        }
        if (!java.util.Objects.equals(now, c.change().before())) {
            return c.rel() + " changed while the edit waited; nothing was written; ask the server again";
        }
        return null;
    }

    /** Whether no folder between the root and the file is a link, and the nearest existing one is where the path says. */
    private static boolean plainPath(Path root, Path file) {
        Path parent = file.getParent();
        if (parent == null || !parent.startsWith(root)) {
            return false;
        }
        Path existing = root;
        Path d = root;
        for (Path part : root.relativize(parent)) {
            d = d.resolve(part);
            if (Files.isSymbolicLink(d)) {
                return false;
            }
            if (!Files.exists(d, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                break;
            }
            existing = d;
        }
        try {
            return existing.toRealPath().equals(existing);
        } catch (IOException x) {
            return false;
        }
    }

    /** Puts every touched file back as it was before the plan, then records it in the checkpoint; returns those it couldn't. */
    private List<String> putBack(
            Path root,
            List<Checked> touched,
            java.util.Map<Path, java.util.Set<java.nio.file.attribute.PosixFilePermission>> perms) {
        List<String> left = new java.util.ArrayList<>();
        for (Checked c : touched.reversed()) {
            Path p = c.change().path();
            try {
                String before = c.change().before();
                if (before == null) {
                    if (PlainFiles.exists(p)) {
                        PlainFiles.delete(root, p);
                    }
                } else {
                    PlainFiles.write(
                            root, p, before.getBytes(StandardCharsets.UTF_8), !PlainFiles.exists(p), perms.get(p));
                }
            } catch (IOException | RuntimeException x) {
                left.add(c.rel());
                continue;
            }
            try {
                if (s.checkpoints() != null) {
                    s.checkpoints().afterChange(turn(), p);
                }
            } catch (RuntimeException x) {
                // The file is back; only the checkpoint's record of it is old, and /undo then asks before restoring it.
            }
        }
        return left;
    }

    /**
     * Writes a checked plan, all or none. Right before writing, every file is checked again as {@link #checkPlan} did
     * ({@code FilePolicy}, a plain path through no link, the nearest existing folder where the path says) and
     * must still hold the text the plan was made from. Each file is then written or removed through checkpoints by
     * {@link PlainFiles}, which follows no link and changes a file whole or not at all; a failure puts back every file the
     * plan changed, a later failure (its checkpoint record) the file itself too, and records what is left, so
     * {@code /undo} stays consistent. A file it didn't change is never touched again. Then
     * {@code file.changed} for each, the server gets the new text, and {@code code.applied}.
     */
    private void writePlan(dev.jharness.lsp.CodeEdits.Edit e, List<Checked> checked) throws IOException {
        for (Checked c : checked) {
            String why = recheck(c);
            if (why != null) {
                codeRefused(e.op(), e.server(), "edit", why);
                throw new IllegalArgumentException(why);
            }
        }
        Path root = s.workspace().root();
        List<Checked> touched = new java.util.ArrayList<>();
        // Spec 227: a renamed file keeps its permission bits, and one put back after a failure gets its own again.
        java.util.Map<Path, java.util.Set<java.nio.file.attribute.PosixFilePermission>> perms =
                new java.util.HashMap<>();
        try {
            for (Checked c : checked) {
                if (c.change().before() != null) {
                    PlainFiles.Kept k = PlainFiles.keep(root, c.change().path());
                    if (k != null) {
                        perms.put(c.change().path(), k.perms());
                    }
                }
            }
            for (Checked c : checked) {
                Path p = c.change().path();
                boolean saved = s.checkpoints() != null && s.checkpoints().beforeChange(turn(), p, c.rel());
                // A PlainFiles write or delete either happens whole or leaves the file as it was (also when someone
                // else created it meanwhile), so only files it changed are put back: never one this edit didn't write.
                try {
                    if (c.change().after() == null) {
                        PlainFiles.delete(root, p);
                    } else {
                        PlainFiles.write(
                                root,
                                p,
                                c.change().after().getBytes(StandardCharsets.UTF_8),
                                c.change().before() == null,
                                c.movedFrom() == null
                                        ? null
                                        : perms.get(c.change().movedFrom()));
                    }
                } catch (IOException | RuntimeException x) {
                    if (saved) {
                        s.checkpoints().forget(turn(), p);
                    }
                    throw x;
                }
                touched.add(c);
                if (s.checkpoints() != null) {
                    s.checkpoints().afterChange(turn(), p);
                }
            }
        } catch (IOException | RuntimeException x) {
            List<String> left = putBack(root, touched, perms);
            // A renamed file of which neither name could be put back stays moved; when only the new file couldn't be
            // removed, both hold the text.
            java.util.Map<Boolean, List<Checked>> stuck = checked.stream()
                    .filter(c -> c.movedFrom() != null && left.contains(c.rel()))
                    .collect(java.util.stream.Collectors.partitioningBy(c -> left.contains(c.movedFrom())));
            if (s.checkpoints() != null) {
                s.checkpoints().moved(turn(), moves(stuck.get(true)));
                s.checkpoints().copied(turn(), moves(stuck.get(false)));
            }
            String why =
                    x instanceof PlainFiles.NotPlain ? "refused: " + x.getMessage() : String.valueOf(x.getMessage());
            if (x instanceof PlainFiles.NotPlain) {
                codeRefused(e.op(), e.server(), "edit", x.getMessage());
            }
            throw new IOException(
                    "couldn't write the edit (" + why + "); "
                            + (left.isEmpty()
                                    ? "the files it touched were put back"
                                    : "these couldn't be put back: " + String.join(", ", left)
                                            + "; /undo has their checkpoints"),
                    x);
        }
        if (s.checkpoints() != null) {
            s.checkpoints().moved(turn(), moves(checked));
        }
        for (Checked c : checked) {
            if (c.change().after() != null) {
                s.bus()
                        .publish(
                                s.origin().get(),
                                "file.changed",
                                Json.object()
                                        .put("path", c.rel())
                                        .put(
                                                "diff",
                                                Diffs.unified(
                                                        c.rel(),
                                                        c.movedFrom() != null
                                                                ? null
                                                                : c.change().before(),
                                                        c.change().after())));
            }
        }
        for (Checked c : checked) {
            if (c.change().after() == null) {
                String to = checked.stream()
                        .filter(o -> c.change().path().equals(o.change().movedFrom()))
                        .map(Checked::rel)
                        .findFirst()
                        .orElse(null);
                ObjectNode ev =
                        Json.object().put("path", c.rel()).put("diff", "").put("deleted", true);
                if (to != null) {
                    ev.put("movedTo", to);
                }
                s.bus().publish(s.origin().get(), "file.changed", ev);
            }
        }
        s.code()
                .applied(
                        e,
                        new dev.jharness.lsp.WorkspaceEdits.Plan(
                                checked.stream().map(Checked::change).toList(), 0));
        codeApplied(e, checked);
    }

    /** The files an edit renamed, old name to new. */
    private static java.util.Map<Path, Path> moves(List<Checked> changes) {
        java.util.Map<Path, Path> moves = new java.util.HashMap<>();
        changes.stream()
                .filter(c -> c.movedFrom() != null)
                .forEach(c -> moves.put(c.change().movedFrom(), c.change().path()));
        return moves;
    }

    private void codeApplied(dev.jharness.lsp.CodeEdits.Edit e, List<Checked> checked) {
        ObjectNode ev = Json.object()
                .put("op", e.op())
                .put("server", e.server())
                .put("title", e.title())
                .put("files", (int)
                        checked.stream().filter(c -> c.change().after() != null).count())
                .put("edits", checked.stream().mapToInt(c -> c.change().edits()).sum());
        var paths = ev.putArray("paths");
        checked.stream().filter(c -> c.change().after() != null).limit(20).forEach(c -> paths.add(c.rel()));
        if (e.commandName() != null) {
            ev.put("command", e.commandName());
        }
        if (!e.unchanged().isEmpty()) {
            ev.put("unchanged", e.unchanged().size());
        }
        s.bus().publish(s.origin().get(), "code.applied", ev);
    }

    @HostAccess.Export
    public String mcp(String json) {
        ObjectNode a;
        try {
            if (s.mcp() == null || !s.mcp().any()) {
                throw new IllegalArgumentException(
                        "no MCP servers are set up (add them to \"mcp\" in ~/.jharness/settings.json)");
            }
            a = args(json);
            for (var it = a.fieldNames(); it.hasNext(); ) {
                String f = it.next();
                if (!java.util.Set.of("server", "tool", "input", "timeoutMs", "list")
                        .contains(f)) {
                    throw new IllegalArgumentException(
                            "api.mcp does not take \"" + f + "\" (takes: input, list, server, timeoutMs, tool)");
                }
            }
        } catch (RuntimeException e) {
            return reject("mcp", e);
        }
        String server = optText(a, "server");
        String tool = optText(a, "tool");
        if (a.path("list").asBoolean(false) || tool == null) {
            if (tool == null && !a.path("list").asBoolean(false)) {
                return reject(
                        "mcp",
                        new IllegalArgumentException("api.mcp needs a \"tool\", or {list: true} to see the tools"));
            }
            try {
                s.mcp().list(server);
            } catch (RuntimeException e) {
                return reject("mcp", e);
            }
            return call(
                    "mcp",
                    Operation.Kind.READ,
                    "list MCP tools" + (server == null ? "" : " of " + server),
                    Json.object(),
                    () -> Json.write(s.mcp().list(server)));
        }
        java.time.Duration timeout;
        JsonNode input = a.get("input");
        try {
            if (server == null) {
                throw new IllegalArgumentException("api.mcp needs a \"server\"");
            }
            if (input != null && !input.isNull() && !input.isObject()) {
                throw new IllegalArgumentException("\"input\" must be an object of the tool's arguments");
            }
            s.mcp().check(server, tool);
            timeout = a.has("timeoutMs") ? java.time.Duration.ofMillis(timeoutMs(a)) : null;
        } catch (RuntimeException e) {
            return reject("mcp", e);
        }
        String shown = input == null || input.isNull() ? "" : Json.write(input);
        String summary = "mcp " + server + "/" + tool
                + (shown.isEmpty() || shown.equals("{}")
                        ? ""
                        : " " + (shown.length() > 80 ? shown.substring(0, 80) + "…" : shown));
        ObjectNode detail =
                Json.object().put("server", server).put("tool", tool).put("op", server + "/" + tool);
        detail.set("input", input == null ? Json.object() : input);
        return call(
                "mcp",
                Operation.Kind.MCP,
                summary,
                detail,
                () -> agentCall(() -> Json.write(s.mcp().call(server, tool, input, timeout))));
    }

    private static long timeoutMs(ObjectNode a) {
        JsonNode t = a.get("timeoutMs");
        if (!t.isIntegralNumber() || t.asLong() < 1 || t.asLong() > 600_000) {
            throw new IllegalArgumentException("\"timeoutMs\" must be a whole number from 1 to 600000");
        }
        return t.asLong();
    }

    /** {@code api.todos(list?)} (spec 036): sets or reads this agent's todo list. */
    @HostAccess.Export
    public String todos(String json) {
        if (s.planning() == null) {
            return reject("todos", new IllegalArgumentException("todos is not available in this session"));
        }
        String agent = s.origin().get().agent();
        return call(
                "todos",
                Operation.Kind.SESSION,
                json == null ? "read the todo list" : "update the todo list",
                Json.object(),
                () -> s.planning().todos(agent, json));
    }

    /** {@code api.mode()} (spec 069): the permission mode this agent's calls are decided in. */
    @HostAccess.Export
    public String mode() {
        if (s.planning() == null) {
            return reject("mode", new IllegalArgumentException("mode is not available in this session"));
        }
        String agent = s.origin().get().agent();
        return call(
                "mode",
                Operation.Kind.READ,
                "read the permission mode",
                Json.object(),
                () -> s.planning().mode(agent));
    }

    /** {@code api.commands()} (spec 069): the slash commands. */
    @HostAccess.Export
    public String commands() {
        if (s.planning() == null) {
            return reject("commands", new IllegalArgumentException("commands is not available in this session"));
        }
        return call(
                "commands",
                Operation.Kind.READ,
                "list slash commands",
                Json.object(),
                () -> s.planning().commands());
    }

    /** {@code api.saveCommand(request)} (spec 069): always asks, showing the whole file. */
    @HostAccess.Export
    public String saveCommand(String json) {
        return changeCommand("saveCommand", json, false);
    }

    /** {@code api.deleteCommand(request)} (spec 069): always asks. */
    @HostAccess.Export
    public String deleteCommand(String json) {
        return changeCommand("deleteCommand", json, true);
    }

    private String changeCommand(String api, String json, boolean delete) {
        if (s.planning() == null) {
            return reject(api, new IllegalArgumentException(api + " is not available in this session"));
        }
        String refused = precheck(api);
        if (refused != null) {
            return refused;
        }
        ObjectNode change;
        try {
            // A JS command is loaded once to check it, which may take a moment; outside this run's clock. Its calls
            // while it
            // loads go through this caller's gate.
            change = outsideRunClock(() -> s.planning().commandChange(json, delete, s.gate()));
        } catch (RuntimeException e) {
            return reject(api, e);
        }
        String summary = change.remove("summary").asText();
        return call(
                api,
                Operation.Kind.CONFIG,
                summary,
                change,
                () -> s.planning().applyCommandChange(json, delete, s.gate(), change));
    }

    /** {@code api.requestMount(request)} (spec 082): asks the user to make a folder readable, always. */
    @HostAccess.Export
    public String requestMount(String json) {
        if (s.planning() == null) {
            return reject(
                    "requestMount", new IllegalArgumentException("requestMount is not available in this session"));
        }
        ObjectNode change;
        try {
            change = s.planning().mountRequest(json);
        } catch (RuntimeException e) {
            return reject("requestMount", e);
        }
        String summary = change.remove("summary").asText();
        return call(
                "requestMount",
                Operation.Kind.CONFIG,
                summary,
                change,
                () -> s.planning().applyMount(json, change));
    }

    /** {@code api.customAgents()} (spec 080). */
    @HostAccess.Export
    public String customAgents() {
        if (s.planning() == null) {
            return reject(
                    "customAgents", new IllegalArgumentException("customAgents is not available in this session"));
        }
        return call(
                "customAgents",
                Operation.Kind.READ,
                "list custom agents",
                Json.object(),
                () -> s.planning().customAgents());
    }

    /** {@code api.saveAgent(request)} (spec 080): always asks, showing the agent's files. */
    @HostAccess.Export
    public String saveAgent(String json) {
        return changeAgent("saveAgent", json, false);
    }

    /** {@code api.deleteAgent(request)} (spec 080): always asks. */
    @HostAccess.Export
    public String deleteAgent(String json) {
        return changeAgent("deleteAgent", json, true);
    }

    private String changeAgent(String api, String json, boolean delete) {
        if (s.planning() == null) {
            return reject(api, new IllegalArgumentException(api + " is not available in this session"));
        }
        String refused = precheck(api);
        if (refused != null) {
            return refused;
        }
        String caller = s.origin().get().agent();
        ObjectNode change;
        try {
            change = s.planning().agentChange(json, delete, caller);
        } catch (RuntimeException e) {
            return reject(api, e);
        }
        String summary = change.remove("summary").asText();
        return call(
                api,
                Operation.Kind.CONFIG,
                summary,
                change,
                () -> s.planning().applyAgentChange(json, delete, caller, change));
    }

    /** {@code api.messageAgent(request)} (spec 080): a follow-up for an idle subagent, in its own conversation. */
    @HostAccess.Export
    public String messageAgent(String json) {
        ObjectNode a;
        String summary;
        try {
            if (s.subagents() == null) {
                throw new IllegalArgumentException(
                        "messageAgent is not available here (a subagent can't message other agents)");
            }
            a = args(json);
            String name = optText(a, "agent");
            String message = optText(a, "message");
            if (name == null || name.isBlank()) {
                throw new IllegalArgumentException("messageAgent needs an \"agent\", such as sub-2 from api.agents()");
            }
            String m = message == null ? "" : message.strip().replaceAll("\\s+", " ");
            summary = "message " + name + ": " + (m.length() > 80 ? m.substring(0, 80) + "…" : m);
        } catch (RuntimeException e) {
            return reject("messageAgent", e);
        }
        return call(
                "messageAgent",
                Operation.Kind.AGENT,
                summary,
                Json.object().put("agent", a.path("agent").asText()),
                () -> {
                    try {
                        return outsideRunClock(() -> {
                            try {
                                return s.subagents().message(a);
                            } catch (RuntimeException e) {
                                throw e;
                            } catch (Exception e) {
                                throw new IllegalStateException(e);
                            }
                        });
                    } catch (IllegalStateException e) {
                        throw e.getCause() instanceof Exception x ? x : e;
                    }
                });
    }

    @HostAccess.Export
    public String functions() {
        if (s.planning() == null) {
            return reject("functions", new IllegalArgumentException("functions is not available in this session"));
        }
        return call(
                "functions",
                Operation.Kind.READ,
                "list functions",
                Json.object(),
                () -> s.planning().functions());
    }

    /** {@code api.saveFunction(request)} (spec 079): a project function is decided like a write; a user one always asks. */
    @HostAccess.Export
    public String saveFunction(String json) {
        return changeFunction("saveFunction", json, false);
    }

    /** {@code api.deleteFunction(request)} (spec 079): as {@link #saveFunction}. */
    @HostAccess.Export
    public String deleteFunction(String json) {
        return changeFunction("deleteFunction", json, true);
    }

    private String changeFunction(String api, String json, boolean delete) {
        if (s.planning() == null) {
            return reject(api, new IllegalArgumentException(api + " is not available in this session"));
        }
        String refused = precheck(api);
        if (refused != null) {
            return refused;
        }
        ObjectNode change;
        try {
            // The code is loaded once to check it; outside this run's clock. Its calls while it loads go through this
            // caller's gate.
            change = outsideRunClock(() -> s.planning().functionChange(json, delete, s.gate()));
        } catch (RuntimeException e) {
            return reject(api, e);
        }
        String summary = change.remove("summary").asText();
        boolean user = change.remove("user").asBoolean();
        return call(
                api,
                user ? Operation.Kind.CONFIG : Operation.Kind.WRITE,
                summary,
                change,
                () -> s.planning().applyFunctionChange(json, delete, s.gate(), change));
    }

    /** {@code api.skills()} (spec 122): every skill, and folders that didn't load. */
    @HostAccess.Export
    public String skills() {
        if (s.planning() == null) {
            return reject("skills", new IllegalArgumentException("skills is not available in this session"));
        }
        return call(
                "skills",
                Operation.Kind.READ,
                "list skills",
                Json.object(),
                () -> s.planning().skills());
    }

    /** {@code api.skill(name, {file})} (spec 122): a skill's instructions and files, or one of its files; a read. */
    @HostAccess.Export
    public String skill(String name, String json) {
        String n;
        String file;
        try {
            if (s.planning() == null) {
                throw new IllegalArgumentException("skill is not available in this session");
            }
            n = name == null ? "" : name.strip();
            if (n.isEmpty()) {
                throw new IllegalArgumentException("skill needs a skill's name, such as api.skill(\"release-notes\")");
            }
            ObjectNode o = args(json);
            for (var it = o.fieldNames(); it.hasNext(); ) {
                String k = it.next();
                if (!k.equals("file")) {
                    throw new IllegalArgumentException("unknown field \"" + k + "\"; expected file");
                }
            }
            file = optText(o, "file");
        } catch (RuntimeException e) {
            return reject("skill", e);
        }
        String agent = s.origin().get().agent();
        return call(
                "skill",
                Operation.Kind.READ,
                file == null ? "read the skill " + n : "read " + file + " of the skill " + n,
                Json.object().put("name", n).put("file", file),
                () -> s.planning().skill(agent, n, file));
    }

    /** {@code api.saveSkill(request)} (spec 122): always asks, showing the whole skill. */
    @HostAccess.Export
    public String saveSkill(String json) {
        if (s.planning() == null) {
            return reject("saveSkill", new IllegalArgumentException("saveSkill is not available in this session"));
        }
        String refused = precheck("saveSkill");
        if (refused != null) {
            return refused;
        }
        ObjectNode change;
        try {
            change = s.planning().skillChange(json);
        } catch (RuntimeException e) {
            return reject("saveSkill", e);
        }
        String summary = change.remove("summary").asText();
        return call(
                "saveSkill",
                Operation.Kind.CONFIG,
                summary,
                change,
                () -> s.planning().applySkillChange(json, change));
    }

    /** {@code api.proposePlan(text)} (spec 036): in plan mode, asks the user to approve the plan. */
    @HostAccess.Export
    public String proposePlan(String text) {
        if (s.planning() == null) {
            return reject(
                    "proposePlan",
                    new IllegalArgumentException("proposePlan is not available here (only the main agent plans)"));
        }
        if (text == null || text.isBlank()) {
            return reject("proposePlan", new IllegalArgumentException("proposePlan needs the plan as text"));
        }
        String agent = s.origin().get().agent();
        return call(
                "proposePlan",
                Operation.Kind.SESSION,
                "propose a plan",
                Json.object(),
                () -> outsideRunClock(() -> s.planning().proposePlan(agent, text)));
    }

    @HostAccess.Export
    public String emit(String json) {
        return call("emit", Operation.Kind.EMIT, "emit event", Json.object(), () -> {
            dev.jharness.events.Origin o = s.origin().get();
            // Spec 128 (D-167): a plugin emits only its own plugin.NAME.* events.
            return o.agent().startsWith("plugin-")
                    ? s.bus()
                            .publishPlugin(o, o.agent().substring("plugin-".length()), json)
                            .id()
                    : s.bus().publishGuest(o, json).id();
        });
    }
}
