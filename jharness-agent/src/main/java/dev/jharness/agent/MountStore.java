package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.events.RealPath;
import dev.jharness.security.FilePolicy;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * Spec 082: read-only mounts changed during a session. {@code /mount} and {@code /unmount} (the user) and
 * {@code api.requestMount} (the model, after the user's yes) change the session's {@link FilePolicy} at once and save the
 * change in the project's settings (a trusted project) or the user's; the model is told in its next message.
 */
public final class MountStore {

    /** Where a mount lives: the project's settings, the user's, or only this session. */
    public enum Scope {
        PROJECT,
        USER,
        SESSION;

        public String wire() {
            return name().toLowerCase(Locale.ROOT);
        }
    }

    /** One mount and where it is saved. */
    public record Mount(Path path, Scope scope) {}

    private final Path home;
    private final Path workspace;
    private final boolean trusted;

    private final FilePolicy files;
    private final EventBus bus;
    private final Supplier<Origin> origin;
    private final Consumer<String> note;

    MountStore(
            Path home,
            Path workspace,
            boolean trusted,
            FilePolicy files,
            EventBus bus,
            Supplier<Origin> origin,
            Consumer<String> note) {
        this.home = home;
        this.workspace = workspace;
        this.trusted = trusted;
        this.files = files;
        this.bus = bus;
        this.origin = origin;
        this.note = note;
    }

    /**
     * The scope a mount is saved in when none is asked for: the project's settings when trusted, or the user's in the home
     * folder; else this session, as when the project's settings are a link, which a project could bring.
     */
    public Scope defaultScope() {
        if (!trusted || linked()) {
            return Scope.SESSION;
        }
        return dev.jharness.config.ProjectFolder.savesToUsers(home, workspace, "settings.json")
                ? Scope.USER
                : Scope.PROJECT;
    }

    /** Whether the project's settings file loads as its own: it isn't the user's, nor behind a link. */
    private boolean projectHasOwn() {
        return trusted && dev.jharness.config.ProjectFolder.loads(home, workspace, "settings.json");
    }

    /** Whether the project's settings file or its folder is a link, so nothing is saved there. */
    private boolean linked() {
        return dev.jharness.config.ProjectFolder.link(workspace, "settings.json") != null;
    }

    /** Why a mount lasts only this session by default, to tell the user; null when it is saved. */
    public String notSavedWhy() {
        return !trusted
                ? "This project isn't trusted"
                : linked() ? "This project's .jharness/settings.json is behind a link" : null;
    }

    /** The session's mounts and where each is saved. */
    public List<Mount> list() {
        List<Path> user = saved(Settings.userFile(home));
        List<Path> project = projectHasOwn() ? saved(Settings.projectFile(workspace)) : List.of();
        List<Mount> out = new ArrayList<>();
        for (Path p : files.mounts()) {
            out.add(new Mount(p, project.contains(p) ? Scope.PROJECT : user.contains(p) ? Scope.USER : Scope.SESSION));
        }
        return out;
    }

    /**
     * Checks a folder to mount and returns its real path; throws {@link IllegalArgumentException} with the reason. A mount
     * is an absolute folder that exists, outside the workspace, not {@code /}, not the home folder or above it, and not
     * {@code ~/.jharness}.
     */
    public Path check(String path) {
        if (path == null || path.isBlank()) {
            throw new IllegalArgumentException("give the folder's absolute path");
        }
        String p = path.strip();
        if (p.equals("~") || p.startsWith("~/")) {
            p = home + p.substring(1);
        }
        Path raw = Path.of(p);
        if (!raw.isAbsolute()) {
            throw new IllegalArgumentException(path + " must be an absolute path");
        }
        if (RealPath.reserved(raw)) {
            throw new IllegalArgumentException(
                    path + " starts with a name macOS keeps for itself; give the folder's plain path");
        }
        if (!Files.isDirectory(raw)) {
            throw new IllegalArgumentException(path + " is not a folder");
        }
        Path real;
        Path realWs;
        try {
            real = RealPath.of(raw);
            realWs = RealPath.of(workspace);
        } catch (IOException e) {
            throw new IllegalArgumentException("can't read " + path + ": " + e.getMessage());
        }
        String tooWide = tooWide(real, home);
        if (tooWide != null) {
            throw new IllegalArgumentException(tooWide);
        }
        if (real.startsWith(realWs)) {
            throw new IllegalArgumentException(real + " is in the workspace, which the agent can already read");
        }
        // Spec 212 (D-248): nor one in or holding any JHarness folder (the user's too, ignoring case, through links).
        var own = files.jharnessFolder(real, true);
        if (own.isPresent()) {
            throw new IllegalArgumentException(
                    real + (files.jharnessFolder(real, false).isPresent() ? " is in" : " holds")
                            + " JHarness's own folder " + own.get() + ", which the agent can't read");
        }
        var credential = files.credential(real, false);
        if (credential.isPresent()) {
            throw new IllegalArgumentException(real + " is in " + credential.get()
                    + ", a credential file or folder JHarness hides from the agent and every process");
        }
        return real;
    }

    /**
     * Why a folder is never mounted, by {@code /mount} or by {@code files.mounts} in the settings (D-115): it is the whole
     * file system, or a home or a folder that holds one; null when it is neither. Both the session's home and the user's own
     * count, by each path macOS shows them at and wherever the disk says that the folder is the same.
     *
     * @param real the folder's real path
     */
    static String tooWide(Path real, Path home) {
        if (real.getParent() == null) {
            return real + " is the whole file system; mount the folders the agent needs instead";
        }
        String user = System.getProperty("user.home", "");
        for (Path h : user.startsWith("/") ? List.of(home, Path.of(user)) : List.of(home)) {
            Path at = RealPath.orAbsolute(h);
            List<Path> holding = new ArrayList<>();
            for (Path up = at; up != null; up = up.getParent()) {
                holding.add(up);
            }
            if (RealPath.names(at).stream().anyMatch(n -> n.startsWith(real))
                    || holding.contains(new RealPath.Places(holding).by(real))) {
                return real + " holds your home folder; mount a project folder inside it instead";
            }
        }
        return null;
    }

    /** What {@link #add} did: the scope the mount got, and the words for the user or the model. */
    public record Added(Scope scope, String said) {}

    /**
     * Adds a mount now and saves it in {@code scope}, and only there. When it can't be saved there, it lasts this session
     * and the words say why: the folder is readable, and nothing is saved for more projects than the user agreed to.
     */
    public synchronized Added add(Path real, Scope scope, String by) {
        if (scope == Scope.PROJECT && !trusted) {
            throw new IllegalArgumentException(
                    "this project isn't trusted, so its settings can't add mounts; use --user or --session");
        }
        boolean added = files.addMount(real);
        String notSaved = null;
        if (scope != Scope.SESSION) {
            try {
                if (scope == Scope.PROJECT && defaultScope() == Scope.USER) {
                    throw new IOException("the project's settings are now the ones for every project");
                }
                save(scope == Scope.USER ? Settings.userFile(home) : Settings.projectFile(workspace), real, true);
            } catch (IOException | IllegalArgumentException e) {
                notSaved = String.valueOf(e.getMessage());
                scope = Scope.SESSION;
            }
        }
        if (!added && scope == Scope.SESSION) {
            return new Added(
                    scope, real + " is already mounted" + (notSaved == null ? "." : "; it wasn't saved: " + notSaved));
        }
        bus.publish(
                origin.get(),
                "files.mount_changed",
                Json.object()
                        .put("path", real.toString())
                        .put("scope", scope.wire())
                        .put("change", "added")
                        .put("by", by));
        note.accept("[" + (by.equals("user") ? "The user" : "With the user's yes, you") + " mounted " + real
                + " read-only: read files there by their absolute path.]");
        return new Added(
                scope,
                "Mounted " + real + " read-only" + where(scope)
                        + (notSaved == null ? "." : "; it wasn't saved: " + notSaved));
    }

    /** Removes a mount now and from the settings that hold it; returns what happened. */
    public synchronized String remove(String path, String by) throws IOException {
        Path real = resolve(path);
        boolean removed = files.removeMount(real);
        List<String> from = new ArrayList<>();
        Path project = Settings.projectFile(workspace);
        if (projectHasOwn() && save(project, real, false)) {
            from.add(".jharness/settings.json");
        }
        if (save(Settings.userFile(home), real, false)) {
            from.add("~/.jharness/settings.json");
        }
        if (!removed && from.isEmpty()) {
            throw new IllegalArgumentException(path + " isn't mounted");
        }
        bus.publish(
                origin.get(),
                "files.mount_changed",
                Json.object()
                        .put("path", real.toString())
                        .put(
                                "scope",
                                from.isEmpty()
                                        ? "session"
                                        : from.size() == 2
                                                ? "project,user"
                                                : from.getFirst().startsWith("~") ? "user" : "project")
                        .put("change", "removed")
                        .put("by", by));
        note.accept("[The user unmounted " + real + ": its files can't be read any more.]");
        return "Unmounted " + real + (from.isEmpty() ? "" : "; removed from " + String.join(" and ", from)) + ".";
    }

    private Path resolve(String path) {
        String p = path.strip();
        if (p.equals("~") || p.startsWith("~/")) {
            p = home + p.substring(1);
        }
        Path raw = Path.of(p);
        try {
            return RealPath.of(raw);
        } catch (IOException e) {
            return raw.toAbsolutePath().normalize();
        }
    }

    private static String where(Scope scope) {
        return switch (scope) {
            case PROJECT -> ", saved in .jharness/settings.json";
            case USER -> ", saved in ~/.jharness/settings.json for every project";
            case SESSION -> " for this session";
        };
    }

    /** The mounts a settings file lists, as real paths; empty when it has none or can't be read. */
    private static List<Path> saved(Path file) {
        List<Path> out = new ArrayList<>();
        try {
            if (!Files.isRegularFile(file)) {
                return out;
            }
            JsonNode m = Json.parse(Files.readString(file, StandardCharsets.UTF_8))
                    .path("files")
                    .path("mounts");
            for (JsonNode n : m) {
                try {
                    out.add(RealPath.of(Path.of(n.asText())));
                } catch (IOException | RuntimeException e) {
                    out.add(Path.of(n.asText()));
                }
            }
        } catch (IOException | RuntimeException e) {
            // Unreadable settings were reported at start.
        }
        return out;
    }

    /**
     * Adds ({@code add}) or removes a mount in a settings file, keeping every other setting; written atomically.
     *
     * @return whether the file changed
     */
    private static boolean save(Path file, Path real, boolean add) throws IOException {
        if (Files.isSymbolicLink(file) || Files.isSymbolicLink(file.getParent())) {
            throw new IllegalArgumentException(file + " is a link; JHarness doesn't write through it");
        }
        ObjectNode root;
        if (Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
            try {
                root = Json.parseObject(Files.readString(file, StandardCharsets.UTF_8));
            } catch (IllegalArgumentException e) {
                throw new IllegalArgumentException(file + " isn't valid JSON, so it wasn't changed: " + e.getMessage());
            }
        } else {
            if (!add) {
                return false;
            }
            root = Json.object();
        }
        JsonNode f = root.get("files");
        ObjectNode filesNode = f instanceof ObjectNode o ? o : root.putObject("files");
        JsonNode m = filesNode.get("mounts");
        ArrayNode mounts = m instanceof ArrayNode a ? a : filesNode.putArray("mounts");
        boolean changed = false;
        if (add) {
            boolean there = false;
            for (JsonNode n : mounts) {
                there |= same(n.asText(), real);
            }
            if (!there) {
                mounts.add(real.toString());
                changed = true;
            }
        } else {
            for (int i = mounts.size() - 1; i >= 0; i--) {
                if (same(mounts.get(i).asText(), real)) {
                    mounts.remove(i);
                    changed = true;
                }
            }
        }
        if (!changed) {
            return false;
        }
        Files.createDirectories(file.getParent());
        Path tmp = Files.createTempFile(file.getParent(), "settings", ".tmp");
        try {
            Files.writeString(
                    tmp,
                    Json.MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(root) + "\n",
                    StandardCharsets.UTF_8);
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } finally {
            Files.deleteIfExists(tmp);
        }
        return true;
    }

    private static boolean same(String entry, Path real) {
        try {
            return RealPath.of(Path.of(entry)).equals(real) || Path.of(entry).equals(real);
        } catch (IOException | RuntimeException e) {
            return Path.of(entry).equals(real);
        }
    }
}
