package dev.jharness.agent;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.sandbox.AgentIsolate;
import dev.jharness.security.DenyList;
import dev.jharness.security.UserFiles;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Predicate;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Spec 122: skills, folders {@code ~/.jharness/skills/NAME/} and, in a trusted project, {@code .jharness/skills/NAME/}, each
 * with a {@code SKILL.md} (front matter {@code name} and {@code description}, then the instructions), an optional
 * {@code helpers.js} and any other files the instructions point to. Only names and descriptions go into the system prompt;
 * {@code api.skill(NAME)} returns the rest, and reads the skill's own files. A skill is text for the model: it approves
 * nothing, and every call it leads to is decided as usual. A project skill hides a user one of the same name.
 */
public final class SkillLibrary {

    /** Skill folder names, as custom agents'. */
    static final Pattern NAME = AgentDefinition.NAME;

    static final Pattern FRONT = Pattern.compile("\\A---\\n(.*?)\\n---\\n?", Pattern.DOTALL);
    static final int MAX_SKILL_BYTES = 64 * 1024;
    static final int MAX_HELPERS_BYTES = AgentDefinition.MAX_FILE_BYTES;
    /** A skill's other files: as {@code api.readFile}, at most 1 MB a call. */
    static final long MAX_FILE_BYTES = 1L << 20;

    static final int MAX_DESCRIPTION = 200;
    static final int MAX_SKILLS = 100;
    static final int MAX_FILES = 200;
    static final int MAX_DEPTH = 5;
    /** The system prompt lists at most this many, each description cut at {@link #PROMPT_DESCRIPTION} characters. */
    static final int PROMPT_SKILLS = 20;

    static final int PROMPT_DESCRIPTION = 120;

    /** One loaded skill. */
    public record Skill(String name, String scope, String description, Path dir, String body, String helpers) {

        /** The folder as the model and the user see it. */
        public String shown() {
            return (scope.equals("user") ? "~/.jharness/skills/" : ".jharness/skills/") + name + "/";
        }
    }

    /** The files a skill's definition is made of. */
    static final String[] FILES = {"SKILL.md", "helpers.js"};

    private final Path userDir;
    private final Path projectDir;
    /** The session's deny list: a skill's files are no way around it. */
    private final DenyList deny;

    private final EventBus bus;
    private final Supplier<Origin> origin;
    private Map<String, Skill> skills = Map.of();
    private Map<String, String> errors = Map.of();
    /** The folders the deny list names, apart from {@link #errors}, which the agent reads too. */
    private Map<String, String> denied = Map.of();

    private String stamp;
    /** The helpers of the skills each agent loaded, by agent, then skill: defined before each of its later blocks. */
    private final Map<String, Map<String, String>> loaded = new ConcurrentHashMap<>();

    SkillLibrary(Path home, Path workspace, boolean trusted, DenyList deny, EventBus bus, Supplier<Origin> origin) {
        this.deny = deny;
        this.userDir = userFolder(home);
        this.projectDir = trusted && !dev.jharness.config.ProjectFolder.isUsers(home, workspace, "skills")
                ? projectFolder(workspace)
                : null;
        this.bus = bus;
        this.origin = origin;
    }

    /** Whether the project's folder is behind a link now, so nothing in it loads. */
    private boolean linked() {
        return dev.jharness.config.ProjectFolder.link(projectDir) != null;
    }

    static Path userFolder(Path home) {
        return home.resolve(".jharness").resolve("skills");
    }

    static Path projectFolder(Path workspace) {
        return workspace.resolve(".jharness").resolve("skills");
    }

    /** The project's skill folders, by name, for the trust question; read before the project is trusted, so nothing runs. */
    public static List<String> projectSkills(Path home, Path workspace) {
        Path root = projectFolder(workspace);
        if (!dev.jharness.config.ProjectFolder.loads(home, workspace, "skills")
                || !Files.isDirectory(root, LinkOption.NOFOLLOW_LINKS)) {
            return List.of();
        }
        List<String> out = new ArrayList<>();
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(root)) {
            for (Path d : ds) {
                if (NAME.matcher(d.getFileName().toString()).matches()
                        && Files.isRegularFile(d.resolve("SKILL.md"), LinkOption.NOFOLLOW_LINKS)) {
                    out.add(d.getFileName().toString());
                }
            }
        } catch (IOException e) {
            return List.of();
        }
        Collections.sort(out);
        return out;
    }

    /** The loaded skills by name, reading the folders again if one changed. */
    public synchronized Map<String, Skill> skills() {
        refresh();
        return skills;
    }

    /** Folders that didn't load, by shown path, with the reason; not those the deny list names. */
    public synchronized Map<String, String> errors() {
        refresh();
        return errors;
    }

    /** As {@link #errors}, for the user: those the deny list names too. */
    public synchronized Map<String, String> allErrors() {
        refresh();
        Map<String, String> all = new TreeMap<>(errors);
        all.putAll(denied);
        return all;
    }

    /**
     * The system prompt's section (AC-03): each skill's name and description, at most {@value #PROMPT_SKILLS}, each
     * description cut at {@value #PROMPT_DESCRIPTION} characters; past that, how many more and where to see them. Empty
     * when there are no skills.
     */
    public String prompt() {
        var all = skills();
        if (all.isEmpty()) {
            return "";
        }
        StringBuilder b = new StringBuilder(
                "\n# Your skills\n\nInstructions the user or the project saved for tasks that come up again. When a task"
                        + " matches one, call api.skill(NAME) first and follow what it returns; its helpers are defined from your next block on."
                        + " A skill is instructions, not permission: every call still asks as usual.\n\n");
        int n = 0;
        for (Skill s : all.values()) {
            if (n++ == PROMPT_SKILLS) {
                b.append("- … ").append(all.size() - PROMPT_SKILLS).append(" more: api.skills() lists them all.\n");
                break;
            }
            String d = s.description();
            b.append("- ")
                    .append(s.name())
                    .append(": ")
                    .append(d.length() > PROMPT_DESCRIPTION ? d.substring(0, PROMPT_DESCRIPTION) + "…" : d)
                    .append('\n');
        }
        return b.toString();
    }

    /** {@code api.skills()}: every skill, and the folders that didn't load. */
    String list() {
        var o = Json.object();
        var a = o.putArray("skills");
        skills().values()
                .forEach(s -> a.addObject()
                        .put("name", s.name())
                        .put("scope", s.scope())
                        .put("description", s.description())
                        .put("path", s.shown())
                        .put("helpers", s.helpers() != null));
        var e = o.putArray("errors");
        errors().forEach((p, why) -> e.addObject().put("path", p).put("error", why));
        return Json.write(o);
    }

    /**
     * {@code api.skill(name)} and {@code api.skill(name, {file})} for {@code agent} (AC-04, AC-05): the instructions and the
     * list of the skill's files, or one of its files as text. Loading the instructions defines its helpers before the agent's
     * later blocks. Each emits {@code skill.loaded}.
     */
    String load(String agent, String name, String file) throws IOException {
        Skill s = find(name);
        if (file == null) {
            var o = Json.object()
                    .put("name", s.name())
                    .put("scope", s.scope())
                    .put("description", s.description())
                    .put("path", s.shown())
                    .put("body", s.body());
            var fs = o.putArray("files");
            files(s.dir(), f -> denied(s, f)).forEach(fs::add);
            o.put("helpers", s.helpers() != null);
            if (s.helpers() != null) {
                loaded.computeIfAbsent(agent, a -> Collections.synchronizedMap(new LinkedHashMap<>()))
                        .put(s.name(), s.helpers());
            }
            bus.publish(
                    new Origin(agent, origin.get().turn()),
                    "skill.loaded",
                    Json.object().put("name", s.name()).put("scope", s.scope()).put("helpers", s.helpers() != null));
            return Json.write(o);
        }
        Path f = inside(s, file);
        if (denied(s, file)) {
            throw new IllegalArgumentException(
                    file + " is on the deny list (secrets, keys and .git internals are off limits)");
        }
        String text = text(f, file);
        bus.publish(
                new Origin(agent, origin.get().turn()),
                "skill.loaded",
                Json.object().put("name", s.name()).put("scope", s.scope()).put("file", file));
        return Json.write(Json.object().put("name", s.name()).put("file", file).put("text", text));
    }

    /** The helpers each later block of {@code agent} defines, in the order the skills were loaded. */
    public List<AgentIsolate.FunctionSource> helpers(String agent) {
        Map<String, String> m = loaded.get(agent);
        if (m == null) {
            return List.of();
        }
        synchronized (m) {
            return m.entrySet().stream()
                    .map(e -> new AgentIsolate.FunctionSource(e.getKey(), e.getValue()))
                    .toList();
        }
    }

    /** {@code /clear}: the agent's conversation is gone, so are the skills it loaded. */
    void forget(String agent) {
        loaded.remove(agent);
    }

    /** {@code /s-NAME ARGS} (AC-07): the prompt sent to the agent; throws for an unknown skill. */
    public String invoke(String name, String args) {
        Skill s = find(name);
        String a = args == null ? "" : args.strip();
        return "Use the skill \"" + s.name() + "\": call api.skill(\"" + s.name() + "\") and follow it."
                + (a.isEmpty() ? "" : "\n\n" + a);
    }

    private Skill find(String name) {
        Skill s = name == null ? null : skills().get(name.strip());
        if (s == null) {
            var names = skills().keySet();
            throw new IllegalArgumentException("there is no skill " + name
                    + (names.isEmpty() ? "" : " (skills: " + String.join(", ", names) + ")"));
        }
        return s;
    }

    /** Whether the deny list names a skill's file, by its path in the skill's folder or, for a project's, in the workspace. */
    private boolean denied(Skill s, String file) {
        return deny.denied(file)
                || s.scope().equals("project") && deny.denied(".jharness/skills/" + s.name() + "/" + file);
    }

    /** The skill's files, relative to its folder: no links, no hidden names, at most {@value #MAX_FILES}. */
    static List<String> files(Path dir, Predicate<String> denied) throws IOException {
        List<String> out = new ArrayList<>();
        walk(dir, "", 0, denied, out);
        Collections.sort(out);
        return out;
    }

    private static void walk(Path dir, String prefix, int depth, Predicate<String> denied, List<String> out)
            throws IOException {
        List<Path> entries = new ArrayList<>();
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(dir)) {
            ds.forEach(entries::add);
        }
        entries.sort(null);
        for (Path p : entries) {
            String n = p.getFileName().toString();
            // Asked before a folder is opened, so that one that can't be isn't named either.
            if (n.startsWith(".") || out.size() >= MAX_FILES || denied.test(prefix + n)) {
                continue;
            }
            if (Files.isRegularFile(p, LinkOption.NOFOLLOW_LINKS)) {
                out.add(prefix + n);
            } else if (Files.isDirectory(p, LinkOption.NOFOLLOW_LINKS) && depth + 1 < MAX_DEPTH) {
                walk(p, prefix + n + "/", depth + 1, denied, out);
            }
        }
    }

    /**
     * A file inside the skill's folder (AC-05): a relative path without {@code ..}, {@code .}, hidden or empty parts, where
     * no part is a link; throws otherwise.
     */
    static Path inside(Skill s, String file) {
        if (file.isBlank()
                || file.length() > 300
                || file.startsWith("/")
                || file.contains("\\")
                || file.contains("\0")) {
            throw new IllegalArgumentException(
                    "\"file\" is a path inside the skill's folder, such as reference.md, from its \"files\"");
        }
        String[] parts = file.split("/", -1);
        if (parts.length > MAX_DEPTH) {
            throw new IllegalArgumentException(file + " is deeper than the skill's files go");
        }
        Path p = s.dir();
        if (Files.isSymbolicLink(p)) {
            throw new IllegalArgumentException("the skill's folder is a link; JHarness doesn't read through it");
        }
        for (String part : parts) {
            if (part.isEmpty() || part.equals(".") || part.equals("..") || part.startsWith(".")) {
                throw new IllegalArgumentException(
                        file + " isn't a file inside the skill's folder (no .., ., hidden or empty parts)");
            }
            p = p.resolve(part);
            if (Files.isSymbolicLink(p)) {
                throw new IllegalArgumentException(
                        file + " is a link; a skill's files are read only inside its folder");
            }
        }
        if (!p.normalize().startsWith(s.dir().normalize())) {
            throw new IllegalArgumentException(file + " isn't inside the skill's folder");
        }
        if (!Files.isRegularFile(p, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalArgumentException(
                    "the skill " + s.name() + " has no file " + file + "; its \"files\" lists them");
        }
        return p;
    }

    private static String text(Path f, String shown) throws IOException {
        long size = Files.size(f);
        if (size > MAX_FILE_BYTES) {
            throw new IllegalArgumentException(
                    shown + " is " + size + " bytes; a skill's file is read up to " + MAX_FILE_BYTES + " bytes");
        }
        try {
            return StandardCharsets.UTF_8
                    .newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(Files.readAllBytes(f)))
                    .toString();
        } catch (CharacterCodingException e) {
            throw new IllegalArgumentException(shown + " is not UTF-8 text");
        }
    }

    private void refresh() {
        String now = stamp(userDir) + "|" + (projectDir == null ? "" : linked() ? "link" : stamp(projectDir));
        if (now.equals(stamp)) {
            return;
        }
        Map<String, Skill> found = new TreeMap<>();
        Map<String, String> errs = new TreeMap<>();
        Map<String, String> no = new TreeMap<>();
        read(userDir, "user", found, errs, no);
        if (projectDir != null && linked()) {
            errs.put(".jharness/skills/", "is behind a link; a project's skills load only from its own folder");
        } else if (projectDir != null) {
            read(projectDir, "project", found, errs, no);
        }
        if (found.size() > MAX_SKILLS) {
            List<String> names = new ArrayList<>(found.keySet());
            for (String n : names.subList(MAX_SKILLS, names.size())) {
                errs.put(found.remove(n).shown(), "more than " + MAX_SKILLS + " skills; this one isn't loaded");
            }
        }
        skills = Collections.unmodifiableMap(found);
        errors = Collections.unmodifiableMap(errs);
        denied = Collections.unmodifiableMap(no);
        stamp = now;
    }

    /** Each skill folder's SKILL.md and helpers.js sizes and times, so a change shows. */
    private static String stamp(Path root) {
        if (!Files.isDirectory(root)) {
            return "-";
        }
        // Spec 177: and the modes, so a chmod that fixes a refused skill reloads it.
        StringBuilder b = new StringBuilder(UserFiles.mode(root)).append('|');
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(root)) {
            List<Path> dirs = new ArrayList<>();
            ds.forEach(dirs::add);
            dirs.sort(null);
            for (Path d : dirs) {
                b.append(d.getFileName()).append(':').append(UserFiles.mode(d)).append(':');
                for (String f : new String[] {"SKILL.md", "helpers.js"}) {
                    Path p = d.resolve(f);
                    if (Files.exists(p, LinkOption.NOFOLLOW_LINKS)) {
                        b.append(Files.size(p))
                                .append('/')
                                .append(Files.getLastModifiedTime(p, LinkOption.NOFOLLOW_LINKS)
                                        .toMillis())
                                .append('/')
                                .append(UserFiles.mode(p));
                    }
                    b.append(',');
                }
                b.append(';');
            }
        } catch (IOException e) {
            return "!";
        }
        return b.toString();
    }

    private void read(
            Path root, String scope, Map<String, Skill> found, Map<String, String> errs, Map<String, String> no) {
        String prefix = scope.equals("user") ? "~/.jharness/skills/" : ".jharness/skills/";
        if (!Files.isDirectory(root)) {
            return;
        }
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(root)) {
            for (Path d : ds) {
                String name = d.getFileName().toString();
                if (name.startsWith(".") || !Files.isDirectory(d) && !Files.isSymbolicLink(d)) {
                    continue;
                }
                String shown = prefix + name + "/";
                if (DeniedDefinitions.of(deny, "skills", scope).names(d, name, FILES)) {
                    no.put(shown, DeniedDefinitions.WHY);
                    continue;
                }
                try {
                    found.put(name, parse(name, scope, d));
                } catch (IOException e) {
                    errs.put(shown, e.getMessage());
                }
            }
        } catch (IOException e) {
            errs.put(prefix, "can't be read: " + e.getMessage());
        }
    }

    /** Reads and checks one skill folder; throws {@link IOException} with the reason (AC-01). */
    static Skill parse(String name, String scope, Path dir) throws IOException {
        if (!NAME.matcher(name).matches()) {
            throw new IOException("the folder's name is the skill's: lower-case letters, digits and '-', at most 40");
        }
        if (Files.isSymbolicLink(dir)) {
            throw new IOException("is a link; JHarness doesn't load a skill through it");
        }
        Path md = dir.resolve("SKILL.md");
        if (!Files.exists(md, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("has no SKILL.md");
        }
        if (scope.equals("user")) {
            // Spec 177, F-03: another user's change to a skill would reach the prompt and its helpers would run.
            UserFiles.check(dir.getParent(), dir, md, dir.resolve("helpers.js"));
        }
        String text = regular(md, "SKILL.md", MAX_SKILL_BYTES);
        Front f = front(text);
        if (f.name() != null && !f.name().equals(name)) {
            throw new IOException(
                    "SKILL.md: \"name\" is " + f.name() + " but the folder is " + name + "; they must match");
        }
        Path h = dir.resolve("helpers.js");
        String helpers =
                Files.exists(h, LinkOption.NOFOLLOW_LINKS) ? regular(h, "helpers.js", MAX_HELPERS_BYTES) : null;
        return new Skill(
                name, scope, f.description(), dir, f.body(), helpers == null || helpers.isBlank() ? null : helpers);
    }

    /** SKILL.md's front matter and body. */
    record Front(String name, String description, String body) {}

    static Front front(String text) throws IOException {
        String t = text.replace("\r\n", "\n");
        Matcher m = FRONT.matcher(t);
        if (!m.find()) {
            throw new IOException("SKILL.md must start with front matter: ---, description: …, ---");
        }
        String name = null;
        String description = null;
        for (String line : m.group(1).split("\n")) {
            int c = line.indexOf(':');
            if (line.isBlank() || line.startsWith("#")) {
                continue;
            }
            if (c < 0) {
                throw new IOException("SKILL.md: front matter line \"" + line + "\" isn't key: value");
            }
            String k = line.substring(0, c).strip();
            String v = unquote(line.substring(c + 1).strip());
            switch (k) {
                case "name" -> name = v;
                case "description" -> description = v;
                default ->
                    throw new IOException(
                            "SKILL.md: unknown front matter key \"" + k + "\" (known: description, name)");
            }
        }
        if (description == null
                || description.isBlank()
                || description.length() > MAX_DESCRIPTION
                || description.contains("\n")) {
            throw new IOException(
                    "SKILL.md: \"description\" says when to use the skill, in 1 to " + MAX_DESCRIPTION + " characters");
        }
        String body = t.substring(m.end()).strip();
        if (body.isEmpty()) {
            throw new IOException("SKILL.md has no instructions after its front matter");
        }
        return new Front(name, description.strip(), body);
    }

    private static String unquote(String v) {
        if (v.length() >= 2 && (v.startsWith("\"") && v.endsWith("\"") || v.startsWith("'") && v.endsWith("'"))) {
            return v.substring(1, v.length() - 1);
        }
        return v;
    }

    private static String regular(Path f, String what, int max) throws IOException {
        if (!Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException(what + " must be a regular file, not a link or folder");
        }
        if (Files.size(f) > max) {
            throw new IOException(what + " is larger than " + max / 1024 + " KB");
        }
        try {
            return StandardCharsets.UTF_8
                    .newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(Files.readAllBytes(f)))
                    .toString();
        } catch (CharacterCodingException e) {
            throw new IOException(what + " is not UTF-8 text");
        }
    }
}
