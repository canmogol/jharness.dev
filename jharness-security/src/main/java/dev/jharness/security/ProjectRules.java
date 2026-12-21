package dev.jharness.security;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;

/**
 * "Always for this project" approvals (D-040), in
 * {@code <home>/.jharness/projects/<project-hash>/permissions.json}. Only this file adds allow rules;
 * nothing in the repository can.
 */
public final class ProjectRules {

    /**
     * @param key the path for writes, the git operation for git writes, {@code "<tool> <op>"} for builds,
     *     {@code "<METHOD> <host>"} for HTTP writes
     */
    public record Rule(Operation.Kind kind, String key) {

        ObjectNode toJson() {
            ObjectNode o = Json.object().put("kind", kind.wire());
            o.put(kind == Operation.Kind.WRITE || kind == Operation.Kind.DELETE ? "path" : "op", key);
            return o;
        }
    }

    private final Path file;
    private final List<Rule> rules = new ArrayList<>();

    private ProjectRules(Path file) {
        this.file = file;
    }

    public static Path fileFor(Path home, Path workspace) {
        return home.resolve(".jharness")
                .resolve("projects")
                .resolve(SessionLog.projectFolder(workspace))
                .resolve("permissions.json");
    }

    public static ProjectRules load(Path home, Path workspace) {
        ProjectRules r = new ProjectRules(fileFor(home, workspace));
        String text;
        try {
            text = Files.readString(r.file, StandardCharsets.UTF_8);
        } catch (NoSuchFileException e) {
            return r;
        } catch (IOException e) {
            throw new UncheckedIOException("cannot read " + r.file, e);
        }
        JsonNode root;
        try {
            root = Json.parse(text);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException(r.file + ": " + e.getMessage());
        }
        for (JsonNode n : root.path("allow")) {
            String kind = n.path("kind").asText();
            if (kind.equals("write") && n.path("path").isTextual()) {
                r.rules.add(new Rule(Operation.Kind.WRITE, n.get("path").asText()));
            } else if (kind.equals("git-write") && n.path("op").isTextual()) {
                r.rules.add(new Rule(Operation.Kind.GIT_WRITE, n.get("op").asText()));
            } else if (kind.equals("build") && n.path("op").isTextual()) {
                r.rules.add(new Rule(Operation.Kind.BUILD, n.get("op").asText()));
            } else if (kind.equals("http-write") && n.path("op").isTextual()) {
                r.rules.add(new Rule(Operation.Kind.HTTP_WRITE, n.get("op").asText()));
            } else if (kind.equals("delete") && n.path("path").isTextual()) {
                r.rules.add(new Rule(Operation.Kind.DELETE, n.get("path").asText()));
            } else if (kind.equals("mcp") && n.path("op").isTextual()) {
                r.rules.add(new Rule(Operation.Kind.MCP, n.get("op").asText()));
            } else {
                throw new IllegalArgumentException(r.file + ": unknown rule " + n);
            }
        }
        return r;
    }

    /** The rule that would cover this operation, or null if it can't be made permanent. */
    public static Rule ruleFor(Operation op) {
        if (moves(op)) {
            // Spec 079: a move changes two paths, so no single rule covers it, and an "always" saves none.
            return null;
        }
        return switch (op.kind()) {
            case WRITE ->
                op.detail().hasNonNull("path")
                        ? new Rule(Operation.Kind.WRITE, op.detail().get("path").asText())
                        : null;
            case GIT_WRITE ->
                op.detail().hasNonNull("op")
                        ? new Rule(
                                Operation.Kind.GIT_WRITE, op.detail().get("op").asText())
                        : null;
            case BUILD ->
                op.detail().hasNonNull("op")
                        ? new Rule(Operation.Kind.BUILD, op.detail().get("op").asText())
                        : null;
            case HTTP_WRITE ->
                op.detail().hasNonNull("op")
                        ? new Rule(
                                Operation.Kind.HTTP_WRITE, op.detail().get("op").asText())
                        : null;
            case MCP ->
                op.detail().hasNonNull("op")
                        ? new Rule(Operation.Kind.MCP, op.detail().get("op").asText())
                        : null;
            case DELETE ->
                op.detail().hasNonNull("path")
                        ? new Rule(
                                Operation.Kind.DELETE, op.detail().get("path").asText())
                        : null;
            default -> null;
        };
    }

    /** Spec 079: {@code api.moveFile}, whose detail has the source as {@code from} and the target as {@code path}. */
    static boolean moves(Operation op) {
        return op.kind() == Operation.Kind.WRITE
                && op.detail() != null
                && op.detail().hasNonNull("from")
                && op.detail().hasNonNull("path");
    }

    public synchronized boolean allows(Operation op) {
        if (op.kind() == Operation.Kind.WRITE
                && op.detail() != null
                && !op.detail().hasNonNull("path")
                && op.detail().path("paths").isArray()
                && !op.detail().get("paths").isEmpty()) {
            // Spec 180: an api.code edit of several files is allowed only when a saved rule allows writing each of
            // them.
            for (JsonNode p : op.detail().get("paths")) {
                if (!p.isTextual() || !rules.contains(new Rule(Operation.Kind.WRITE, p.asText()))) {
                    return false;
                }
            }
            return true;
        }
        if (moves(op)) {
            // Saved rules allow a move only when they allow writing both paths.
            return rules.contains(new Rule(
                            Operation.Kind.WRITE, op.detail().get("path").asText()))
                    && rules.contains(new Rule(
                            Operation.Kind.WRITE, op.detail().get("from").asText()));
        }
        Rule r = ruleFor(op);
        return r != null && rules.contains(r);
    }

    /** Adds the rule and writes the file (0700 folders, 0600 file, written atomically). */
    public synchronized void add(Rule rule) {
        if (rules.contains(rule)) {
            return;
        }
        rules.add(rule);
        ObjectNode root = Json.object();
        ArrayNode allow = root.putArray("allow");
        rules.forEach(x -> allow.add(x.toJson()));
        try {
            Path dir = file.getParent();
            Files.createDirectories(dir);
            Path base = dir;
            while (base != null && !topOrJharness(base)) {
                Files.setPosixFilePermissions(base, PosixFilePermissions.fromString("rwx------"));
                base = base.getParent();
            }
            if (base != null) {
                Files.setPosixFilePermissions(base, PosixFilePermissions.fromString("rwx------"));
            }
            Path tmp = Files.createTempFile(
                    dir,
                    "permissions",
                    ".tmp",
                    PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            Files.writeString(tmp, Json.write(root) + "\n", StandardCharsets.UTF_8);
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            throw new UncheckedIOException("cannot write " + file, e);
        }
    }

    /** Whether the folder is the {@code .jharness} one, or a root with no name, where the walk up stops. */
    private static boolean topOrJharness(Path p) {
        Path name = p.getFileName();
        return name == null || name.toString().equals(".jharness");
    }
}
