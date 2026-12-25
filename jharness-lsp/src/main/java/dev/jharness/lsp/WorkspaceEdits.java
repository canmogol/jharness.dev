package dev.jharness.lsp;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.LanguageServerSettings;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;

/**
 * Spec 180 (D-229): turns a server's {@code WorkspaceEdit} into a plan, every file's text before and after, without
 * touching a file. The host applies the plan; a server never writes through it. Refused whole, with a reason, when it
 * names a URI that isn't a file in the workspace, deletes a file, touches a folder, would overwrite a file, was made for
 * another version or text than the server has from the host, has ranges outside the text or overlapping, edits a file
 * that isn't UTF-8 text, goes over the server's {@code editFiles}, {@code editCount} or {@code editBytes}, or takes longer
 * than its deadline to plan.
 */
public final class WorkspaceEdits {

    private WorkspaceEdits() {}

    /** An edit the host won't apply, and why. */
    public static final class Refused extends Exception {
        private static final long serialVersionUID = 1L;
        private final String server;

        public Refused(String message) {
            this(message, null);
        }

        public Refused(String message, String server) {
            super(message);
            this.server = server;
        }

        /** The server whose edit it was, when known. */
        public String server() {
            return server;
        }
    }

    /**
     * One file the edit touches.
     *
     * @param before its text before, null when it didn't exist
     * @param after its text after, null when the edit renamed it away
     * @param edits text edits applied to it
     * @param movedFrom the file it was renamed from, or null
     */
    public record FileChange(Path path, String before, String after, int edits, Path movedFrom) {
        public boolean created() {
            return before == null && movedFrom == null;
        }
    }

    /** What applying the edit does, file by file in the order the edit first names them. */
    public record Plan(List<FileChange> changes, int edits) {
        public Plan {
            changes = List.copyOf(changes);
        }

        public boolean empty() {
            return changes.isEmpty();
        }

        public static final Plan NONE = new Plan(List.of(), 0);
    }

    private static final class Entry {
        final Path path;
        final String original;
        String current;
        int edits;
        Path movedFrom;

        Entry(Path path, String original) {
            this.path = path;
            this.original = original;
            this.current = original;
        }
    }

    /**
     * How many times its {@code editBytes} an edit may make the host read and copy while it plans: every document change
     * of a file rewrites the whole file, so many small changes of one large file would otherwise hold the agent up.
     */
    static final int SCAN_FACTOR = 8;

    /**
     * @param edit the server's {@code WorkspaceEdit}; null or empty is no change
     * @param workspace the workspace's real path; every file must be inside it
     * @param sent what the server has of a file from the host ({@link LspServer#sent}), null when it isn't open there
     * @param deadlineNanos when planning gives up ({@link System#nanoTime}); an interrupt stops it too
     */
    static Plan plan(
            JsonNode edit,
            Path workspace,
            Function<Path, LspServer.Sent> sent,
            LanguageServerSettings.Edits limits,
            long deadlineNanos)
            throws Refused {
        return plan(edit, workspace, sent, p -> true, limits, deadlineNanos);
    }

    /**
     * As above.
     *
     * @param mayBeOld whether a file the server doesn't have open changed since the server last had a reason to read it.
     *     LSP's version for such a file is null, "the content on disk is the truth"; gopls sends 0, a version the host
     *     never gives. Both are edited as on disk, 0 only when the server must have read this very text (spec 225)
     */
    static Plan plan(
            JsonNode edit,
            Path workspace,
            Function<Path, LspServer.Sent> sent,
            java.util.function.Predicate<Path> mayBeOld,
            LanguageServerSettings.Edits limits,
            long deadlineNanos)
            throws Refused {
        return plan(edit, workspace, sent, mayBeOld, p -> false, limits, deadlineNanos);
    }

    /** What a message calls a file the server's edit names and the agent may not know of. */
    public static final String HIDDEN = "a file hidden from the agent";

    /**
     * As above.
     *
     * @param hidden whether a path is hidden from the agent: an edit that names one is refused before anything is read, and
     *     the message doesn't name it, as the server chose it and not the agent
     */
    static Plan plan(
            JsonNode edit,
            Path workspace,
            Function<Path, LspServer.Sent> sent,
            java.util.function.Predicate<Path> mayBeOld,
            java.util.function.Predicate<Path> hidden,
            LanguageServerSettings.Edits limits,
            long deadlineNanos)
            throws Refused {
        if (edit == null || edit.isNull() || edit.isMissingNode()) {
            return Plan.NONE;
        }
        if (!edit.isObject()) {
            throw new Refused("the server's edit isn't a WorkspaceEdit");
        }
        Map<Path, Entry> files = new LinkedHashMap<>();
        Loader load = new Loader(workspace, files, limits, hidden);
        Budget budget = new Budget(limits, deadlineNanos);
        if (edit.has("documentChanges") && !edit.get("documentChanges").isNull()) {
            JsonNode dc = edit.get("documentChanges");
            if (!dc.isArray()) {
                throw new Refused("the server's documentChanges isn't a list");
            }
            // Counted before any work, so a long list is refused without reading a file for it.
            budget.count(dc.size());
            Set<Path> current = refuseOlder(dc, sent, mayBeOld, load, budget);
            for (JsonNode c : dc) {
                budget.check();
                if (c.has("kind")) {
                    resource(c, load);
                } else {
                    JsonNode td = c.path("textDocument");
                    Path p = load.path(td.path("uri"));
                    JsonNode v = td.get("version");
                    Integer version = v == null || v.isNull() ? null : v.isInt() ? v.asInt() : -1;
                    text(load.get(p), c.path("edits"), version, sent.apply(p), current.contains(p), budget);
                }
            }
        } else if (edit.has("changes") && !edit.get("changes").isNull()) {
            JsonNode ch = edit.get("changes");
            if (!ch.isObject()) {
                throw new Refused("the server's changes isn't a map of URI to edits");
            }
            for (var e : ch.properties()) {
                budget.check();
                Path p = load.path(new com.fasterxml.jackson.databind.node.TextNode(e.getKey()));
                text(load.get(p), e.getValue(), null, sent.apply(p), false, budget);
            }
        }
        List<FileChange> out = new ArrayList<>();
        int edits = 0;
        long bytes = 0;
        for (Entry e : files.values()) {
            if (Objects.equals(e.original, e.current) && e.movedFrom == null) {
                continue;
            }
            out.add(new FileChange(e.path, e.original, e.current, e.edits, e.movedFrom));
            edits += e.edits;
            if (e.current != null) {
                bytes += e.current.getBytes(StandardCharsets.UTF_8).length;
            }
        }
        if (out.size() > limits.maxFiles()) {
            throw new Refused("the edit touches " + out.size() + " files; at most " + limits.maxFiles()
                    + " (languageServers.NAME.editFiles)");
        }
        if (bytes > limits.maxBytes()) {
            throw new Refused("the edit writes " + bytes + " bytes; at most " + limits.maxBytes()
                    + " (languageServers.NAME.editBytes)");
        }
        return new Plan(out, edits);
    }

    /**
     * What planning may still do (spec 180 review F2): document changes and text edits together at most {@code editCount};
     * text read and copied at most {@link #SCAN_FACTOR} times {@code editBytes}; and only until the deadline or an interrupt.
     */
    private static final class Budget {
        final LanguageServerSettings.Edits limits;
        final long deadlineNanos;
        long count;
        long scanned;

        Budget(LanguageServerSettings.Edits limits, long deadlineNanos) {
            this.limits = limits;
            this.deadlineNanos = deadlineNanos;
        }

        void count(int n) throws Refused {
            count += n;
            if (count > limits.maxEdits()) {
                throw new Refused(
                        "the edit has more than " + limits.maxEdits() + " changes (languageServers.NAME.editCount)");
            }
        }

        void scan(int chars) throws Refused {
            scanned += chars;
            if (scanned > SCAN_FACTOR * limits.maxBytes()) {
                throw new Refused("the edit rewrites its files too often: over " + SCAN_FACTOR
                        + " times languageServers.NAME.editBytes of text to go through");
            }
        }

        void check() throws Refused {
            if (Thread.currentThread().isInterrupted()) {
                throw new Refused("planning the edit was interrupted");
            }
            if (System.nanoTime() - deadlineNanos >= 0) {
                throw new Refused("planning the edit took longer than languageServers.NAME.request");
            }
        }
    }

    /** Reads each file once, the first time the edit names it. */
    private static final class Loader {
        final Map<Path, Entry> files;
        final LanguageServerSettings.Edits limits;

        private final Path workspace;
        private final java.util.function.Predicate<Path> hidden;
        /** The paths asked about, as an edit may name one file in many changes. */
        private final Map<Path, Boolean> asked = new java.util.HashMap<>();

        Loader(
                Path workspace,
                Map<Path, Entry> files,
                LanguageServerSettings.Edits limits,
                java.util.function.Predicate<Path> hidden) {
            this.hidden = hidden;
            this.workspace = workspace;
            this.files = files;
            this.limits = limits;
        }

        /** {@link WorkspaceEdits#path}, after a look whether it is hidden: every later message may name it. */
        Path path(JsonNode uri) throws Refused {
            refuseHidden(uri);
            return WorkspaceEdits.path(uri, workspace);
        }

        void refuseHidden(JsonNode uri) throws Refused {
            Path p = uri == null || !uri.isTextual() ? null : LspServer.path(uri.asText());
            if (p != null && !dev.jharness.events.RealPath.reserved(p) && asked.computeIfAbsent(p, hidden::test)) {
                throw new Refused("the server's edit changes " + HIDDEN + "; api.code doesn't apply that");
            }
        }

        Entry get(Path p) throws Refused {
            Entry e = files.get(p);
            if (e != null) {
                return e;
            }
            if (files.size() >= limits.maxFiles() * 2 + 2) {
                throw new Refused(
                        "the edit names more than " + limits.maxFiles() + " files (languageServers.NAME.editFiles)");
            }
            e = new Entry(p, read(workspace, p, limits.maxBytes()));
            files.put(p, e);
            return e;
        }
    }

    /**
     * The file's UTF-8 text, or null when it doesn't exist; refused for a link, a folder, a large or non-UTF-8 file. It is
     * opened only for reading, through folders opened one by one from {@code workspace} without following a link (spec 180
     * re-review S1), so a folder swapped for a link at any moment is refused rather than read through.
     */
    public static String read(Path workspace, Path p, long maxBytes) throws Refused {
        return read(workspace, p, maxBytes, () -> {});
    }

    /** As {@link #read(Path, Path, long)}; {@code beforeOpen} runs right before the file is opened, for tests. */
    static String read(Path workspace, Path p, long maxBytes, Runnable beforeOpen) throws Refused {
        byte[] b = readBytes(workspace, p, maxBytes, beforeOpen);
        try {
            return b == null
                    ? null
                    : StandardCharsets.UTF_8
                            .newDecoder()
                            .onMalformedInput(CodingErrorAction.REPORT)
                            .onUnmappableCharacter(CodingErrorAction.REPORT)
                            .decode(ByteBuffer.wrap(b))
                            .toString();
        } catch (CharacterCodingException e) {
            throw new Refused(p + " isn't UTF-8 text; api.code edits only UTF-8 files");
        }
    }

    /** The file's bytes, read as {@link #read(Path, Path, long)} does; null when it doesn't exist. */
    static byte[] readBytes(Path workspace, Path p, long maxBytes, Runnable beforeOpen) throws Refused {
        try (java.nio.channels.SeekableByteChannel ch = openPlain(workspace, p, beforeOpen)) {
            if (ch == null) {
                return null;
            }
            try {
                ch.position();
            } catch (IOException e) {
                throw new Refused(p + " isn't a plain file; api.code edits only files");
            }
            long size = ch.size();
            if (size > maxBytes) {
                throw new Refused(p + " is larger than " + maxBytes + " bytes (languageServers.NAME.editBytes)");
            }
            ByteBuffer buf = ByteBuffer.allocate((int) size);
            while (buf.hasRemaining() && ch.read(buf) >= 0) {
                // Until full or the end, if it shrank meanwhile.
            }
            if (ch.read(ByteBuffer.allocate(1)) > 0) {
                throw new Refused(p + " changed while it was read");
            }
            return java.util.Arrays.copyOf(buf.array(), buf.position());
        } catch (IOException e) {
            throw new Refused(p + " can't be read: " + e.getMessage());
        }
    }

    /**
     * The plain file {@code p} opened for reading through folders opened from {@code workspace} without following a link;
     * null when it or a folder on the way doesn't exist. Spec 203: every open is non-blocking ({@link NonBlockingFolder}),
     * so a FIFO, a device or a socket swapped in at any moment is refused at once, never read.
     */
    static java.nio.channels.SeekableByteChannel openPlain(Path workspace, Path p, Runnable beforeOpen)
            throws IOException, Refused {
        Path rel = workspace.relativize(p);
        if (!p.startsWith(workspace) || p.equals(workspace) || !p.normalize().equals(p)) {
            throw new Refused(p + " is outside the workspace");
        }
        if (!NonBlockingFolder.supported()) {
            throw new Refused(
                    "this system can't read a file without following links or blocking (no non-blocking open), so api.code doesn't edit here");
        }
        List<NonBlockingFolder> open = new ArrayList<>();
        try {
            NonBlockingFolder dir = NonBlockingFolder.open(workspace);
            open.add(dir);
            for (int i = 0; i < rel.getNameCount() - 1; i++) {
                try {
                    dir = dir.folder(rel.getName(i));
                } catch (java.nio.file.NoSuchFileException e) {
                    return null;
                } catch (IOException e) {
                    throw new Refused(workspace.resolve(rel.subpath(0, i + 1))
                            + " isn't a plain folder (a link?); api.code edits only plain files");
                }
                open.add(dir);
            }
            Path name = rel.getFileName();
            if (name == null) {
                throw new Refused(p + " is outside the workspace");
            }
            java.nio.file.attribute.BasicFileAttributes a;
            try {
                a = dir.attributes(name);
            } catch (java.nio.file.NoSuchFileException e) {
                return null;
            }
            if (a.isSymbolicLink()) {
                throw new Refused(p + " is a link; api.code edits only plain files");
            }
            if (!a.isRegularFile()) {
                throw new Refused(p + " is " + (a.isDirectory() ? "a folder" : "not a plain file")
                        + "; api.code edits only files");
            }
            beforeOpen.run();
            try {
                return dir.forReading(name, a.fileKey());
            } catch (NonBlockingFolder.NotAFile e) {
                throw new Refused(p + " isn't a plain file (" + e.kind() + " now); api.code edits only files");
            } catch (NonBlockingFolder.NotTheFileChecked e) {
                throw new Refused(p + " changed while it was read");
            }
        } finally {
            for (var d : open) {
                d.close();
            }
        }
    }

    /** The workspace file a URI names; refused for anything else. */
    static Path path(JsonNode uri, Path workspace) throws Refused {
        if (uri == null || !uri.isTextual()) {
            throw new Refused("the server's edit names a document without a URI");
        }
        Path p = LspServer.path(uri.asText());
        if (p == null) {
            throw new Refused("the server's edit names " + cut(uri.asText()) + ", which isn't a file: URI");
        }
        if (!p.startsWith(workspace) || p.equals(workspace) || dev.jharness.events.RealPath.reserved(p)) {
            throw new Refused("the server's edit names " + cut(p.toString()) + ", which is outside the workspace");
        }
        // Through links neither: the nearest folder that exists must be where the path says, so nothing is read or
        // written elsewhere.
        Path existing = p.getParent();
        while (existing != null && !Files.exists(existing, LinkOption.NOFOLLOW_LINKS)) {
            existing = existing.getParent();
        }
        try {
            if (existing == null || !existing.toRealPath().equals(existing)) {
                throw new Refused("the server's edit names " + cut(p.toString())
                        + ", which goes through a link; api.code edits only plain paths");
            }
        } catch (IOException e) {
            throw new Refused(
                    "the server's edit names " + cut(p.toString()) + ", which can't be checked: " + e.getMessage());
        }
        return p;
    }

    private static String cut(String s) {
        return s.length() > 200 ? s.substring(0, 200) + "…" : s;
    }

    /** A create, rename or delete of a file. Only create and rename are allowed, and neither may overwrite. */
    private static void resource(JsonNode c, Loader load) throws Refused {
        String kind = c.path("kind").asText("");
        JsonNode opts = c.path("options");
        boolean overwrite = opts.path("overwrite").asBoolean(false);
        boolean ignore = opts.path("ignoreIfExists").asBoolean(false);
        switch (kind) {
            case "create" -> {
                Entry e = load.get(load.path(c.get("uri")));
                if (e.current != null) {
                    if (overwrite) {
                        throw new Refused(
                                "the server's edit would overwrite " + e.path + "; api.code never overwrites a file");
                    }
                    if (ignore) {
                        return;
                    }
                    throw new Refused("the server's edit creates " + e.path + ", which already exists");
                }
                e.current = "";
            }
            case "rename" -> {
                Entry from = load.get(load.path(c.get("oldUri")));
                Entry to = load.get(load.path(c.get("newUri")));
                if (from.current == null) {
                    throw new Refused("the server's edit renames " + from.path + ", which doesn't exist");
                }
                if (from == to) {
                    return;
                }
                if (to.current != null) {
                    if (overwrite) {
                        throw new Refused(
                                "the server's edit would overwrite " + to.path + "; api.code never overwrites a file");
                    }
                    if (ignore) {
                        return;
                    }
                    throw new Refused(
                            "the server's edit renames " + from.path + " to " + to.path + ", which already exists");
                }
                to.current = from.current;
                to.movedFrom = from.movedFrom != null ? from.movedFrom : from.path;
                to.edits += from.edits;
                from.current = null;
                from.edits = 0;
                from.movedFrom = null;
            }
            case "delete" -> {
                load.refuseHidden(c.get("uri"));
                throw new Refused("the server's edit deletes "
                        + cut(c.path("uri").asText()) + "; api.code doesn't let a server delete files");
            }
            default ->
                throw new Refused(
                        "the server's edit has a change of kind \"" + cut(kind) + "\", which api.code doesn't apply");
        }
    }

    /**
     * Refuses an edit with version 0 for files that aren't open when the server may hold older texts of them. All of them
     * are asked about first, since asking tells the server of the change: the next answer is then right for every file.
     * Returns those with version 0 whose text on disk is the one the edit is for.
     */
    private static Set<Path> refuseOlder(
            JsonNode changes,
            Function<Path, LspServer.Sent> sent,
            java.util.function.Predicate<Path> mayBeOld,
            Loader load,
            Budget budget)
            throws Refused {
        List<Path> old = new ArrayList<>();
        Set<Path> current = new HashSet<>();
        for (JsonNode c : changes) {
            budget.check();
            JsonNode v = c.path("textDocument").path("version");
            if (c.has("kind") || !v.isInt() || v.asInt() != 0) {
                continue;
            }
            Path p = load.path(c.path("textDocument").path("uri"));
            if (sent.apply(p) != null || old.contains(p) || current.contains(p)) {
                continue;
            }
            // A file that doesn't exist yet, made by this same edit, has no older text.
            if (load.get(p).original != null && mayBeOld.test(p)) {
                old.add(p);
            } else {
                current.add(p);
            }
        }
        if (!old.isEmpty()) {
            throw new Refused("the server's edit of " + old.getFirst()
                    + (old.size() == 1 ? "" : " and " + (old.size() - 1) + " more file" + (old.size() == 2 ? "" : "s"))
                    + " may be for an older text: changed on disk after the server started; ask again");
        }
        return current;
    }

    /**
     * One file's text edits, all against its text before them, as LSP says.
     *
     * @param current whether version 0 stands for the text on disk: the file isn't open, and {@link #refuseOlder} found no
     *     older text the server may hold. A file closed only since then wasn't looked at
     */
    private static void text(
            Entry e, JsonNode edits, Integer version, LspServer.Sent sent, boolean current, Budget budget)
            throws Refused {
        if (version != null && version < 0) {
            throw new Refused("the server's edit of " + e.path + " has a bad version");
        }
        if (sent != null && !Objects.equals(sent.text(), e.original)) {
            throw new Refused("the server's edit of " + e.path
                    + " is stale: the file changed since the server got it; ask again");
        }
        if (version != null && !(version == 0 && sent == null && current)) {
            if (sent == null) {
                throw new Refused("the server's edit is for version " + version + " of " + e.path
                        + ", which the server doesn't have open; ask again");
            }
            if (sent.version() != version) {
                throw new Refused("the server's edit is for version " + version + " of " + e.path
                        + ", but it has version " + sent.version() + " from JHarness; ask again");
            }
        }
        if (e.current == null) {
            throw new Refused("the server's edit changes " + e.path + ", which doesn't exist");
        }
        if (!edits.isArray()) {
            throw new Refused("the server's edits of " + e.path + " aren't a list");
        }
        budget.count(edits.size());
        String text = e.current;
        // Every change of a file goes through and copies its whole text once, all of its edits in one pass.
        budget.scan(text.length());
        int[] starts = lineStarts(text);
        record Span(int start, int end, String text, int order) {}
        List<Span> spans = new ArrayList<>();
        int order = 0;
        for (JsonNode t : edits) {
            if (t.has("snippet") || !t.path("newText").isTextual()) {
                throw new Refused("the server's edit of " + e.path + " has an edit without newText");
            }
            int a = offset(text, starts, t.path("range").path("start"), e.path);
            int b = offset(text, starts, t.path("range").path("end"), e.path);
            if (b < a) {
                throw new Refused("the server's edit of " + e.path + " has a range that ends before it starts");
            }
            spans.add(new Span(a, b, t.get("newText").asText(), order++));
            if ((order & 1023) == 0) {
                budget.check();
            }
        }
        spans.sort(Comparator.comparingInt(Span::start).thenComparingInt(Span::order));
        for (int i = 1; i < spans.size(); i++) {
            if (spans.get(i).start() < spans.get(i - 1).end()) {
                throw new Refused("the server's edit of " + e.path + " has overlapping ranges");
            }
        }
        StringBuilder b = new StringBuilder(text.length());
        int at = 0;
        for (Span s : spans) {
            b.append(text, at, s.start()).append(s.text());
            at = s.end();
        }
        b.append(text, at, text.length());
        e.current = b.toString();
        e.edits += spans.size();
    }

    /** Where each line starts; lines end at {@code \n}, {@code \r\n} or {@code \r}. The last entry is past the text's end. */
    static int[] lineStarts(String t) {
        List<Integer> l = new ArrayList<>();
        l.add(0);
        for (int i = 0; i < t.length(); i++) {
            char c = t.charAt(i);
            if (c == '\r' && i + 1 < t.length() && t.charAt(i + 1) == '\n') {
                i++;
                l.add(i + 1);
            } else if (c == '\n' || c == '\r') {
                l.add(i + 1);
            }
        }
        int[] out = new int[l.size()];
        for (int i = 0; i < out.length; i++) {
            out[i] = l.get(i);
        }
        return out;
    }

    /** The offset of an LSP position (line from 0, UTF-16 character): a character past its line's end means the line's end. */
    static int offset(String text, int[] starts, JsonNode pos, Path file) throws Refused {
        if (!pos.path("line").isInt()
                || !pos.path("character").isInt()
                || pos.get("line").asInt() < 0
                || pos.get("character").asInt() < 0) {
            throw new Refused("the server's edit of " + file + " has a bad position");
        }
        int line = pos.get("line").asInt();
        int ch = pos.get("character").asInt();
        if (line >= starts.length) {
            // One past the last line, at character 0, is the end of the text.
            if (line == starts.length && ch == 0 && text.endsWith("\n")) {
                return text.length();
            }
            throw new Refused("the server's edit of " + file + " names line " + (line + 1) + ", past the file's "
                    + starts.length + " lines");
        }
        int start = starts[line];
        int end = line + 1 < starts.length ? starts[line + 1] : text.length();
        // The line's end, before its line break.
        int contentEnd = end;
        while (contentEnd > start && (text.charAt(contentEnd - 1) == '\n' || text.charAt(contentEnd - 1) == '\r')) {
            contentEnd--;
        }
        return Math.min(start + ch, contentEnd);
    }
}
