package dev.jharness.process;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.security.DenyList;
import dev.jharness.security.Workspace;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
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

    private final ProcessRunner runner;
    private final Executable rg;
    private final Workspace ws;
    private final Duration timeout;
    private final DenyList deny;

    public RipgrepSearch(ProcessRunner runner, Executable rg, Workspace ws, Duration timeout) {
        this(runner, rg, ws, timeout, new DenyList(List.of()));
    }

    public RipgrepSearch(ProcessRunner runner, Executable rg, Workspace ws, Duration timeout, DenyList deny) {
        if (!rg.name().equals("rg")) {
            throw new IllegalArgumentException("not rg: " + rg);
        }
        this.runner = runner;
        this.rg = rg;
        this.ws = ws;
        this.timeout = timeout;
        this.deny = deny;
    }

    private void excludes(List<String> a) {
        for (String g : deny.globs()) {
            a.add("-g");
            a.add("!" + g);
        }
    }

    @Override
    public String engine() {
        return "rg";
    }

    List<String> grepArgs(String pattern, Path dir, String glob, boolean ignoreCase) {
        List<String> a = new ArrayList<>(List.of("--json", "--no-config", "--sort=path", "--no-messages"));
        if (ignoreCase) {
            a.add("-i");
        }
        if (glob != null) {
            a.add("-g");
            a.add(glob);
        }
        excludes(a);
        a.add("-e");
        a.add(pattern);
        a.add("--");
        a.add(Search.display(ws, dir));
        check(a);
        return a;
    }

    List<String> listArgs(Path dir, String glob) {
        // Review R3 of PR #343: without --no-messages, so listFiles tells a folder rg can't read from a real error.
        List<String> a = new ArrayList<>(List.of("--files", "--no-config", "--sort=path"));
        if (glob != null) {
            a.add("-g");
            a.add(glob);
        }
        excludes(a);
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
    public ObjectNode grep(String pattern, Path dir, String glob, boolean ignoreCase, int max) {
        ProcessResult r =
                runner.run(rg, grepArgs(pattern, dir, glob, ignoreCase), ws.root(), timeout, Map.of(), GRANTS);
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
                    .put("path", d.path("path").path("text").asText().replaceFirst("^\\./", ""))
                    .put("line", d.path("line_number").asInt())
                    .put("text", Search.clip(d.path("lines").path("text").asText()));
        }
        out.put("truncated", truncated);
        return out;
    }

    @Override
    public ObjectNode listFiles(Path dir, String glob, int max) {
        ProcessResult r = runner.run(rg, listArgs(dir, glob), ws.root(), timeout, Map.of(), GRANTS);
        if (r.timedOut()) {
            throw new OperationException("rg timed out after " + timeout.toSeconds() + " s");
        }
        // Spec 212: as grep does, a folder rg can't read (on macOS the hidden ~/.jharness of a home workspace, which a
        // glob such
        // as **/* brings into the walk) leaves the rest listed. Review R3 of PR #343: rg writes its messages into the
        // same
        // output (ProcessRunner merges stderr). Every path it lists starts with the folder as given and a slash; a
        // message
        // about an entry there ("rg: ./x: Permission denied") marks the listing incomplete; any other message (a bad
        // glob, a
        // missing folder) is an error, never a file name.
        String prefix = Search.display(ws, dir) + "/";
        List<String> paths = new ArrayList<>();
        List<String> errors = new ArrayList<>();
        boolean incomplete = false;
        for (String line : r.full().split("\n")) {
            if (line.isBlank()) {
                continue;
            }
            if (line.startsWith("rg: " + prefix)) {
                incomplete = true;
            } else if (line.startsWith(prefix)) {
                paths.add(line);
            } else {
                errors.add(line);
            }
        }
        if (r.exitCode() == 2 && (!errors.isEmpty() || !incomplete && paths.isEmpty())) {
            throw new OperationException(
                    "rg failed: " + Search.clip(errors.isEmpty() ? r.output() : String.join("; ", errors)));
        }
        ObjectNode out = Json.object();
        ArrayNode files = out.putArray("files");
        boolean truncated = r.fullTruncated() || incomplete;
        for (String line : paths) {
            if (files.size() >= max) {
                truncated = true;
                break;
            }
            files.add(line.replaceFirst("^\\./", ""));
        }
        out.put("truncated", truncated);
        return out;
    }
}
