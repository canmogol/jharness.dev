package dev.jharness.lsp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.LanguageServerSettings;
import dev.jharness.events.Json;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Stream;

/**
 * Spec 180 (D-229): the requests behind {@code api.code}. Each finds the language server spec 166 runs for the file (started
 * now if it isn't), sends it the file's text on disk, asks it, and turns its answer into an {@link Edit}: a plan of each
 * file's text before and after ({@link WorkspaceEdits}) and, for a code action that is a command, the command. Nothing here
 * writes a file: the host checks the plan's paths, asks, and applies it. Code actions get ids the agent applies them by.
 */
public final class CodeEdits {

    /** A request that couldn't be made: no server, no capability, a timeout, a bad argument. */
    public static final class Failed extends Exception {
        private static final long serialVersionUID = 1L;

        public Failed(String message) {
            super(message);
        }
    }

    /** The most actions one {@code actions} call lists, and the most ids kept. */
    static final int MAX_ACTIONS = 50;

    static final int MAX_IDS = 200;
    static final int MAX_NAME = 200;

    /**
     * What a request gave: a plan for the host to apply (perhaps empty), and a command to run after it, or null.
     * {@code title} says what it does, such as {@code rename foo to bar}.
     */
    public static final class Edit {
        private final String op;
        private final String title;
        private final WorkspaceEdits.Plan plan;
        private final JsonNode command;
        final LspServer server;
        final LanguageServerSettings.Server config;
        private List<String> unchanged = List.of();
        private String note;

        Edit(
                String op,
                String title,
                WorkspaceEdits.Plan plan,
                JsonNode command,
                LspServer server,
                LanguageServerSettings.Server config) {
            this.op = op;
            this.title = title;
            this.plan = plan;
            this.command = command;
            this.server = server;
            this.config = config;
        }

        public String op() {
            return op;
        }

        /** The server's name in settings, such as {@code typescript}. */
        public String server() {
            return config.name();
        }

        public String title() {
            return title;
        }

        public WorkspaceEdits.Plan plan() {
            return plan;
        }

        /** Spec 225: files that hold a renamed name as a word and that the rename doesn't change, as the workspace names them. */
        public List<String> unchanged() {
            return unchanged;
        }

        /** Spec 225: what the agent should check after the edit, or null: a rename that may have missed files. */
        public String note() {
            return note;
        }

        /** The command's name, or null when there is none. */
        public String commandName() {
            return command == null ? null : command.path("command").asText();
        }

        /** The command's own title, or its name. */
        public String commandTitle() {
            return command == null ? null : command.path("title").asText(commandName());
        }
    }

    /** A listed action, kept until it is applied, its file changes or its server restarts. */
    private record Stored(
            LspServer server,
            LanguageServerSettings.Server config,
            Path file,
            String text,
            JsonNode action,
            String title) {}

    /** Spec 225: the host's search of the workspace for a name, for a rename. */
    @FunctionalInterface
    public interface Project {
        /** The workspace files that hold {@code word} as a whole word, or null when they can't be searched. */
        Uses uses(String word);
    }

    /**
     * The files that hold a name.
     *
     * @param project files that may be the project's own, the likeliest first: a rename opens these in the server
     * @param others files in folders of installed packages: only named, after the project's
     * @param complete whether these are all of them; false when there were too many to list
     * @param unsearched files and folders the search didn't look into (too large, unreadable), which may hold it too
     */
    public record Uses(List<Path> project, List<Path> others, boolean complete, List<Path> unsearched) {
        public Uses {
            project = List.copyOf(project);
            others = List.copyOf(others);
            unsearched = List.copyOf(unsearched);
        }

        public Uses(List<Path> project, List<Path> others, boolean complete) {
            this(project, others, complete, List.of());
        }
    }

    /** The most file names a rename's note lists. */
    static final int MAX_NOTED = 20;

    /** How often a rename is asked again because its answer named files the server didn't have open. */
    static final int MAX_ASKED_AGAIN = 2;

    private final LanguageServers servers;
    private final Path workspace;
    private final Map<String, Stored> ids = new LinkedHashMap<>();
    private int nextId;

    CodeEdits(LanguageServers servers, Path workspace) {
        this.servers = servers;
        this.workspace = workspace;
    }

    // --- rename -----------------------------------------------------------------------------------

    /**
     * Renames the symbol at a position ({@code line} and {@code column} from 1) or the one named {@code symbol} in the file.
     *
     * <p>Spec 225: a server that is still loading the project answers from the files it has seen, and one answers for a
     * file that isn't open with whatever it last read. So the files that hold the name are opened in it first, then those
     * its answer names, and it is asked once it has checked them: the answer is then for the text the host has. They are
     * closed again after it. Files that hold the name and stay as they are, are named in the edit's note.
     */
    public Edit rename(Path file, Integer line, Integer column, String symbol, String newName, Project project)
            throws Failed, WorkspaceEdits.Refused {
        if (newName == null
                || newName.isBlank()
                || newName.length() > MAX_NAME
                || newName.contains("\n")
                || newName.contains("\r")) {
            throw new Failed("rename needs a newName of one line, at most " + MAX_NAME + " characters");
        }
        if (symbol == null && (line == null || column == null)) {
            throw new Failed("rename needs line and column (from 1), or symbol: the name declared in the file");
        }
        LanguageServers.Located at = servers.locate(file);
        LspServer srv = at.server();
        need(srv, at.config(), "renameProvider", "rename");
        LspServer.Sent sent = synced(srv, file, at.rel());
        boolean loaded = srv.awaitLoaded(Set.of(file));
        ObjectNode pos;
        if (symbol != null) {
            pos = symbolPosition(srv, at, file, sent.text(), symbol, loaded);
        } else {
            pos = position(sent.text(), line, column, at.rel());
        }
        String old = wordAt(sent.text(), pos);
        ObjectNode p = Json.object();
        p.putObject("textDocument").put("uri", LspServer.uri(file));
        p.set("position", pos);
        p.put("newName", newName);
        Uses uses = old.isEmpty() ? null : uses(project, at.config(), file, old);
        Set<Path> opened = new LinkedHashSet<>();
        try {
            Set<Path> asked = new LinkedHashSet<>(Set.of(file));
            if (uses != null) {
                List<Path> inRoot = uses.project().stream()
                        .filter(u -> u.startsWith(srv.root))
                        .toList();
                loaded &= open(srv, at.config(), inRoot, asked, opened);
            }
            JsonNode r = ask(srv, at.config(), "textDocument/rename", p);
            for (int i = 0; i < MAX_ASKED_AGAIN; i++) {
                List<Path> named = named(r, srv, at.config());
                if (named.isEmpty()) {
                    break;
                }
                loaded &= open(srv, at.config(), named, asked, opened);
                r = ask(srv, at.config(), "textDocument/rename", p);
            }
            if (r == null || r.isNull() || r.isMissingNode()) {
                throw new Failed(LanguageServers.label(at.config()) + " found nothing to rename at " + at.rel() + ":"
                        + (pos.get("line").asInt() + 1) + ":"
                        + (pos.get("character").asInt() + 1));
            }
            Edit e = new Edit(
                    "rename",
                    "rename " + (old.isEmpty() ? "the symbol" : old) + " to " + newName,
                    plan(srv, at.config(), r),
                    null,
                    srv,
                    at.config());
            note(e, old, uses, loaded);
            return e;
        } finally {
            srv.giveBack(opened);
        }
    }

    /** The server's files that hold {@code word}, without {@code file}; null when they couldn't be searched. */
    private Uses uses(Project project, LanguageServerSettings.Server config, Path file, String word) {
        Uses found;
        try {
            found = project.uses(word);
        } catch (RuntimeException e) {
            return null;
        }
        return found == null
                ? null
                : new Uses(
                        checked(found.project(), config, file),
                        checked(found.others(), config, file),
                        found.complete(),
                        found.unsearched().stream()
                                .filter(u -> Files.isDirectory(u, LinkOption.NOFOLLOW_LINKS)
                                        ? servers.readable(u)
                                        : !checked(List.of(u), config, file).isEmpty())
                                .toList());
    }

    private List<Path> checked(List<Path> files, LanguageServerSettings.Server config, Path without) {
        return files.stream()
                .distinct()
                .filter(u -> !u.equals(without)
                        && u.startsWith(workspace)
                        && servers.checks(config, servers.shown(u))
                        && servers.readable(u))
                .toList();
    }

    /**
     * Opens these files in the server, at most as many as one edit may touch, and waits for it to check them all; whether
     * it did. One the host may not read for it ({@link LanguageServers}) is left out.
     */
    private boolean open(
            LspServer srv, LanguageServerSettings.Server config, List<Path> files, Set<Path> asked, Set<Path> opened)
            throws Failed {
        for (Path f : files) {
            if (opened.size() >= config.edits().maxFiles()) {
                break;
            }
            try {
                if (srv.borrow(f, opened)) {
                    asked.add(f);
                }
            } catch (LspConnection.LspException e) {
                throw new Failed(LanguageServers.label(config) + ": " + e.getMessage());
            }
        }
        return srv.awaitLoaded(asked);
    }

    /** The files a server's edit names that it checks and doesn't have open, and that the agent may read. */
    private List<Path> named(JsonNode edit, LspServer srv, LanguageServerSettings.Server config) {
        Set<Path> out = new LinkedHashSet<>();
        if (edit != null) {
            for (JsonNode c : edit.path("documentChanges")) {
                out.add(LspServer.path(c.path("textDocument").path("uri").asText("")));
            }
            edit.path("changes").fieldNames().forEachRemaining(u -> out.add(LspServer.path(u)));
        }
        return out.stream()
                .filter(f -> f != null
                        && f.startsWith(workspace)
                        && servers.checks(config, servers.shown(f))
                        && srv.sent(f) == null
                        && !srv.hides(f)
                        && servers.readable(f))
                .toList();
    }

    /** Says which files hold the old name and weren't changed: a wrong rename must not read as a plain success. */
    private void note(Edit e, String old, Uses uses, boolean loaded) {
        String loading = (uses == null || uses.complete()
                        ? ""
                        : " There were too many matches to list every file; search for " + old + ".")
                + (uses == null || uses.unsearched().isEmpty()
                        ? ""
                        : " Not searched for " + old + " (too large or unreadable), so the list may be incomplete: "
                                + listed(uses.unsearched().stream()
                                        .map(servers::shown)
                                        .toList()) + ".")
                + (loaded
                        ? ""
                        : " The server may not have finished loading the project; the same rename may find more later.");
        if (uses == null) {
            e.note = "JHarness couldn't check whether other files still use " + (old.isEmpty() ? "the old name" : old)
                    + "; search for it." + loading;
            return;
        }
        Set<Path> changed = new LinkedHashSet<>();
        e.plan().changes().forEach(c -> changed.add(c.movedFrom() == null ? c.path() : c.movedFrom()));
        e.unchanged = Stream.concat(uses.project().stream(), uses.others().stream())
                .filter(u -> !changed.contains(u))
                .map(servers::shown)
                .toList();
        if (!e.unchanged.isEmpty()) {
            e.note = "not changed, but the word " + old + " is in: " + listed(e.unchanged)
                    + ". Check whether they use the renamed symbol (a comment, a string or another symbol of that name"
                    + " doesn't)." + loading;
        } else if (!loading.isEmpty()) {
            e.note = loading.strip();
        }
    }

    private static String listed(List<String> files) {
        int more = files.size() - MAX_NOTED;
        return String.join(", ", files.stream().limit(MAX_NOTED).toList()) + (more > 0 ? " and " + more + " more" : "");
    }

    /** The position from a line and column from 1 (UTF-16 code units, as JavaScript counts), checked against the text. */
    static ObjectNode position(String text, int line, int column, String rel) throws Failed {
        int[] starts = WorkspaceEdits.lineStarts(text);
        if (line < 1 || line > starts.length) {
            throw new Failed(rel + " has " + starts.length + " lines; line " + line + " isn't one");
        }
        int start = starts[line - 1];
        int end = line < starts.length ? starts[line] : text.length();
        while (end > start && (text.charAt(end - 1) == '\n' || text.charAt(end - 1) == '\r')) {
            end--;
        }
        if (column < 1 || column > end - start + 1) {
            throw new Failed("line " + line + " of " + rel + " has " + (end - start) + " characters; column " + column
                    + " isn't on it");
        }
        return Json.object().put("line", line - 1).put("character", column - 1);
    }

    /** The identifier around a position, for the title; empty when there is none. */
    static String wordAt(String text, JsonNode pos) {
        int[] starts = WorkspaceEdits.lineStarts(text);
        int line = pos.get("line").asInt();
        if (line >= starts.length) {
            return "";
        }
        int at = Math.min(text.length(), starts[line] + pos.get("character").asInt());
        int a = at;
        int b = at;
        while (a > 0 && ident(text.charAt(a - 1))) {
            a--;
        }
        while (b < text.length() && ident(text.charAt(b))) {
            b++;
        }
        return text.substring(a, b);
    }

    private static boolean ident(char c) {
        return Character.isLetterOrDigit(c) || c == '_' || c == '$';
    }

    /** Where {@code symbol} is declared in the file, from the server's document symbols; exactly one must match. */
    private ObjectNode symbolPosition(
            LspServer srv, LanguageServers.Located at, Path file, String text, String symbol, boolean loaded)
            throws Failed {
        if (!truthy(srv.capabilities().get("documentSymbolProvider"))) {
            throw new Failed(LanguageServers.label(at.config())
                    + " doesn't list a file's symbols (documentSymbolProvider); give line and column instead");
        }
        ObjectNode p = Json.object();
        p.putObject("textDocument").put("uri", LspServer.uri(file));
        JsonNode r = ask(srv, at.config(), "textDocument/documentSymbol", p);
        List<JsonNode> found = new ArrayList<>();
        List<String> names = new ArrayList<>();
        collect(r, file, symbol, found, names);
        if (found.isEmpty()) {
            throw new Failed("no symbol " + symbol + " in " + at.rel()
                    + (names.isEmpty()
                            ? ""
                            : " (its symbols: "
                                    + String.join(
                                            ", ",
                                            names.stream().distinct().limit(30).toList()) + ")")
                    + "; give line and column instead" + (loaded ? "" : notLoaded(srv)));
        }
        if (found.size() > 1) {
            throw new Failed(symbol + " names " + found.size() + " symbols in " + at.rel() + " (lines "
                    + String.join(
                            ", ",
                            found.stream()
                                    .map(n -> String.valueOf(n.path("line").asInt() + 1))
                                    .toList()) + "); give line and column instead");
        }
        JsonNode start = found.getFirst();
        // The name itself, at or after the symbol's start on its line (a range may start at a keyword).
        int[] starts = WorkspaceEdits.lineStarts(text);
        int line = start.path("line").asInt();
        if (line < starts.length) {
            int from = Math.min(
                    text.length(), starts[line] + start.path("character").asInt());
            int end = line + 1 < starts.length ? starts[line + 1] : text.length();
            int i = text.indexOf(symbol, from);
            if (i >= 0 && i < end) {
                return Json.object().put("line", line).put("character", i - starts[line]);
            }
        }
        return Json.object()
                .put("line", line)
                .put("character", start.path("character").asInt());
    }

    /** What to add to a failure when the server never finished loading the project. */
    private String notLoaded(LspServer srv) {
        var broken = srv.projectError();
        return broken == null
                ? " (the server hasn't finished loading the project; try again later)"
                : servers.notLoaded(broken)
                        + (LanguageServers.missesFromMaven(broken.getKey(), broken.getValue())
                                ? " (" + LanguageServers.GET_MISSING + ")"
                                : "");
    }

    /** Whether a server's symbol is the one asked for: jdtls lists a method as {@code add(int, int)}. */
    private static boolean isNamed(String symbol, String name) {
        return symbol.equals(name) || symbol.startsWith(name + "(");
    }

    /** The start of every symbol named {@code name}: {@code DocumentSymbol} trees or {@code SymbolInformation} lists. */
    private static void collect(JsonNode list, Path file, String name, List<JsonNode> found, List<String> names) {
        if (list == null || !list.isArray()) {
            return;
        }
        for (JsonNode s : list) {
            String n = s.path("name").asText("");
            names.add(n);
            if (s.has("location")) {
                Path p = LspServer.path(s.path("location").path("uri").asText(""));
                if (isNamed(n, name) && file.equals(p)) {
                    found.add(s.path("location").path("range").path("start"));
                }
            } else {
                if (isNamed(n, name)) {
                    JsonNode r = s.has("selectionRange") ? s.get("selectionRange") : s.path("range");
                    found.add(r.path("start"));
                }
                collect(s.get("children"), file, name, found, names);
            }
        }
    }

    // --- organize imports -------------------------------------------------------------------------

    /** The server's {@code source.organizeImports} action for the file; an empty plan when it offers none. */
    public Edit organizeImports(Path file) throws Failed, WorkspaceEdits.Refused {
        LanguageServers.Located at = servers.locate(file);
        LspServer srv = at.server();
        need(srv, at.config(), "codeActionProvider", "code actions");
        JsonNode kinds = srv.capabilities().path("codeActionProvider").path("codeActionKinds");
        if (kinds.isArray() && kinds.size() > 0 && !anyKind(kinds, "source.organizeImports")) {
            throw new Failed(LanguageServers.label(at.config())
                    + " doesn't offer source.organizeImports (its code action kinds: " + Json.write(kinds) + ")");
        }
        LspServer.Sent sent = synced(srv, file, at.rel());
        srv.awaitLoaded(Set.of(file));
        ObjectNode p = actionParams(file, wholeRange(sent.text()), Json.array(), "source.organizeImports");
        JsonNode r = ask(srv, at.config(), "textDocument/codeAction", p);
        if (r != null && r.isArray()) {
            for (JsonNode a : r) {
                String kind = a.path("kind").asText("");
                if (kind.equals("source.organizeImports") || kind.startsWith("source.organizeImports.")) {
                    return fromAction("organizeImports", srv, at.config(), resolve(srv, at.config(), a));
                }
            }
        }
        return new Edit(
                "organizeImports", "organize imports in " + at.rel(), WorkspaceEdits.Plan.NONE, null, srv, at.config());
    }

    private static boolean anyKind(JsonNode kinds, String want) {
        for (JsonNode k : kinds) {
            String s = k.asText("");
            if (want.equals(s) || want.startsWith(s + ".") || s.startsWith(want)) {
                return true;
            }
        }
        return false;
    }

    // --- code actions -----------------------------------------------------------------------------

    /**
     * The code actions the server offers for a range of the file (lines and columns from 1; the whole line by default), with
     * the server's diagnostics there, each with an id for {@link #action}. {@code only} is quickfix, refactor or source.
     */
    public ObjectNode actions(Path file, int line, Integer column, Integer endLine, Integer endColumn, String only)
            throws Failed {
        if (only != null && !Set.of("quickfix", "refactor", "source").contains(only)) {
            throw new Failed("only must be quickfix, refactor or source");
        }
        LanguageServers.Located at = servers.locate(file);
        LspServer srv = at.server();
        need(srv, at.config(), "codeActionProvider", "code actions");
        LspServer.Sent sent = synced(srv, file, at.rel());
        String text = sent.text();
        int el = endLine == null ? line : endLine;
        ObjectNode start = position(text, line, column == null ? 1 : column, at.rel());
        ObjectNode end;
        if (endColumn != null) {
            end = position(text, el, endColumn, at.rel());
        } else {
            ObjectNode e = position(text, el, 1, at.rel());
            int[] starts = WorkspaceEdits.lineStarts(text);
            int s = starts[el - 1];
            int x = el < starts.length ? starts[el] : text.length();
            while (x > s && (text.charAt(x - 1) == '\n' || text.charAt(x - 1) == '\r')) {
                x--;
            }
            end = e.put("character", x - s);
        }
        if (end.get("line").asInt() < start.get("line").asInt()
                || end.get("line").asInt() == start.get("line").asInt()
                        && end.get("character").asInt() < start.get("character").asInt()) {
            throw new Failed("the range ends before it starts");
        }
        ObjectNode range = Json.object();
        range.set("start", start);
        range.set("end", end);
        // Its diagnostics for the text it has, after a short wait for them as after a step.
        long deadline = System.nanoTime()
                + Math.min(
                        at.config().maxWait().toNanos(),
                        at.config().edits().request().toNanos());
        srv.await(Set.of(file), deadline, at.config().settle(), () -> false);
        ArrayNode inRange = Json.array();
        for (JsonNode d : srv.rawFor(file)) {
            int a = d.path("range").path("start").path("line").asInt(-1);
            int b = d.path("range").path("end").path("line").asInt(a);
            if (b >= start.get("line").asInt() && a <= end.get("line").asInt()) {
                inRange.add(d);
            }
        }
        JsonNode r = ask(srv, at.config(), "textDocument/codeAction", actionParams(file, range, inRange, only));
        ObjectNode out = Json.object().put("server", at.config().name()).put("path", at.rel());
        ArrayNode diags = out.putArray("diagnostics");
        inRange.forEach(d -> diags.add(diagnostic(d)));
        ArrayNode list = out.putArray("actions");
        if (r != null && r.isArray()) {
            for (JsonNode a : r) {
                if (list.size() >= MAX_ACTIONS) {
                    out.put("more", r.size() - MAX_ACTIONS);
                    break;
                }
                boolean bare = a.path("command").isTextual();
                String title = a.path("title").asText("(untitled)");
                String id = keep(new Stored(srv, at.config(), file, text, a, title));
                ObjectNode o = list.addObject()
                        .put("id", id)
                        .put("title", title)
                        .put("kind", bare ? "" : a.path("kind").asText(""))
                        .put("preferred", a.path("isPreferred").asBoolean(false));
                ArrayNode ad = o.putArray("diagnostics");
                a.path("diagnostics").forEach(d -> ad.add(diagnostic(d)));
                o.put("edit", !bare && a.has("edit"))
                        .put("command", bare || a.path("command").isObject());
                if (a.has("disabled")) {
                    o.put("disabled", a.path("disabled").path("reason").asText("disabled"));
                }
            }
        }
        return out;
    }

    /** {@code 12:5: error: message}, the message's first line. */
    static String diagnostic(JsonNode d) {
        String msg = d.path("message").asText("").strip();
        int nl = msg.indexOf('\n');
        if (nl >= 0) {
            msg = msg.substring(0, nl).strip() + " …";
        }
        if (msg.length() > LanguageServers.MESSAGE_CHARS) {
            msg = msg.substring(0, LanguageServers.MESSAGE_CHARS) + "…";
        }
        int sev = d.path("severity").asInt(1);
        String level = switch (sev) {
            case 2 -> "warning";
            case 3 -> "info";
            case 4 -> "hint";
            default -> "error";
        };
        JsonNode s = d.path("range").path("start");
        return (s.path("line").asInt() + 1) + ":" + (s.path("character").asInt() + 1) + ": " + level + ": " + msg;
    }

    private synchronized String keep(Stored s) {
        String id = "a" + (++nextId);
        ids.put(id, s);
        while (ids.size() > MAX_IDS) {
            ids.remove(ids.keySet().iterator().next());
        }
        return id;
    }

    /** A listed action by its id, resolved; refused once its file changed or its server restarted. */
    public Edit action(String id) throws Failed, WorkspaceEdits.Refused {
        Stored s;
        synchronized (this) {
            s = id == null ? null : ids.get(id);
        }
        if (s == null) {
            throw new Failed(
                    "no code action " + id + "; api.code({op: \"actions\", path, line}) lists them and their ids");
        }
        if (!servers.current(s.server())) {
            forget(id);
            throw new Failed(LanguageServers.label(s.config()) + " restarted since action " + id
                    + " was listed; list the actions again");
        }
        String now;
        try {
            now = WorkspaceEdits.read(workspace, s.file(), s.config().edits().maxBytes());
        } catch (WorkspaceEdits.Refused r) {
            throw new WorkspaceEdits.Refused(r.getMessage(), s.config().name());
        }
        if (!s.text().equals(now)) {
            forget(id);
            throw new WorkspaceEdits.Refused(
                    "action " + id + " is stale: " + servers.shown(s.file())
                            + " changed since it was listed; list the actions again",
                    s.config().name());
        }
        if (s.action().has("disabled")) {
            throw new Failed("action " + id + " is disabled: "
                    + s.action().path("disabled").path("reason").asText(""));
        }
        synced(s.server(), s.file(), servers.shown(s.file()));
        forget(id);
        return fromAction("apply", s.server(), s.config(), resolve(s.server(), s.config(), s.action()));
    }

    private synchronized void forget(String id) {
        ids.remove(id);
    }

    /** A code action (or a bare command) as an edit: its {@code edit} planned, its {@code command} kept to run after. */
    private Edit fromAction(String op, LspServer srv, LanguageServerSettings.Server config, JsonNode a)
            throws Failed, WorkspaceEdits.Refused {
        String title = a.path("title").asText(op);
        if (a.path("command").isTextual()) {
            return new Edit(op, title, WorkspaceEdits.Plan.NONE, commandOf(srv, config, a), srv, config);
        }
        WorkspaceEdits.Plan plan = plan(srv, config, a.get("edit"));
        JsonNode cmd = a.path("command").isObject() ? commandOf(srv, config, a.get("command")) : null;
        return new Edit(op, title, plan, cmd, srv, config);
    }

    /** A command the server offered, checked against the commands it says it runs. */
    private static JsonNode commandOf(LspServer srv, LanguageServerSettings.Server config, JsonNode c) throws Failed {
        String name = c.path("command").asText("");
        if (name.isEmpty()) {
            throw new Failed("the action's command has no name");
        }
        JsonNode p = srv.capabilities().get("executeCommandProvider");
        if (p == null || !p.isObject()) {
            throw new Failed(LanguageServers.label(config) + " offered command " + name
                    + " but doesn't run commands (executeCommandProvider)");
        }
        JsonNode list = p.path("commands");
        if (list.isArray()) {
            boolean listed = false;
            for (JsonNode n : list) {
                listed |= n.asText().equals(name);
            }
            if (!listed) {
                throw new Failed(LanguageServers.label(config) + " offered command " + name
                        + ", which isn't among the commands it runs");
            }
        }
        return c.deepCopy();
    }

    /** {@code codeAction/resolve} for an action without its edit, when the server resolves them. */
    private JsonNode resolve(LspServer srv, LanguageServerSettings.Server config, JsonNode a) throws Failed {
        if (a.path("command").isTextual() || a.has("edit") || !a.has("data")) {
            return a;
        }
        if (!srv.capabilities()
                .path("codeActionProvider")
                .path("resolveProvider")
                .asBoolean(false)) {
            return a;
        }
        JsonNode r = ask(srv, config, "codeAction/resolve", a);
        return r == null || !r.isObject() ? a : r;
    }

    private static ObjectNode actionParams(Path file, JsonNode range, ArrayNode diagnostics, String only) {
        ObjectNode p = Json.object();
        p.putObject("textDocument").put("uri", LspServer.uri(file));
        p.set("range", range);
        ObjectNode ctx = p.putObject("context");
        ctx.set("diagnostics", diagnostics);
        if (only != null) {
            ctx.putArray("only").add(only);
        }
        ctx.put("triggerKind", 1);
        return p;
    }

    private static ObjectNode wholeRange(String text) {
        int[] starts = WorkspaceEdits.lineStarts(text);
        int last = starts.length - 1;
        ObjectNode r = Json.object();
        r.putObject("start").put("line", 0).put("character", 0);
        r.putObject("end").put("line", last).put("character", text.length() - starts[last]);
        return r;
    }

    // --- commands and edits -----------------------------------------------------------------------

    /** What a command's run gave: how many edits the server sent, and its result. */
    public record CommandResult(int applyEdits, String result) {}

    /**
     * Runs the edit's command in the server; each {@code workspace/applyEdit} it sends meanwhile goes to {@code onEdit} with
     * its {@code WorkspaceEdit}, which answers with an {@code ApplyWorkspaceEditResult}.
     */
    public CommandResult runCommand(Edit e, Function<JsonNode, JsonNode> onEdit) throws Failed {
        if (e.command == null) {
            throw new Failed("the action has no command");
        }
        if (!servers.current(e.server)) {
            throw new Failed(LanguageServers.label(e.config) + " stopped before its command ran");
        }
        try {
            LspServer.CommandRun r = e.server.runCommand(
                    e.command, e.config.edits().request(), params -> onEdit.apply(params.path("edit")));
            String text = r.result() == null
                            || r.result().isMissingNode()
                            || r.result().isNull()
                    ? ""
                    : Json.write(r.result());
            return new CommandResult(r.applyEdits(), text.length() > 2000 ? text.substring(0, 2000) + "…" : text);
        } catch (LspConnection.LspException x) {
            throw new Failed(LanguageServers.label(e.config) + ": " + x.getMessage());
        }
    }

    /** Plans a {@code WorkspaceEdit} the server sent for the edit's command, with the same checks as any other. */
    public WorkspaceEdits.Plan plan(Edit e, JsonNode workspaceEdit) throws WorkspaceEdits.Refused {
        return plan(e.server, e.config, workspaceEdit);
    }

    private WorkspaceEdits.Plan plan(LspServer srv, LanguageServerSettings.Server config, JsonNode edit)
            throws WorkspaceEdits.Refused {
        try {
            WorkspaceEdits.Plan p = WorkspaceEdits.plan(
                    edit,
                    workspace,
                    srv::sent,
                    srv::mayHoldOldText,
                    servers::hidden,
                    config.edits(),
                    System.nanoTime() + config.edits().request().toNanos());
            for (WorkspaceEdits.FileChange c : p.changes()) {
                // At another name its sandbox would no longer hide the file.
                for (Path f : new Path[] {c.path(), c.movedFrom()}) {
                    if (f != null && srv.hides(f)) {
                        throw new WorkspaceEdits.Refused("the server's edit changes " + servers.shown(f)
                                + ", which its sandbox hides from it (the deny list names it or a link to it, or it is a"
                                + " hidden home file); api.code doesn't apply that");
                    }
                }
            }
            return p;
        } catch (WorkspaceEdits.Refused r) {
            throw new WorkspaceEdits.Refused(
                    r.getMessage().replace("languageServers.NAME.", "languageServers." + config.name() + "."),
                    config.name());
        }
    }

    /** After the host applied a plan: the server gets the new text of the files it checks or has open. */
    public void applied(Edit e, WorkspaceEdits.Plan p) {
        List<Path> files = new ArrayList<>();
        for (WorkspaceEdits.FileChange c : p.changes()) {
            String rel = servers.shown(c.path());
            if (e.server.sent(c.path()) != null || servers.checks(e.config, rel)) {
                files.add(c.path());
            }
        }
        if (!files.isEmpty()) {
            e.server.sync(files);
        }
    }

    // --- helpers ----------------------------------------------------------------------------------

    private static void need(LspServer srv, LanguageServerSettings.Server config, String capability, String what)
            throws Failed {
        if (!truthy(srv.capabilities().get(capability))) {
            throw new Failed(LanguageServers.label(config) + " doesn't offer " + what + " (" + capability + ")");
        }
    }

    private static boolean truthy(JsonNode n) {
        return n != null && (n.isObject() || n.asBoolean(false));
    }

    private static LspServer.Sent synced(LspServer srv, Path file, String rel) throws Failed {
        try {
            LspServer.Sent s = srv.ensureSynced(file);
            if (s == null) {
                throw new Failed(rel + " can't be opened in the server: it is missing, unreadable or over "
                        + (LspServer.MAX_FILE >> 20) + " MB");
            }
            return s;
        } catch (LspConnection.LspException e) {
            throw new Failed(rel + " couldn't be sent to the server: " + e.getMessage());
        }
    }

    private static JsonNode ask(LspServer srv, LanguageServerSettings.Server config, String method, JsonNode params)
            throws Failed {
        try {
            return srv.request(method, params, config.edits().request());
        } catch (LspConnection.LspException e) {
            throw new Failed(LanguageServers.label(config) + ": " + method + ": " + e.getMessage()
                    + (e.getMessage().contains("took longer")
                            ? " (languageServers." + config.name() + ".request)"
                            : ""));
        }
    }
}
