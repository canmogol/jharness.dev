package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.security.DenyList;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.function.Supplier;

/**
 * Spec 069: {@code api.commands}, {@code api.saveCommand} and {@code api.deleteCommand}. A request is checked first, so the
 * user is asked only about a change that can be made; the change is made after the gate's yes ({@code CONFIG} kind: always
 * asked). The project's commands are saved only in a trusted project, since an untrusted one doesn't load them.
 */
final class CommandStore {

    /** A checked change: the file, the question's summary and text, and the request. */
    record Change(Path file, String name, String kind, String scope, String text, boolean delete, String summary) {

        ObjectNode detail() {
            return Json.object()
                    .put("path", shown())
                    .put("name", name)
                    .put("scope", scope)
                    .put("text", text);
        }

        String shown() {
            return (scope.equals("user") ? "~/.jharness/commands/" : ".jharness/commands/") + name + "." + kind;
        }
    }

    private final Path home;
    private final Path workspace;
    private final boolean trusted;
    private final DenyList deny;
    private final Supplier<CommandRunner> runner;
    private final Runnable reload;
    private final EventBus bus;
    private final Supplier<dev.jharness.events.Origin> origin;

    CommandStore(
            Path home,
            Path workspace,
            boolean trusted,
            DenyList deny,
            Supplier<CommandRunner> runner,
            Runnable reload,
            EventBus bus,
            Supplier<dev.jharness.events.Origin> origin) {
        this.home = home;
        this.workspace = workspace;
        this.trusted = trusted;
        this.deny = deny;
        this.runner = runner;
        this.reload = reload;
        this.bus = bus;
        this.origin = origin;
    }

    /** {@code api.commands()}: every loaded command. */
    String list() {
        var o = Json.object();
        var a = o.putArray("commands");
        CommandRunner r = runner.get();
        r.commands()
                .values()
                .forEach(c -> a.addObject()
                        .put("name", c.name())
                        .put("command", "/c-" + c.name())
                        .put("kind", c.kind())
                        .put("source", c.source())
                        .put("description", c.description()));
        // Spec 079: files that didn't load, apart from the commands, so the model can fix them.
        var e = o.putArray("errors");
        r.errors().forEach((f, why) -> e.addObject().put("path", f).put("error", why));
        return Json.write(o);
    }

    /** Checks a save ({@code delete} false) or delete request; throws {@link IllegalArgumentException} for a bad one. */
    Change check(String json, boolean delete, dev.jharness.security.PermissionGate gate) {
        JsonNode q;
        try {
            q = Json.parse(json);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("expected an object such as {name: \"review\", text: \"…\"}");
        }
        if (!q.isObject()) {
            throw new IllegalArgumentException("expected an object such as {name: \"review\", text: \"…\"}");
        }
        for (var it = q.fieldNames(); it.hasNext(); ) {
            String k = it.next();
            if (!(delete ? java.util.Set.of("name", "scope") : java.util.Set.of("name", "text", "kind", "scope"))
                    .contains(k)) {
                throw new IllegalArgumentException("unknown field \"" + k + "\"");
            }
        }
        String name = q.path("name").asText("");
        if (name.startsWith("c-")) {
            name = name.substring(2);
        }
        if (!CommandRunner.NAME.matcher(name).matches()) {
            throw new IllegalArgumentException(
                    "\"name\" uses lower-case letters, digits and '-', starting with a letter, at most 40 (it becomes /c-NAME)");
        }
        String scope = q.path("scope").asText(defaultScope(name, q.path("kind").asText("md"), delete));
        if (!scope.equals("project") && !scope.equals("user")) {
            throw new IllegalArgumentException("\"scope\" is project or user");
        }
        if (scope.equals("project") && dev.jharness.config.ProjectFolder.savesToUsers(home, workspace, "commands")) {
            // The workspace is the home folder: the file counts in every project, so the question names it as the
            // user's.
            scope = "user";
        }
        if (scope.equals("project") && !trusted) {
            throw new IllegalArgumentException(
                    "this project isn't trusted, so its commands don't load; use scope \"user\"");
        }
        DeniedDefinitions denied = DeniedDefinitions.of(deny, "commands", scope);
        Path dir = scope.equals("user") ? CommandRunner.userFolder(home) : CommandRunner.projectFolder(workspace);
        checkFolder(dir);
        if (delete) {
            DeniedDefinitions.refuse(denied.names(name + ".md") && denied.names(name + ".js"), "command", name);
            for (String kind : new String[] {"md", "js"}) {
                if (denied.names(name + "." + kind)) {
                    continue; // As if it weren't there: it doesn't load.
                }
                Path f = dir.resolve(name + "." + kind);
                if (Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
                    String text;
                    try {
                        text = Files.readString(f, StandardCharsets.UTF_8);
                    } catch (IOException e) {
                        text = "";
                    }
                    Change c = new Change(f, name, kind, scope, text, true, null);
                    return new Change(f, name, kind, scope, text, true, "delete /c-" + name + " (" + c.shown() + ")");
                }
            }
            throw new IllegalArgumentException(
                    "there is no " + (q.has("scope") ? scope + " " : "") + "command " + name);
        }
        String kind = q.path("kind").asText("md");
        if (!kind.equals("md") && !kind.equals("js")) {
            throw new IllegalArgumentException("\"kind\" is md (a prompt) or js (a run(args) function)");
        }
        DeniedDefinitions.refuse(denied.names(name + "." + kind), "command", name);
        if (!q.path("text").isTextual() || q.path("text").asText().isBlank()) {
            throw new IllegalArgumentException("\"text\" is the command file's content");
        }
        String text = q.path("text").asText();
        if (text.getBytes(StandardCharsets.UTF_8).length > CommandRunner.MAX_FILE_BYTES) {
            throw new IllegalArgumentException("\"text\" is larger than 64 KB");
        }
        Path f = dir.resolve(name + "." + kind);
        Path other = dir.resolve(name + "." + (kind.equals("md") ? "js" : "md"));
        // A message about the other file would tell that there is one; a hidden one doesn't load beside this.
        if (!denied.names(String.valueOf(other.getFileName())) && Files.exists(other, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalArgumentException(
                    other.getFileName() + " already defines /c-" + name + "; delete it first");
        }
        if (Files.exists(f, LinkOption.NOFOLLOW_LINKS) && !Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalArgumentException(f.getFileName() + " isn't a regular file");
        }
        try {
            runner.get().check(name, kind, f, text, gate);
        } catch (IOException e) {
            throw new IllegalArgumentException("the command wouldn't load: " + e.getMessage());
        }
        boolean replaces = Files.exists(f, LinkOption.NOFOLLOW_LINKS);
        Change c = new Change(f, name, kind, scope, text, false, null);
        return new Change(
                f,
                name,
                kind,
                scope,
                text,
                false,
                (replaces ? "replace" : "save") + " /c-" + name + " (" + c.shown() + ")");
    }

    /** After the user's yes: makes the change, reloads the commands and says what happened, as JSON. */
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
        reload.run();
        bus.publish(
                origin.get(),
                "command.changed",
                Json.object()
                        .put("name", c.name())
                        .put("scope", c.scope())
                        .put("kind", c.kind())
                        .put("change", change));
        var r = Json.object()
                .put("command", "/c-" + c.name())
                .put("change", change)
                .put("path", c.shown());
        CommandRunner now = runner.get();
        String err = now.errors().get(c.shown());
        if (err != null) {
            r.put("error", err);
        }
        return Json.write(r);
    }

    /**
     * The scope of a call that gives none: the project, but for a delete where only the user has one. A project's own on the
     * deny list is left out, so that the user's of the same name can be saved and deleted.
     */
    private String defaultScope(String name, String saved, boolean delete) {
        DeniedDefinitions project = DeniedDefinitions.of(deny, "commands", "project");
        if (!delete && !project.names(name + "." + saved)) {
            return "project";
        }
        for (String kind : new String[] {"md", "js"}) {
            if (delete
                    && trusted
                    && !project.names(name + "." + kind)
                    && Files.isRegularFile(
                            CommandRunner.projectFolder(workspace).resolve(name + "." + kind),
                            LinkOption.NOFOLLOW_LINKS)) {
                return "project";
            }
        }
        for (String kind : new String[] {"md", "js"}) {
            if (Files.isRegularFile(
                    CommandRunner.userFolder(home).resolve(name + "." + kind), LinkOption.NOFOLLOW_LINKS)) {
                return "user";
            }
        }
        return trusted || !delete ? "project" : "user";
    }

    /** The commands folder and its parent must not be links, so a write can't land elsewhere. */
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
