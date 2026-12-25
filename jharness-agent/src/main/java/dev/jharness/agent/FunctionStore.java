package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.DenyList;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Set;
import java.util.function.Supplier;

/**
 * Spec 079: {@code api.functions}, {@code api.saveFunction} and {@code api.deleteFunction}. A request is checked first, as
 * loading would, so the user is asked only about a change that can be made. A project function is decided like a file
 * write; a user function always asks (the caller picks the kind from {@link Change#user()}).
 */
final class FunctionStore {

    /**
     * Runs a function's code once, with every change refused and its other calls through the caller's {@code gate}, and
     * returns {@code typeof NAME}; throws why it can't.
     */
    interface Checker {
        String check(String name, String code, dev.jharness.security.PermissionGate gate);
    }

    /** A checked change: the file, its new text (null for a delete), the old text (null when new) and the question's summary. */
    record Change(Path file, String name, String scope, String text, String before, String summary) {

        boolean user() {
            return scope.equals("user");
        }

        boolean delete() {
            return text == null;
        }

        String shown() {
            return (user() ? "~/.jharness/functions/" : ".jharness/functions/") + name + ".js";
        }

        /** The question's detail: the path and the whole file, and for a project change the diff, as a write shows it. */
        ObjectNode detail() {
            var d = Json.object()
                    .put("path", shown())
                    .put("name", name)
                    .put("scope", scope)
                    .put("text", delete() ? before : text);
            if (!user()) {
                d.put("diff", dev.jharness.sandbox.Diffs.unified(shown(), before, delete() ? "" : text));
                if (delete()) {
                    d.put("deleted", true);
                }
            }
            return d;
        }
    }

    private final Path home;
    private final Path workspace;
    private final boolean trusted;
    private final DenyList deny;
    private final FunctionLibrary library;
    private final Checker checker;
    private final EventBus bus;
    private final Supplier<Origin> origin;

    FunctionStore(
            Path home,
            Path workspace,
            boolean trusted,
            DenyList deny,
            FunctionLibrary library,
            Checker checker,
            EventBus bus,
            Supplier<Origin> origin) {
        this.home = home;
        this.workspace = workspace;
        this.trusted = trusted;
        this.deny = deny;
        this.library = library;
        this.checker = checker;
        this.bus = bus;
        this.origin = origin;
    }

    /** {@code api.functions()} (AC-03). */
    String list() {
        var o = Json.object();
        var a = o.putArray("functions");
        library.functions()
                .values()
                .forEach(f -> a.addObject()
                        .put("name", f.name())
                        .put("scope", f.scope())
                        .put("description", f.description())
                        .put("signature", f.signature())
                        .put("path", f.shown()));
        var e = o.putArray("errors");
        library.errors().forEach((f, why) -> e.addObject().put("path", f).put("error", why));
        return Json.write(o);
    }

    /** Checks a save or delete request; throws {@link IllegalArgumentException} for a bad one. */
    Change check(String json, boolean delete, dev.jharness.security.PermissionGate gate) {
        String example = delete
                ? "{name: \"files\"}"
                : "{name: \"files\", description: \"…\", code: \"function files(glob) {…}\"}";
        JsonNode q;
        try {
            q = Json.parse(json);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("expected an object such as " + example);
        }
        if (!q.isObject()) {
            throw new IllegalArgumentException("expected an object such as " + example);
        }
        for (var it = q.fieldNames(); it.hasNext(); ) {
            String k = it.next();
            if (!(delete ? Set.of("name", "scope") : Set.of("name", "description", "code", "scope")).contains(k)) {
                throw new IllegalArgumentException("unknown field \"" + k + "\"");
            }
        }
        String name = q.path("name").asText("");
        if (name.startsWith("fn.")) {
            name = name.substring(3);
        }
        if (!FunctionLibrary.NAME.matcher(name).matches()) {
            throw new IllegalArgumentException(
                    "\"name\" is a lower-case letter, then letters and digits, at most 40 (it becomes fn.NAME)");
        }
        String scope = q.path("scope").asText(defaultScope(name, delete));
        if (!scope.equals("project") && !scope.equals("user")) {
            throw new IllegalArgumentException("\"scope\" is project or user");
        }
        if (scope.equals("project") && dev.jharness.config.ProjectFolder.savesToUsers(home, workspace, "functions")) {
            // The workspace is the home folder: the file counts in every project, so the question names it as the
            // user's.
            scope = "user";
        }
        if (scope.equals("project") && !trusted) {
            throw new IllegalArgumentException(
                    "this project isn't trusted, so its functions don't load; use scope \"user\"");
        }
        DeniedDefinitions.refuse(DeniedDefinitions.of(deny, "functions", scope).names(name + ".js"), "function", name);
        Path dir = scope.equals("user") ? FunctionLibrary.userFolder(home) : FunctionLibrary.projectFolder(workspace);
        checkFolder(dir);
        Path f = dir.resolve(name + ".js");
        if (Files.exists(f, LinkOption.NOFOLLOW_LINKS) && !Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalArgumentException(f.getFileName() + " isn't a regular file");
        }
        String before = read(f);
        String shown = (scope.equals("user") ? "~/.jharness/functions/" : ".jharness/functions/") + name + ".js";
        if (delete) {
            if (before == null) {
                throw new IllegalArgumentException(
                        "there is no " + (q.has("scope") ? scope + " " : "") + "function " + name);
            }
            return new Change(f, name, scope, null, before, "delete fn." + name + " (" + shown + ")");
        }
        String description = q.path("description").asText("").strip();
        if (description.isEmpty() || description.contains("\n")) {
            throw new IllegalArgumentException(
                    "\"description\" is one line that says what the function does and returns");
        }
        if (!q.path("code").isTextual() || q.path("code").asText().isBlank()) {
            throw new IllegalArgumentException("\"code\" declares function " + name + "(…)");
        }
        String text = "// " + description + "\n" + q.path("code").asText().strip() + "\n";
        if (text.getBytes(StandardCharsets.UTF_8).length > FunctionLibrary.MAX_FILE_BYTES) {
            throw new IllegalArgumentException("the function is larger than 16 KB");
        }
        if (before == null
                && library.functions().size() >= FunctionLibrary.MAX_FUNCTIONS
                && !library.functions().containsKey(name)) {
            throw new IllegalArgumentException(
                    "there are already " + FunctionLibrary.MAX_FUNCTIONS + " functions; delete one first");
        }
        try {
            FunctionLibrary.parse(name, scope, f, text);
        } catch (IOException e) {
            throw new IllegalArgumentException("the function wouldn't load: " + e.getMessage());
        }
        String type;
        try {
            type = checker.check(name, text, gate);
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("the function wouldn't load: " + e.getMessage());
        }
        if (!"function".equals(type)) {
            throw new IllegalArgumentException("the code doesn't declare function " + name + "(…)");
        }
        return new Change(
                f,
                name,
                scope,
                text,
                before,
                (before == null ? "save" : "replace") + " fn." + name + " (" + shown + ")");
    }

    /** After the gate's yes: makes the change and says what happened, as JSON. */
    String apply(Change c) throws IOException {
        checkFolder(c.file().getParent());
        String change;
        if (c.delete()) {
            Files.delete(c.file());
            change = "deleted";
        } else {
            Files.createDirectories(c.file().getParent());
            checkFolder(c.file().getParent());
            change = Files.exists(c.file(), LinkOption.NOFOLLOW_LINKS) ? "replaced" : "saved";
            Path tmp = Files.createTempFile(c.file().getParent(), "." + c.name(), ".tmp");
            try {
                Files.writeString(tmp, c.text(), StandardCharsets.UTF_8);
                try {
                    Files.setPosixFilePermissions(tmp, PosixFilePermissions.fromString("rw-r--r--"));
                } catch (UnsupportedOperationException e) {
                    // Not a POSIX file system.
                }
                Files.move(tmp, c.file(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } finally {
                Files.deleteIfExists(tmp);
            }
        }
        bus.publish(
                origin.get(),
                "function.changed",
                Json.object().put("name", c.name()).put("scope", c.scope()).put("change", change));
        var r = Json.object()
                .put("function", "fn." + c.name())
                .put("change", change)
                .put("path", c.shown());
        String err = library.errors().get(c.shown());
        if (err != null) {
            r.put("error", err);
        }
        return Json.write(r);
    }

    /**
     * The scope of a call that gives none: the project, but for a delete where only the user has one. A project's own on the
     * deny list is left out, so that the user's of the same name can be saved and deleted.
     */
    private String defaultScope(String name, boolean delete) {
        boolean hidden = DeniedDefinitions.of(deny, "functions", "project").names(name + ".js");
        if (!hidden
                && (!delete
                        || trusted
                                && Files.isRegularFile(
                                        FunctionLibrary.projectFolder(workspace).resolve(name + ".js"),
                                        LinkOption.NOFOLLOW_LINKS))) {
            return "project";
        }
        if (Files.isRegularFile(FunctionLibrary.userFolder(home).resolve(name + ".js"), LinkOption.NOFOLLOW_LINKS)) {
            return "user";
        }
        return trusted || !delete ? "project" : "user";
    }

    private static String read(Path f) {
        if (!Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
            return null;
        }
        try {
            return Files.readString(f, StandardCharsets.UTF_8);
        } catch (IOException e) {
            return null;
        }
    }

    /** The functions folder and its parent must not be links, so a write can't land elsewhere. */
    private static void checkFolder(Path dir) {
        for (Path p : new Path[] {dir.getParent(), dir}) {
            if (Files.isSymbolicLink(p)) {
                throw new IllegalArgumentException(p + " is a link; JHarness doesn't write through it");
            }
            if (Files.exists(p, LinkOption.NOFOLLOW_LINKS) && !Files.isDirectory(p, LinkOption.NOFOLLOW_LINKS)) {
                throw new IllegalArgumentException(p + " isn't a folder");
            }
        }
    }
}
