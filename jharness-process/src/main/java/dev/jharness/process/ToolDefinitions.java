package dev.jharness.process;

import dev.jharness.events.Json;
import dev.jharness.process.ToolDefinition.DefinitionException;
import dev.jharness.process.ToolDefinition.Source;
import dev.jharness.security.UserFiles;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * The tools of a session (spec 028, D-066): {@code ~/.jharness/tools/*.json}, then, when the project is
 * trusted and its tools are confirmed, {@code .jharness/tools/*.json} in the workspace. A project file
 * replaces the user's tool of the same name; {@code {"disabled": true}} removes it.
 */
public final class ToolDefinitions {

    /** The shipped defaults, built from {@code examples/.jharness/tools/}. */
    public static final List<String> DEFAULTS =
            List.of("cargo", "go", "gofmt", "gradle", "maven", "npm", "pip", "pnpm", "pytest", "uv", "yarn");

    static final long MAX_FILE_BYTES = 64 * 1024;

    /** A project tool for the trust question: name, executable, operations, and the user's tool it replaces. */
    public record ProjectTool(
            String name,
            String executable,
            List<String> operations,
            boolean replaces,
            boolean disabled,
            String error,
            String hash) {

        public String line() {
            if (error != null) {
                return name + ": " + error;
            }
            if (disabled) {
                return name + ": turns off your " + name + " tool";
            }
            return name + ": runs " + executable + " (" + String.join(", ", operations) + ")"
                    + (replaces ? ", replaces yours" : "");
        }
    }

    private final Map<String, ToolDefinition> tools;
    private final Map<String, String> errors;
    private final List<ProjectTool> project;

    private ToolDefinitions(Map<String, ToolDefinition> tools, Map<String, String> errors, List<ProjectTool> project) {
        this.tools = Collections.unmodifiableMap(tools);
        this.errors = Collections.unmodifiableMap(errors);
        this.project = List.copyOf(project);
    }

    public static Path userFolder(Path home) {
        return home.resolve(".jharness").resolve("tools");
    }

    public static Path projectFolder(Path workspace) {
        return workspace.resolve(".jharness").resolve("tools");
    }

    /** The text of a shipped default, such as {@code maven}. */
    public static String defaultText(String name) {
        try (InputStream in = ToolDefinitions.class.getResourceAsStream("tools/" + name + ".json")) {
            if (in == null) {
                throw new IllegalArgumentException(
                        "no shipped tool " + name + " (shipped: " + String.join(", ", DEFAULTS) + ")");
            }
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** The shipped defaults alone, as if just copied into the user's folder; for tests and {@code jharness tools}. */
    public static ToolDefinitions defaults() {
        Map<String, ToolDefinition> m = new TreeMap<>();
        for (String n : DEFAULTS) {
            String text = defaultText(n);
            try {
                m.put(
                        n,
                        ToolDefinition.parse(
                                n,
                                text,
                                Source.USER,
                                "~/.jharness/tools/" + n + ".json",
                                sha256(text.getBytes(StandardCharsets.UTF_8))));
            } catch (DefinitionException e) {
                throw new IllegalStateException("shipped tool " + n + " is invalid: " + e.getMessage(), e);
            }
        }
        return new ToolDefinitions(m, Map.of(), List.of());
    }

    /**
     * Creates {@code ~/.jharness/tools/} with the shipped defaults when it doesn't exist (D-066). After
     * that the folder is the user's: nothing here rewrites or re-adds a file.
     *
     * @return the files written; empty when the folder already existed
     */
    public static List<Path> seed(Path home) {
        Path dir = userFolder(home);
        if (Files.exists(dir, LinkOption.NOFOLLOW_LINKS)) {
            return List.of();
        }
        try {
            Files.createDirectories(dir.getParent());
            Files.createDirectory(
                    dir, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
            List<Path> out = new ArrayList<>();
            for (String n : DEFAULTS) {
                out.add(write(dir, n, defaultText(n)));
            }
            return out;
        } catch (java.nio.file.FileAlreadyExistsException e) {
            return List.of();
        } catch (IOException e) {
            throw new UncheckedIOException("cannot create " + dir, e);
        }
    }

    /** {@code jharness tools reset NAME}: writes the shipped default again. */
    public static Path reset(Path home, String name) {
        String text = defaultText(name);
        Path dir = userFolder(home);
        try {
            if (!Files.isDirectory(dir)) {
                Files.createDirectories(dir.getParent());
                Files.createDirectory(
                        dir, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
            }
            return write(dir, name, text);
        } catch (IOException e) {
            throw new UncheckedIOException("cannot write " + dir.resolve(name + ".json"), e);
        }
    }

    private static Path write(Path dir, String name, String text) throws IOException {
        Path tmp = Files.createTempFile(
                dir, name, ".tmp", PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
        Files.writeString(tmp, text, StandardCharsets.UTF_8);
        Path f = dir.resolve(name + ".json");
        Files.move(tmp, f, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        return f;
    }

    /**
     * The session's tools.
     *
     * @param useProject whether the project's tools count: trusted, and confirmed by the user (D-066)
     */
    public static ToolDefinitions load(Path home, Path workspace, boolean useProject) {
        return load(home, workspace, useProject, List.of());
    }

    /**
     * A folder a child may write: who gives it and where it is ({@code ~/…} or absolute).
     *
     * @param who as a message names it, such as {@code the MCP server files}
     */
    public record Writes(String who, String folder) {}

    /**
     * As above; {@code others} are the folders the session's MCP and language servers may write. Review R2 of PR #308: a
     * user tool whose {@code reads} entry lies in, or holds, a folder any child may write is refused with an error, since a
     * child there could replace a folder on the entry's path with a link between the check and bubblewrap's bind.
     */
    public static ToolDefinitions load(Path home, Path workspace, boolean useProject, List<Writes> others) {
        Map<String, ToolDefinition> tools = new TreeMap<>();
        Map<String, String> errors = new TreeMap<>();
        for (var e : read(userFolder(home), Source.USER, "~/.jharness/tools/").entrySet()) {
            if (e.getValue() instanceof ToolDefinition d) {
                if (!d.disabled()) {
                    tools.put(e.getKey(), d);
                }
            } else {
                errors.put(e.getKey(), (String) e.getValue());
            }
        }
        refuseReadsInWritable(tools, errors, home, workspace, others);
        List<ProjectTool> project = new ArrayList<>();
        if (useProject) {
            for (ProjectTool p : describeProject(home, workspace)) {
                project.add(p);
            }
            for (var e : readProject(home, workspace).entrySet()) {
                if (linked(workspace, e.getKey())
                        && (tools.containsKey(e.getKey()) || errors.containsKey(e.getKey()))) {
                    continue; // it doesn't load (D-263), so the user's own stays
                }
                errors.remove(e.getKey());
                if (e.getValue() instanceof ToolDefinition d) {
                    if (d.disabled()) {
                        tools.remove(e.getKey());
                    } else {
                        tools.put(e.getKey(), d);
                    }
                } else {
                    tools.remove(e.getKey());
                    errors.put(e.getKey(), (String) e.getValue());
                }
            }
        }
        return new ToolDefinitions(tools, errors, project);
    }

    /**
     * Review S2 of PR #308: the folders the MCP and language servers in these settings may write, for {@link #load} in the
     * session and in {@code jharness tools}.
     */
    public static List<Writes> serverWrites(
            dev.jharness.config.McpSettings mcp, dev.jharness.config.LanguageServerSettings lsp) {
        List<Writes> out = new ArrayList<>();
        if (mcp != null) {
            mcp.servers()
                    .values()
                    .forEach(m -> m.writable().forEach(w -> out.add(new Writes("the MCP server " + m.name(), w))));
        }
        if (lsp != null) {
            lsp.servers()
                    .values()
                    .forEach(l -> l.writable().forEach(w -> out.add(new Writes("the language server " + l.name(), w))));
        }
        return List.copyOf(out);
    }

    /**
     * Review S3 of PR #308: these tools with every one whose {@code reads} entry lies in, or holds, a folder in {@code others}
     * (or another rule of {@link #load}) moved to the errors; this object itself when none is.
     */
    public ToolDefinitions recheck(Path home, Path workspace, List<Writes> others) {
        Map<String, ToolDefinition> t = new TreeMap<>(tools);
        Map<String, String> e = new TreeMap<>(errors);
        refuseReadsInWritable(t, e, home, workspace, others);
        return t.size() == tools.size() ? this : new ToolDefinitions(t, e, project);
    }

    /** The folders any child may write, and every tool whose {@code reads} lies in or around one moved to {@code errors}. */
    private static void refuseReadsInWritable(
            Map<String, ToolDefinition> tools,
            Map<String, String> errors,
            Path home,
            Path workspace,
            List<Writes> others) {
        List<Writes> writes = new ArrayList<>(others);
        writes.add(new Writes("the workspace", workspace.toString()));
        writes.add(new Writes("the language servers' caches", "~/.cache/jharness/lsp"));
        // Review S4 of PR #308: the model helper's kernel cache (ModelHelper.grants).
        writes.add(new Writes("the model helper", "~/.cache/jharness/models/kernels"));
        for (ToolDefinition d : tools.values()) {
            for (String w : d.writable()) {
                writes.add(new Writes("the tool " + d.name(), "~/" + w));
            }
        }
        for (String n : List.copyOf(tools.keySet())) {
            String conflict = readsConflict(tools.get(n), home, writes);
            if (conflict != null) {
                tools.remove(n);
                errors.put(n, conflict);
            }
        }
    }

    /** Review R2 of PR #308: the error for the first {@code reads} entry of {@code d} in or around a folder in {@code writes}. */
    static String readsConflict(ToolDefinition d, Path home, List<Writes> writes) {
        for (String r : d.reads()) {
            if (!r.startsWith("~/")) {
                continue;
            }
            Path entry = home.resolve(r.substring(2));
            if (throughLink(entry, home)) {
                return "~/.jharness/tools/" + d.name() + ".json: reads " + r
                        + " doesn't exist yet and passes through a link in your home, so where it"
                        + " will lead can't be checked; name where the link leads";
            }
            List<Path> read = forms(entry);
            if (read == null) {
                return "~/.jharness/tools/" + d.name() + ".json: reads " + r
                        + " passes through a link that loops or can't be read, so where it"
                        + " leads can't be checked; name where it should lead";
            }
            List<Path> via = new ArrayList<>();
            place(entry.toAbsolutePath().normalize(), via);
            for (Writes w : writes) {
                Path folder =
                        w.folder().startsWith("~/") ? home.resolve(w.folder().substring(2)) : Path.of(w.folder());
                List<Path> fs = forms(folder);
                if (fs == null) {
                    // Review N1 of PR #308: a writable folder whose place can't be found could be anywhere: refuse, not
                    // pass.
                    return "~/.jharness/tools/" + d.name() + ".json: reads " + r + " can't be checked against "
                            + w.folder() + ", which " + w.who()
                            + " may write: a link on its path loops or can't be read. Fix that link, or remove the entry";
                }
                for (Path f : fs) {
                    // Review P1 of PR #308: a link the path passes through on its way, inside a writable folder, could
                    // be
                    // swapped later, wherever it leads now.
                    Path link = via.stream()
                            .filter(x -> x.startsWith(f))
                            .findFirst()
                            .orElse(null);
                    if (link != null) {
                        return "~/.jharness/tools/" + d.name() + ".json: reads " + r + " passes through the link "
                                + link + " in " + w.folder() + ", which " + w.who()
                                + " may write; a process there could point it elsewhere while this tool reads it back. Name the file where it is";
                    }
                    if (read.stream().anyMatch(x -> x.startsWith(f) || f.startsWith(x))) {
                        return "~/.jharness/tools/" + d.name() + ".json: reads " + r
                                + (read.stream().anyMatch(x -> x.startsWith(f)) ? " lies in " : " holds ")
                                + w.folder() + ", which " + w.who()
                                + " may write; a process there could put a link in its place while this tool"
                                + " reads it back. Remove the entry, or keep the file outside every writable folder";
                    }
                }
            }
        }
        return null;
    }

    /**
     * Review S4 of PR #308: whether {@code p} doesn't exist and the nearest folder above it that does is reached through a
     * link below {@code home}: what it will lead to can't be checked, so a writable folder could be behind it later.
     */
    static boolean throughLink(Path p, Path home) {
        Path h = home.toAbsolutePath().normalize();
        Path a = p.toAbsolutePath().normalize();
        if (!a.startsWith(h)) {
            return false;
        }
        // A path that exists in full is checked where it leads (forms); one that doesn't yet can't be, past a link.
        // Review N1 of PR #308: a link the walk reaches counts whether or not it leads anywhere (dangling, looping).
        Path cur = h;
        boolean linked = false;
        for (Path part : h.relativize(a)) {
            cur = cur.resolve(part);
            if (!Files.exists(cur, LinkOption.NOFOLLOW_LINKS)) {
                return linked;
            }
            if (Files.isSymbolicLink(cur)) {
                linked = true;
                if (!Files.exists(cur)) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * A path as written and where its links lead; null when that can't be found (a link loops or can't be read), which
     * the callers treat as a conflict.
     */
    static List<Path> forms(Path p) {
        Path a = p.toAbsolutePath().normalize();
        // Reviews L1 and N1 of PR #308: a path is placed by following each link on it as the kernel would, dangling
        // ones
        // included, so a writable folder (or a reads entry) that doesn't exist yet is compared by where it will be.
        Path real = place(a, new ArrayList<>());
        if (real == null) {
            return null;
        }
        return real.equals(a) ? List.of(a) : List.of(a, real);
    }

    /**
     * Where {@code a} leads, following every link on it even when its target doesn't exist; null on a loop or a read error.
     * Each link the walk passes through, by its real place, goes to {@code via}.
     */
    static Path place(Path a, List<Path> via) {
        java.util.Deque<Path> rest = new java.util.ArrayDeque<>();
        a.forEach(rest::addLast);
        Path root = a.getRoot();
        Path cur = root;
        int hops = 0;
        while (!rest.isEmpty()) {
            String part = rest.removeFirst().toString();
            if (part.isEmpty() || part.equals(".")) {
                continue;
            }
            if (part.equals("..")) {
                cur = cur.getParent() == null ? cur : cur.getParent();
                continue;
            }
            Path next = cur.resolve(part);
            if (!Files.isSymbolicLink(next)) {
                cur = next;
                continue;
            }
            if (++hops > 40) {
                return null;
            }
            Path parent = realName(cur);
            via.add(parent == null ? next : parent.resolve(part));
            Path target;
            try {
                target = Files.readSymbolicLink(next);
            } catch (IOException | UnsupportedOperationException e) {
                return null;
            }
            List<Path> parts = new ArrayList<>();
            target.forEach(parts::add);
            for (int i = parts.size() - 1; i >= 0; i--) {
                rest.addFirst(parts.get(i));
            }
            if (target.isAbsolute()) {
                cur = target.getRoot() == null ? root : target.getRoot();
            }
        }
        return realName(cur);
    }

    /** {@code cur}'s existing part by its real name (a case-insensitive disk spells it one way), then the rest; null on error. */
    private static Path realName(Path cur) {
        if (dev.jharness.events.RealPath.reserved(cur)) {
            return null;
        }
        Path existing = cur;
        while (existing != null && !Files.exists(existing, LinkOption.NOFOLLOW_LINKS)) {
            existing = existing.getParent();
        }
        if (existing == null) {
            return cur;
        }
        try {
            return dev.jharness.events.RealPath.of(existing)
                    .resolve(existing.relativize(cur))
                    .normalize();
        } catch (IOException e) {
            return null;
        }
    }

    /**
     * The project's tool files, read even when the project isn't trusted yet, so the trust question
     * can list them.
     */
    public static List<ProjectTool> describeProject(Path home, Path workspace) {
        Map<String, Object> user = read(userFolder(home), Source.USER, "~/.jharness/tools/");
        List<ProjectTool> out = new ArrayList<>();
        Path dir = projectFolder(workspace);
        for (var e : readProject(home, workspace).entrySet()) {
            String hash = hashOf(dir.resolve(e.getKey() + ".json"));
            boolean replaces =
                    user.get(e.getKey()) instanceof ToolDefinition u && !u.disabled() && !linked(workspace, e.getKey());
            if (e.getValue() instanceof ToolDefinition d) {
                out.add(new ProjectTool(
                        e.getKey(),
                        d.executable(),
                        d.disabled() ? List.of() : List.copyOf(d.operations().keySet()),
                        replaces,
                        d.disabled(),
                        null,
                        hash));
            } else {
                out.add(new ProjectTool(e.getKey(), null, List.of(), replaces, false, (String) e.getValue(), hash));
            }
        }
        return out;
    }

    /** The project's tool files; none when the folder is the user's own, as at the home folder, or behind a link. */
    private static Map<String, Object> readProject(Path home, Path workspace) {
        return loads(home, workspace) ? read(projectFolder(workspace), Source.PROJECT, ".jharness/tools/") : Map.of();
    }

    private static boolean linked(Path workspace, String tool) {
        return Files.isSymbolicLink(projectFolder(workspace).resolve(tool + ".json"));
    }

    private static boolean loads(Path home, Path workspace) {
        return dev.jharness.config.ProjectFolder.loads(home, workspace, "tools");
    }

    /** Each project tool file's SHA-256, by tool name: what the user confirms (D-066). A link never loads, so it isn't one. */
    public static Map<String, String> projectHashes(Path home, Path workspace) {
        Map<String, String> out = new TreeMap<>();
        if (!loads(home, workspace)) {
            return out;
        }
        for (Path f : files(projectFolder(workspace))) {
            String n = f.getFileName().toString();
            if (!Files.isSymbolicLink(f)) {
                out.put(n.substring(0, n.length() - 5), hashOf(f));
            }
        }
        return out;
    }

    /** The project tools that are new or changed since {@code confirmed}. */
    public static List<String> changed(Map<String, String> current, Map<String, String> confirmed) {
        List<String> out = new ArrayList<>();
        current.forEach((n, h) -> {
            if (!h.equals(confirmed.get(n))) {
                out.add(n);
            }
        });
        return out;
    }

    /** Each {@code *.json} file in a folder, by tool name: a definition or the error text. */
    private static Map<String, Object> read(Path dir, Source source, String shown) {
        Map<String, Object> out = new TreeMap<>();
        for (Path f : files(dir)) {
            String fn = f.getFileName().toString();
            String name = fn.substring(0, fn.length() - 5);
            String display = shown + fn;
            try {
                if (!Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
                    throw new DefinitionException(display + ": must be a regular file, not a link");
                }
                if (Files.size(f) > MAX_FILE_BYTES) {
                    throw new DefinitionException(display + ": is larger than 64 KB");
                }
                if (source == Source.USER) {
                    // Spec 179 (D-215): the shared check: owned by the user or root, and neither it nor its folder
                    // writable by others.
                    try {
                        UserFiles.check(dir, f);
                    } catch (IOException e) {
                        throw new DefinitionException(display + ": " + e.getMessage());
                    }
                }
                byte[] bytes = Files.readAllBytes(f);
                out.put(
                        name,
                        ToolDefinition.parse(
                                name, new String(bytes, StandardCharsets.UTF_8), source, display, sha256(bytes)));
            } catch (DefinitionException e) {
                out.put(name, e.getMessage());
            } catch (IOException e) {
                out.put(name, display + ": cannot read: " + e.getMessage());
            }
        }
        return out;
    }

    private static List<Path> files(Path dir) {
        if (!Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS)) {
            return List.of();
        }
        try (var s = Files.list(dir)) {
            return s.filter(p -> p.getFileName().toString().endsWith(".json")
                            && p.getFileName().toString().length() > 5)
                    .sorted()
                    .toList();
        } catch (IOException e) {
            return List.of();
        }
    }

    /** A file's hash; one that wouldn't load isn't opened, as a link could lead to a pipe or a device. */
    static String hashOf(Path f) {
        try {
            if (!Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
                return "not a regular file";
            }
            if (Files.size(f) > MAX_FILE_BYTES) {
                return "too large";
            }
            return sha256(Files.readAllBytes(f));
        } catch (IOException e) {
            return "unreadable";
        }
    }

    static String sha256(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * The shipped tools this version has that the user lacks, those whose file differs (spec 060), those whose file was
     * an unedited earlier shipped one and was replaced (spec 149), and per tool the shipped operations its file lacks.
     */
    public record Updates(
            List<String> missing, List<String> differ, List<String> updated, Map<String, List<String>> newOps) {

        public Updates(List<String> missing, List<String> differ) {
            this(missing, differ, List.of(), Map.of());
        }

        public boolean isEmpty() {
            return missing.isEmpty() && differ.isEmpty() && updated.isEmpty();
        }

        /** The lines to show the user: what changed and the command that takes the shipped file. */
        public List<String> lines() {
            List<String> out = new ArrayList<>();
            for (String n : updated) {
                List<String> ops = newOps.getOrDefault(n, List.of());
                out.add("Updated ~/.jharness/tools/" + n + ".json to the one this JHarness ships"
                        + (ops.isEmpty() ? "" : " (new: " + String.join(", ", ops) + ")") + "; you hadn't changed it");
            }
            if (!missing.isEmpty()) {
                out.add("This JHarness ships " + (missing.size() == 1 ? "a tool" : "tools")
                        + " you don't have in ~/.jharness/tools/: "
                        + String.join(", ", missing) + ". Add " + (missing.size() == 1 ? "it" : "one")
                        + " with: jharness tools reset "
                        + (missing.size() == 1 ? missing.getFirst() : "NAME"));
            }
            for (String n : differ) {
                List<String> ops = newOps.getOrDefault(n, List.of());
                if (!ops.isEmpty()) {
                    out.add("Your ~/.jharness/tools/" + n
                            + ".json has your changes, so it was kept; it lacks the shipped operation"
                            + (ops.size() == 1 ? " " : "s ") + String.join(", ", ops) + ": jharness tools update " + n
                            + " adds "
                            + (ops.size() == 1 ? "it" : "them") + " (jharness tools reset " + n
                            + " writes the shipped file instead)");
                    continue;
                }
                // Spec 186 (release test round 3 F-06): such a file is often the user's own reads line; reset would
                // drop it.
                out.add("Your ~/.jharness/tools/" + n
                        + ".json has your changes, so it was kept; it has every shipped operation, so"
                        + " there is nothing to update (jharness tools reset " + n
                        + " writes the shipped file instead, without your changes)");
            }
            return out;
        }
    }

    private static volatile Map<String, java.util.Set<String>> shipped;

    /** Spec 149: the SHA-256 of every file a JHarness shipped for each tool, from {@code tools-shipped.txt}. */
    static Map<String, java.util.Set<String>> shippedHashes() {
        Map<String, java.util.Set<String>> m = shipped;
        if (m != null) {
            return m;
        }
        Map<String, java.util.Set<String>> out = new TreeMap<>();
        try (InputStream in = ToolDefinitions.class.getResourceAsStream("tools-shipped.txt")) {
            if (in != null) {
                for (String line : new String(in.readAllBytes(), StandardCharsets.UTF_8).split("\n")) {
                    String[] p = line.strip().split(" ");
                    if (p.length == 2 && !line.startsWith("#")) {
                        out.computeIfAbsent(p[0], k -> new java.util.HashSet<>())
                                .add(p[1]);
                    }
                }
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        shipped = Collections.unmodifiableMap(out);
        return shipped;
    }

    /** Spec 149: whether a file with this hash is one a JHarness shipped for the tool, never edited. */
    static boolean unedited(String name, String hash) {
        return hash.equals(sha256(defaultText(name).getBytes(StandardCharsets.UTF_8)))
                || shippedHashes().getOrDefault(name, java.util.Set.of()).contains(hash);
    }

    /** The shipped tool's operations that the JSON text lacks, in shipped order; empty when the text isn't a definition. */
    static List<String> lackingOps(String name, String text) {
        com.fasterxml.jackson.databind.JsonNode user;
        try {
            user = Json.parse(text);
        } catch (IllegalArgumentException e) {
            return List.of();
        }
        if (!user.isObject() || user.path("disabled").asBoolean(false)) {
            return List.of();
        }
        List<String> out = new ArrayList<>();
        Json.parse(defaultText(name)).path("operations").fieldNames().forEachRemaining(op -> {
            if (!user.path("operations").has(op)) {
                out.add(op);
            }
        });
        return out;
    }

    /**
     * Spec 060, 149: at the start, each shipped tool whose file in {@code ~/.jharness/tools/} is an earlier shipped file,
     * never edited, is replaced with this version's (D-184); the shipped tools that are missing or differ are reported once
     * per shipped version. What was reported is kept in {@code ~/.jharness/tools-notified.json}, as the shipped file's
     * SHA-256 per tool; a folder that doesn't exist yet reports nothing (the first start writes it). A file the user
     * edited is never rewritten here.
     */
    public static Updates updates(Path home) {
        Path dir = userFolder(home);
        if (!Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS)) {
            return new Updates(List.of(), List.of());
        }
        Path state = home.resolve(".jharness").resolve("tools-notified.json");
        com.fasterxml.jackson.databind.node.ObjectNode seen;
        try {
            seen = Files.isRegularFile(state)
                    ? Json.parseObject(Files.readString(state, StandardCharsets.UTF_8))
                    : Json.object();
        } catch (IOException | IllegalArgumentException e) {
            seen = Json.object();
        }
        List<String> missing = new ArrayList<>();
        List<String> differ = new ArrayList<>();
        List<String> updated = new ArrayList<>();
        Map<String, List<String>> newOps = new TreeMap<>();
        boolean changed = false;
        for (String n : DEFAULTS) {
            String text = defaultText(n);
            String shipped = sha256(text.getBytes(StandardCharsets.UTF_8));
            Path f = dir.resolve(n + ".json");
            boolean has = Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS);
            String hash = has ? hashOf(f) : null;
            if (has && !hash.equals(shipped) && unedited(n, hash)) {
                try {
                    List<String> ops = lackingOps(n, Files.readString(f, StandardCharsets.UTF_8));
                    write(dir, n, text);
                    updated.add(n);
                    if (!ops.isEmpty()) {
                        newOps.put(n, ops);
                    }
                    continue;
                } catch (IOException e) {
                    // Left as it is; reported below like an edited file.
                }
            }
            boolean same = has && hash.equals(shipped);
            if (same || shipped.equals(seen.path(n).asText(null))) {
                continue;
            }
            (has ? differ : missing).add(n);
            if (has) {
                try {
                    List<String> ops = lackingOps(n, Files.readString(f, StandardCharsets.UTF_8));
                    if (!ops.isEmpty()) {
                        newOps.put(n, ops);
                    }
                } catch (IOException e) {
                    // Named without its operations.
                }
            }
            seen.put(n, shipped);
            changed = true;
        }
        if (changed) {
            try {
                Path tmp = state.resolveSibling("tools-notified.json.tmp");
                Files.writeString(tmp, Json.write(seen), StandardCharsets.UTF_8);
                Files.setPosixFilePermissions(tmp, PosixFilePermissions.fromString("rw-------"));
                Files.move(
                        tmp,
                        state,
                        java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                        java.nio.file.StandardCopyOption.ATOMIC_MOVE);
            } catch (IOException e) {
                // Reported again next time.
            }
        }
        return new Updates(
                List.copyOf(missing), List.copyOf(differ), List.copyOf(updated), Collections.unmodifiableMap(newOps));
    }

    /** What {@code jharness tools update NAME} did: the file, the operations it added, or why it changed nothing. */
    public record Update(Path file, List<String> added, boolean replaced, String error) {}

    /**
     * Spec 149: {@code jharness tools update NAME}. A missing or unedited file gets the shipped one; an edited file keeps
     * every key and gains the shipped operations it lacks, with the fields they use that it doesn't have (a field it has
     * stays the user's, unless its type differs, which refuses). The result must load before it is written.
     */
    public static Update update(Path home, String name) {
        String text = defaultText(name);
        Path dir = userFolder(home);
        Path f = dir.resolve(name + ".json");
        if (Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)
                && hashOf(f).equals(sha256(text.getBytes(StandardCharsets.UTF_8)))) {
            return new Update(f, List.of(), false, null);
        }
        if (!Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS) || unedited(name, hashOf(f))) {
            List<String> ops = List.of();
            if (Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
                try {
                    ops = lackingOps(name, Files.readString(f, StandardCharsets.UTF_8));
                } catch (IOException e) {
                    ops = List.of();
                }
            }
            return new Update(reset(home, name), ops, true, null);
        }
        String userText;
        try {
            userText = Files.readString(f, StandardCharsets.UTF_8);
        } catch (IOException e) {
            return new Update(f, List.of(), false, "cannot read it: " + e.getMessage());
        }
        com.fasterxml.jackson.databind.node.ObjectNode user;
        try {
            user = Json.parseObject(userText);
        } catch (IllegalArgumentException e) {
            return new Update(
                    f, List.of(), false, "it is not a JSON object; fix it or run jharness tools reset " + name);
        }
        if (user.path("disabled").asBoolean(false)) {
            return new Update(
                    f,
                    List.of(),
                    false,
                    "it turns the tool off (\"disabled\": true); jharness tools reset " + name
                            + " writes the shipped one");
        }
        if (!user.path("operations").isObject()
                || user.has("fields") && !user.get("fields").isObject()) {
            return new Update(
                    f,
                    List.of(),
                    false,
                    "its operations or fields are not objects; fix it or run jharness tools reset " + name);
        }
        com.fasterxml.jackson.databind.JsonNode ship = Json.parse(text);
        var ops = (com.fasterxml.jackson.databind.node.ObjectNode) user.get("operations");
        var fields = user.has("fields")
                ? (com.fasterxml.jackson.databind.node.ObjectNode) user.get("fields")
                : user.putObject("fields");
        List<String> added = new ArrayList<>();
        for (var it = ship.path("operations").properties().iterator(); it.hasNext(); ) {
            var e = it.next();
            if (ops.has(e.getKey())) {
                continue;
            }
            for (var a : e.getValue().path("args")) {
                var m = ToolDefinition.PLACEHOLDER.matcher(a.asText());
                while (m.find()) {
                    String fn = m.group(1);
                    var mine = fields.get(fn);
                    var theirs = ship.path("fields").get(fn);
                    if (mine == null) {
                        fields.set(fn, theirs.deepCopy());
                    } else if (!mine.path("type").equals(theirs.path("type"))) {
                        return new Update(
                                f,
                                List.of(),
                                false,
                                "your field \"" + fn + "\" has another type than the shipped one, which " + e.getKey()
                                        + " uses; jharness tools reset " + name + " writes the shipped file");
                    }
                }
            }
            ops.set(e.getKey(), e.getValue().deepCopy());
            added.add(e.getKey());
        }
        if (added.isEmpty()) {
            return new Update(f, List.of(), false, null);
        }
        String out;
        try {
            out = Json.MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(user) + "\n";
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
        try {
            ToolDefinition.parse(
                    name,
                    out,
                    Source.USER,
                    "~/.jharness/tools/" + name + ".json",
                    sha256(out.getBytes(StandardCharsets.UTF_8)));
        } catch (DefinitionException e) {
            return new Update(
                    f,
                    List.of(),
                    false,
                    "with the shipped operations it would not load: " + e.getMessage() + "; jharness tools reset "
                            + name + " writes the shipped file");
        }
        try {
            return new Update(write(dir, name, out), List.copyOf(added), false, null);
        } catch (IOException e) {
            throw new UncheckedIOException("cannot write " + f, e);
        }
    }

    /** Whether the user's file for a shipped tool differs from the shipped default. */
    public static boolean differsFromDefault(Path home, String name) {
        if (!DEFAULTS.contains(name)) {
            return false;
        }
        Path f = userFolder(home).resolve(name + ".json");
        return Files.isRegularFile(f)
                && !hashOf(f).equals(sha256(defaultText(name).getBytes(StandardCharsets.UTF_8)));
    }

    public Map<String, ToolDefinition> tools() {
        return tools;
    }

    /** Files that failed to load, by tool name: those tools are unavailable, with this reason. */
    public Map<String, String> errors() {
        return errors;
    }

    /** The project's tools in use this session (empty when it isn't trusted or they weren't confirmed). */
    public List<ProjectTool> project() {
        return project;
    }

    public ToolDefinition get(String name) {
        return tools.get(name);
    }

    /** Builds a set from given definitions; for tests. */
    static ToolDefinitions of(Map<String, ToolDefinition> tools) {
        return new ToolDefinitions(new LinkedHashMap<>(tools), Map.of(), List.of());
    }
}
