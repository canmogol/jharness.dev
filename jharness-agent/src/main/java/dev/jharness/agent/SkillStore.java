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
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Supplier;

/**
 * Spec 122: {@code api.saveSkill}. A request is checked as loading would, then asked as a {@code CONFIG} change that shows
 * the whole skill: no mode or saved rule skips the question. The request is {@code SKILL.md} and {@code helpers.js}; other
 * files in the folder stay as they are. Project skills are saved only in a trusted project.
 */
final class SkillStore {

    static final Set<String> FIELDS = Set.of("name", "description", "body", "helpers", "scope");

    /** A checked save: the folder, the files to write ({@code helpers.js} absent to remove it), the question's text and summary. */
    record Change(Path dir, String name, String scope, Map<String, String> files, String text, String summary) {

        String shown() {
            return (scope.equals("user") ? "~/.jharness/skills/" : ".jharness/skills/") + name + "/";
        }

        ObjectNode detail() {
            return Json.object()
                    .put("path", shown())
                    .put("name", name)
                    .put("scope", scope)
                    .put("text", text);
        }
    }

    private final Path home;
    private final Path workspace;
    private final boolean trusted;
    private final DenyList deny;
    private final EventBus bus;
    private final Supplier<Origin> origin;

    SkillStore(Path home, Path workspace, boolean trusted, DenyList deny, EventBus bus, Supplier<Origin> origin) {
        this.home = home;
        this.workspace = workspace;
        this.trusted = trusted;
        this.deny = deny;
        this.bus = bus;
        this.origin = origin;
    }

    /** Checks a save request; throws {@link IllegalArgumentException} for a bad one (AC-08). */
    Change check(String json) {
        String example = "{name: \"release-notes\", description: \"…\", body: \"…\"}";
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
            if (!FIELDS.contains(k)) {
                throw new IllegalArgumentException(
                        "unknown field \"" + k + "\" (takes: " + String.join(", ", new TreeSet<>(FIELDS)) + ")");
            }
        }
        String name = q.path("name").asText("");
        if (!SkillLibrary.NAME.matcher(name).matches()) {
            throw new IllegalArgumentException(
                    "\"name\" uses lower-case letters, digits and '-', at most 40 (it's the folder's name)");
        }
        String scope = q.path("scope").asText(defaultScope(name));
        if (!scope.equals("project") && !scope.equals("user")) {
            throw new IllegalArgumentException("\"scope\" is project or user");
        }
        if (scope.equals("project") && dev.jharness.config.ProjectFolder.savesToUsers(home, workspace, "skills")) {
            // The workspace is the home folder: the file counts in every project, so the question names it as the
            // user's.
            scope = "user";
        }
        if (scope.equals("project") && !trusted) {
            throw new IllegalArgumentException(
                    "this project isn't trusted, so its skills don't load; use scope \"user\"");
        }
        for (String k : new String[] {"description", "body", "helpers"}) {
            if (q.hasNonNull(k) && !q.get(k).isTextual()) {
                throw new IllegalArgumentException("\"" + k + "\" must be a string");
            }
        }
        String description = q.path("description").asText("").strip();
        if (description.isEmpty()
                || description.length() > SkillLibrary.MAX_DESCRIPTION
                || description.contains("\n")) {
            throw new IllegalArgumentException("\"description\" says when to use the skill, in one line of 1 to "
                    + SkillLibrary.MAX_DESCRIPTION + " characters");
        }
        String body = q.path("body").asText("").strip();
        if (body.isEmpty()) {
            throw new IllegalArgumentException("\"body\" holds the skill's instructions, as Markdown");
        }
        Map<String, String> files = new LinkedHashMap<>();
        String md = "---\nname: " + name + "\ndescription: " + description + "\n---\n" + body + "\n";
        if (md.getBytes(StandardCharsets.UTF_8).length > SkillLibrary.MAX_SKILL_BYTES) {
            throw new IllegalArgumentException(
                    "SKILL.md would be larger than " + SkillLibrary.MAX_SKILL_BYTES / 1024 + " KB");
        }
        try {
            SkillLibrary.Front f = SkillLibrary.front(md);
            if (!f.description().equals(description)) {
                throw new IllegalArgumentException(
                        "\"description\" doesn't read back the same; leave out the quotes around it");
            }
        } catch (IOException e) {
            throw new IllegalArgumentException("the skill wouldn't load: " + e.getMessage());
        }
        files.put("SKILL.md", md);
        String helpers = q.path("helpers").asText("");
        if (!helpers.isBlank()) {
            if (helpers.getBytes(StandardCharsets.UTF_8).length > SkillLibrary.MAX_HELPERS_BYTES) {
                throw new IllegalArgumentException(
                        "\"helpers\" is larger than " + SkillLibrary.MAX_HELPERS_BYTES / 1024 + " KB");
            }
            files.put("helpers.js", helpers.endsWith("\n") ? helpers : helpers + "\n");
        }
        Path root = scope.equals("user") ? SkillLibrary.userFolder(home) : SkillLibrary.projectFolder(workspace);
        Path dir = root.resolve(name);
        DeniedDefinitions.refuse(
                DeniedDefinitions.of(deny, "skills", scope).refuses(dir, name, files.keySet(), SkillLibrary.FILES),
                "skill",
                name);
        checkFolders(root, dir);
        boolean exists = Files.isRegularFile(dir.resolve("SKILL.md"), LinkOption.NOFOLLOW_LINKS);
        StringBuilder text = new StringBuilder();
        files.forEach((f, t) -> text.append(f).append(":\n").append(t.strip()).append("\n\n"));
        if (exists
                && !files.containsKey("helpers.js")
                && Files.exists(dir.resolve("helpers.js"), LinkOption.NOFOLLOW_LINKS)) {
            text.append("helpers.js: removed");
        }
        String shown = (scope.equals("user") ? "~/.jharness/skills/" : ".jharness/skills/") + name + "/";
        return new Change(
                dir,
                name,
                scope,
                files,
                text.toString().strip(),
                (exists ? "replace" : "save") + " the skill " + name + " (" + shown + ")");
    }

    /** After the user's yes: writes the files, and says what happened, as JSON. */
    String apply(Change c) throws IOException {
        checkFolders(c.dir().getParent(), c.dir());
        String change = Files.exists(c.dir().resolve("SKILL.md"), LinkOption.NOFOLLOW_LINKS) ? "replaced" : "saved";
        Files.createDirectories(c.dir());
        checkFolders(c.dir().getParent(), c.dir());
        for (String f : new String[] {"SKILL.md", "helpers.js"}) {
            String text = c.files().get(f);
            if (text == null) {
                if (Files.isSymbolicLink(c.dir().resolve(f))) {
                    throw new IllegalArgumentException(f + " is a link; JHarness doesn't change it");
                }
                Files.deleteIfExists(c.dir().resolve(f));
            } else {
                write(c.dir().resolve(f), text);
            }
        }
        bus.publish(
                origin.get(),
                "skill.changed",
                Json.object().put("name", c.name()).put("scope", c.scope()).put("change", change));
        return Json.write(
                Json.object().put("skill", c.name()).put("change", change).put("path", c.shown()));
    }

    private static void write(Path f, String text) throws IOException {
        if (Files.exists(f, LinkOption.NOFOLLOW_LINKS) && !Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalArgumentException(f.getFileName() + " isn't a regular file");
        }
        Path tmp = Files.createTempFile(f.getParent(), "." + f.getFileName(), ".tmp");
        try {
            Files.writeString(tmp, text, StandardCharsets.UTF_8);
            try {
                Files.setPosixFilePermissions(tmp, PosixFilePermissions.fromString("rw-r--r--"));
            } catch (UnsupportedOperationException e) {
                // Not a POSIX file system.
            }
            Files.move(tmp, f, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } finally {
            Files.deleteIfExists(tmp);
        }
    }

    /**
     * The scope of a save that gives none: the project. When the project's skill of that name is on the deny list and the
     * user has one too, it is the user's.
     */
    private String defaultScope(String name) {
        boolean hidden = DeniedDefinitions.of(deny, "skills", "project")
                .refuses(
                        SkillLibrary.projectFolder(workspace).resolve(name),
                        name,
                        java.util.Set.of("SKILL.md"),
                        SkillLibrary.FILES);
        Path users = SkillLibrary.userFolder(home).resolve(name).resolve("SKILL.md");
        return hidden && Files.isRegularFile(users, LinkOption.NOFOLLOW_LINKS) ? "user" : "project";
    }

    /** The skills folder, its parent and the skill's folder must not be links, so a write can't land elsewhere. */
    private static void checkFolders(Path root, Path dir) {
        for (Path p : new Path[] {root.getParent(), root, dir}) {
            if (Files.isSymbolicLink(p)) {
                throw new IllegalArgumentException(p + " is a link; JHarness doesn't write through it");
            }
            if (Files.exists(p, LinkOption.NOFOLLOW_LINKS) && !Files.isDirectory(p, LinkOption.NOFOLLOW_LINKS)) {
                throw new IllegalArgumentException(p + " isn't a folder");
            }
        }
    }
}
