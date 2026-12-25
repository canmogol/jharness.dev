package dev.jharness.process;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.security.DenyList;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Search through {@code rg} (D-027): {@code --json} output parsed by the host, the pattern after
 * {@code -e}, globs after {@code -g}, paths after {@code --}, and no config file. The blocked flags
 * ({@code --pre}, {@code --pre-glob}, {@code -z}, {@code -L}) are never built.
 */
public final class RipgrepSearch implements Search {

    static final Set<String> BLOCKED = Set.of("--pre", "--pre-glob", "-z", "--search-zip", "-L", "--follow");

    /**
     * Spec 179 (D-215): rg sees the workspace as git does, without spec 177's walk for deny-listed files (the home list
     * stays hidden). The deny list reaches it as {@code -g !GLOB} exclusions, which rg applies after the agent's glob and
     * over ignore files; the folder it searches has passed the file policy; and {@code HostApi} drops every result the
     * file policy hides before the agent sees it.
     */
    static final ChildSandbox.Grants GRANTS = ChildSandbox.Grants.NONE.withReads(ChildSandbox.Reads.DENIED_FILES);

    /**
     * A search at or in a real build folder runs without the deny list's exclusions, so rg shows the
     * deny-listed files there (its own dotfile and ignore rules still apply). It then runs as
     * every other child does, with the walk that hides deny-listed files elsewhere: if a process swapped the folder, or one
     * above it, for a link to a hidden file's folder after the check, rg reads only what children may.
     */
    static final ChildSandbox.Grants IN_BUILD_FOLDER = ChildSandbox.Grants.NONE;

    private final ProcessRunner runner;
    private final Executable rg;
    private final Workspace ws;
    private final Duration timeout;
    private final DenyList deny;
    private final java.util.function.Supplier<List<Path>> places;
    private final java.util.function.Predicate<String> hidden;
    /** Whether a search's folder is at or in a build folder; tests replace it to check a folder swapped after. */
    java.util.function.Predicate<Path> inBuildFolder;

    public RipgrepSearch(ProcessRunner runner, Executable rg, Workspace ws, Duration timeout) {
        this(runner, rg, ws, timeout, new DenyList(List.of()));
    }

    public RipgrepSearch(ProcessRunner runner, Executable rg, Workspace ws, Duration timeout, DenyList deny) {
        this(runner, rg, ws, timeout, deny, List::of, p -> false);
    }

    /**
     * @param places what else in the workspace is hidden, by absolute path, asked for at each search
     * @param hidden whether the file policy hides a result's path; the event of rg's run then leaves the result out
     */
    RipgrepSearch(
            ProcessRunner runner,
            Executable rg,
            Workspace ws,
            Duration timeout,
            DenyList deny,
            java.util.function.Supplier<List<Path>> places,
            java.util.function.Predicate<String> hidden) {
        if (!rg.name().equals("rg")) {
            throw new IllegalArgumentException("not rg: " + rg);
        }
        this.runner = runner;
        this.rg = rg;
        this.ws = ws;
        this.timeout = timeout;
        this.deny = deny;
        this.places = places;
        this.hidden = hidden;
        this.inBuildFolder = d -> Search.inBuildFolder(ws, deny, d);
    }

    private void excludes(List<String> a, Path dir, boolean open) {
        for (Path p : places.get()) {
            a.add("-g");
            a.add("!/" + ws.relative(p).replaceAll("[\\\\*?\\[\\]{}!]", "\\\\$0"));
        }
        if (open) {
            return;
        }
        for (String g : dir.startsWith(ws.root()) ? deny.ripgrepGlobs() : deny.ripgrepGlobsInMount()) {
            a.add("-g");
            a.add("!" + g);
        }
    }

    /**
     * {@link #IN_BUILD_FOLDER} for a search at or in a build folder, else {@link #GRANTS}; decided once per search, for its
     * arguments and its grants alike.
     */
    static ChildSandbox.Grants grants(boolean open) {
        return open ? IN_BUILD_FOLDER : GRANTS;
    }

    @Override
    public String engine() {
        return "rg";
    }

    List<String> grepArgs(String pattern, Path dir, String glob, boolean ignoreCase) {
        return grepArgs(pattern, dir, glob, ignoreCase, inBuildFolder.test(dir));
    }

    private List<String> grepArgs(String pattern, Path dir, String glob, boolean ignoreCase, boolean open) {
        List<String> a = new ArrayList<>(List.of("--json", "--no-config", "--sort=path", "--no-messages"));
        if (ignoreCase) {
            a.add("-i");
        }
        if (glob != null) {
            a.add("-g");
            a.add(glob);
        }
        excludes(a, dir, open);
        a.add("-e");
        a.add(pattern);
        a.add("--");
        a.add(Search.display(ws, dir));
        check(a);
        return a;
    }

    List<String> listArgs(Path dir, String glob) {
        return listArgs(dir, glob, inBuildFolder.test(dir));
    }

    private List<String> listArgs(Path dir, String glob, boolean open) {
        // Each path ends in NUL (a name may hold a newline), and rg prints no message about a file or folder it can't
        // read or an ignore file it can't parse, so the only text left is a fatal error.
        List<String> a = new ArrayList<>(
                List.of("--files", "--no-config", "--sort=path", "--null", "--no-messages", "--no-ignore-messages"));
        if (glob != null) {
            a.add("-g");
            a.add(glob);
        }
        excludes(a, dir, open);
        a.add("--");
        a.add(Search.display(ws, dir));
        check(a);
        return a;
    }

    /** Belt and braces: the options this class builds never include a blocked flag. */
    private static void check(List<String> a) {
        for (int i = 0; i < a.size(); i++) {
            String s = a.get(i);
            if (s.equals("--")) {
                return;
            }
            boolean value = i > 0 && (a.get(i - 1).equals("-e") || a.get(i - 1).equals("-g"));
            if (!value && BLOCKED.stream().anyMatch(b -> s.equals(b) || s.startsWith(b + "="))) {
                throw new IllegalStateException("blocked rg flag " + s);
            }
        }
    }

    @Override
    public ObjectNode grep(
            String pattern, Path dir, String glob, boolean ignoreCase, int max, boolean givenInBuildFolder) {
        boolean open = givenInBuildFolder && inBuildFolder.test(dir);
        return grep(grepArgs(pattern, dir, glob, ignoreCase, open), max, open);
    }

    @Override
    public ObjectNode grepOutside(String pattern, Set<String> folders, int max) {
        List<String> a = grepArgs(pattern, ws.root(), null, false, false);
        for (String f : new java.util.TreeSet<>(folders)) {
            a.addAll(a.indexOf("-e"), List.of("-g", "!" + f + "/"));
        }
        check(a);
        return grep(a, max, false);
    }

    /** The most files an event tells of: asking the file policy about one takes some 0.1 ms, and the call waits for it. */
    static final int EVENT_FILES = 1000;

    static final String MORE = "(rg found more; an event holds the first " + EVENT_FILES + " files at most)\n";

    /**
     * What the event of a search may hold: the lines about files the file policy shows, and the count at the end. rg escapes
     * line breaks, so a line is one record. One that can't be read (cut off, or a path that isn't UTF-8) is left out.
     */
    private String shownMatches(ProcessResult r) {
        String[] lines = r.full().split("\n");
        if (failed(r) && Arrays.stream(lines).noneMatch(l -> l.startsWith("{"))) {
            return r.full();
        }
        Map<String, Boolean> asked = new HashMap<>();
        StringBuilder b = new StringBuilder();
        for (String line : lines) {
            JsonNode j;
            try {
                j = Json.parse(line);
            } catch (IllegalArgumentException e) {
                continue;
            }
            JsonNode path = j.path("data").path("path").path("text");
            if (path.isTextual() && asked.size() == EVENT_FILES && !asked.containsKey(path.asText())) {
                return b.append(MORE).toString();
            }
            if (path.isTextual()
                    ? !asked.computeIfAbsent(path.asText(), this::hides)
                    : j.path("type").asText().equals("summary")) {
                b.append(line).append('\n');
            }
        }
        return b.toString();
    }

    /** The same for a listing, each of whose paths starts with {@code prefix} and ends in NUL. */
    private String shownPaths(ProcessResult r, String prefix) {
        String full = r.full();
        int end = full.lastIndexOf('\0') + 1;
        if (end == 0 && failed(r)) {
            return full;
        }
        StringBuilder b = new StringBuilder();
        String[] paths = full.substring(0, end).split("\0");
        for (String p : paths.length > EVENT_FILES ? Arrays.copyOf(paths, EVENT_FILES) : paths) {
            // A name that isn't UTF-8 comes with this character, so it isn't the file's.
            if (p.startsWith(prefix) && p.indexOf('\ufffd') < 0 && !hides(p)) {
                b.append(p).append('\0');
            }
        }
        return b.append(paths.length > EVENT_FILES ? MORE : "").toString();
    }

    /** Whether rg ended by itself with an error, which it prints before any result. */
    private static boolean failed(ProcessResult r) {
        return !r.timedOut() && r.exitCode() == 2;
    }

    private boolean hides(String path) {
        return hidden.test(result(path));
    }

    /** A path as results have it: without the {@code ./} of a search from the workspace's top. */
    private static String result(String path) {
        return path.startsWith("./") ? path.substring(2) : path;
    }

    private ObjectNode grep(List<String> args, int max, boolean open) {
        ProcessResult r = runner.run(rg, args, ws.root(), timeout, Map.of(), grants(open), this::shownMatches);
        if (r.timedOut()) {
            throw new OperationException("rg timed out after " + timeout.toSeconds() + " s");
        }
        if (r.exitCode() == 2 && !r.full().contains("\"type\":\"match\"")) {
            throw new OperationException("rg failed: " + Search.clip(r.output()));
        }
        ObjectNode out = Json.object();
        ArrayNode matches = out.putArray("matches");
        boolean truncated = r.fullTruncated();
        for (String line : r.full().split("\n")) {
            if (!line.startsWith("{")) {
                continue;
            }
            JsonNode j;
            try {
                j = Json.parse(line);
            } catch (IllegalArgumentException e) {
                continue;
            }
            if (!"match".equals(j.path("type").asText())) {
                continue;
            }
            if (matches.size() >= max) {
                truncated = true;
                break;
            }
            JsonNode d = j.path("data");
            matches.addObject()
                    .put("path", result(d.path("path").path("text").asText()))
                    .put("line", d.path("line_number").asInt())
                    .put("text", Search.clip(d.path("lines").path("text").asText()));
        }
        out.put("truncated", truncated);
        return out;
    }

    @Override
    public ObjectNode listFiles(Path dir, String glob, int max, boolean givenInBuildFolder) {
        if (!Files.isDirectory(dir)) {
            // With --no-messages rg says nothing about a folder that isn't there.
            throw new OperationException("rg failed: no such folder: " + Search.display(ws, dir));
        }
        boolean open = givenInBuildFolder && inBuildFolder.test(dir);
        String prefix = Search.display(ws, dir) + "/";
        ProcessResult r = runner.run(
                rg, listArgs(dir, glob, open), ws.root(), timeout, Map.of(), grants(open), x -> shownPaths(x, prefix));
        if (r.timedOut()) {
            throw new OperationException("rg timed out after " + timeout.toSeconds() + " s");
        }
        // Spec 212: as grep does, a folder rg can't read (on macOS the hidden ~/.jharness of a home workspace, which a
        // glob such as **/* brings into the walk) leaves the rest listed, marked truncated. Every path ends in NUL;
        // text after the last one is a fatal error (a bad glob), printed before any path, or the cut-off end of output
        // too long to keep.
        String full = r.full();
        int end = full.lastIndexOf('\0') + 1;
        String tail = full.substring(end);
        if (r.exitCode() == 2 && !tail.isBlank() && !r.fullTruncated()) {
            throw new OperationException("rg failed: " + Search.clip(tail));
        }
        List<String> paths = new ArrayList<>();
        for (String p : full.substring(0, end).split("\0")) {
            if (p.startsWith(prefix)) {
                paths.add(p);
            }
        }
        ObjectNode out = Json.object();
        ArrayNode files = out.putArray("files");
        boolean truncated = r.fullTruncated() || r.exitCode() == 2;
        for (String line : paths) {
            if (files.size() >= max) {
                truncated = true;
                break;
            }
            files.add(result(line));
        }
        out.put("truncated", truncated);
        return out;
    }
}
