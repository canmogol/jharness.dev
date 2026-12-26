package dev.jharness.security;

import dev.jharness.events.RealPath;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;

/**
 * The file policy (D-041): the workspace is read-write, mounted folders are read-only, deny-list
 * files can't be read or written, and no {@code .jharness} folder, at any depth, can be written. It applies in every
 * permission mode. Since spec 212 (D-248) no path call reaches JHarness's own folder ({@code ~/.jharness}), whatever the
 * workspace or mounts hold. Since spec 216 (D-250) the credential files and folders other tools keep in the home
 * ({@link HiddenHome}) are hidden like the deny list wherever the workspace or a mount reaches them. Since spec 217 (D-251)
 * a deny-listed file in a real {@code node_modules} or {@code target} folder of the workspace is an ordinary file to the
 * agent, as it is to children (D-249); JHarness's folder and the credential files stay hidden there too.
 */
public final class FilePolicy {

    /** @param display workspace-relative for workspace files, absolute for mounted ones */
    public record Target(Path path, String display, String relative, boolean mounted) {}

    private final Workspace workspace;
    /** Spec 082: replaced whole when the user adds or removes a mount during the session. */
    private volatile List<Workspace> mounts;

    private final DenyList deny;
    /** Spec 212 (D-248): the homes whose {@code .jharness} no path call reaches: the session's and the real user's. */
    private final List<Path> homes;
    /**
     * Spec 216 (D-250): {@link HiddenHome#PATHS} in each home (not {@code .jharness}, which {@link #guard} keeps) and where the
     * host's environment moves them, each as written and with its links resolved as they were when the policy was made.
     */
    private final List<Credential> credentials;

    /** A hidden credential file or folder: as shown in messages, and its {@link Spelling#key} for matching. */
    private record Credential(Path shown, Path key) {}

    /**
     * @param home the session's home (another than the user's only with the hidden test option {@code --home}), or null; the
     *     real user's {@code ~/.jharness} is guarded either way (spec 212)
     */
    public FilePolicy(Workspace workspace, List<Path> mounts, List<String> extraDeny, Path home) {
        this.workspace = workspace;
        List<Path> h = new ArrayList<>();
        if (home != null) {
            h.add(home.toAbsolutePath().normalize());
        }
        String user = System.getProperty("user.home");
        if (user != null && !user.isBlank()) {
            h.add(Path.of(user).toAbsolutePath().normalize());
        }
        for (Path x : h) {
            if (RealPath.reserved(x)) {
                throw new IllegalArgumentException(
                        "the home folder " + x + " starts with a name macOS keeps for itself; use the plain path");
            }
        }
        this.homes = List.copyOf(h);
        this.credentials = credentials(workspace, homes);
        List<Workspace> m = new ArrayList<>();
        for (Path p : mounts) {
            m.add(new Workspace(p));
        }
        this.mounts = List.copyOf(m);
        this.deny = new DenyList(extraDeny);
    }

    /**
     * Spec 216: the credential places, skipping one the environment names that is or holds the workspace or a home (as the
     * OS sandbox skips it, {@code ChildSandbox.hideable}): hiding it would hide everything.
     */
    private static List<Credential> credentials(Workspace workspace, List<Path> homes) {
        LinkedHashSet<Path> places = new LinkedHashSet<>();
        for (Path h : homes) {
            for (String e : HiddenHome.PATHS) {
                if (!e.equals(".jharness")) {
                    places.add(h.resolve(e).normalize());
                }
            }
        }
        LinkedHashSet<Path> keep = new LinkedHashSet<>();
        for (Path k : homes) {
            spelled(k).forEach(f -> keep.addAll(RealPath.names(f)));
        }
        keep.addAll(RealPath.names(workspace.root()));
        for (Path e : HiddenHome.HOST_ENV) {
            Path n = e.toAbsolutePath().normalize();
            String r = realForm(n.toString());
            boolean holds = keep.stream().anyMatch(k -> under(k, n) || r != null && under(k, Path.of(r)));
            if (!holds && n.getNameCount() > 0) {
                places.add(n);
            }
        }
        LinkedHashSet<Path> all = new LinkedHashSet<>();
        for (Path p : places) {
            if (RealPath.reserved(p)) {
                all.add(p); // known by what it leads to (places)
                continue;
            }
            spelled(p).forEach(f -> all.addAll(RealPath.names(f)));
        }
        List<Credential> out = new ArrayList<>();
        for (Path p : all) {
            out.add(new Credential(p, key(p)));
        }
        return List.copyOf(out);
    }

    public static FilePolicy workspaceOnly(Workspace ws) {
        return new FilePolicy(ws, List.of(), List.of(), null);
    }

    public Workspace workspace() {
        return workspace;
    }

    public List<Path> mounts() {
        return mounts.stream().map(Workspace::root).toList();
    }

    /** Spec 082: adds a read-only mount (a real, absolute folder) for the rest of the session; false if it is one already. */
    public synchronized boolean addMount(Path real) {
        if (mounts().contains(real)) {
            return false;
        }
        List<Workspace> m = new ArrayList<>(mounts);
        m.add(new Workspace(real));
        mounts = List.copyOf(m);
        return true;
    }

    /** Spec 082: removes a mount for the rest of the session; false if it isn't one. */
    public synchronized boolean removeMount(Path real) {
        List<Workspace> m = new ArrayList<>(mounts);
        boolean removed = m.removeIf(w -> w.root().equals(real));
        mounts = List.copyOf(m);
        return removed;
    }

    public DenyList denyList() {
        return deny;
    }

    private Optional<Workspace> mountFor(String path) {
        if (path == null) {
            return Optional.empty();
        }
        Path p;
        try {
            p = Path.of(path);
        } catch (RuntimeException e) {
            return Optional.empty();
        }
        if (!p.isAbsolute()) {
            return Optional.empty();
        }
        Path n = p.normalize();
        if (n.startsWith(workspace.root())) {
            return Optional.empty();
        }
        return mounts.stream().filter(m -> n.startsWith(m.root())).findFirst();
    }

    /** Whether the agent may read this absolute workspace path and it is a real one, through no link. */
    public boolean readsPlain(Path p) {
        try {
            Target t = read(p.toString());
            return !t.mounted() && t.path().equals(p);
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** A path the agent may read: in the workspace or a mount, and not denied. */
    public Target read(String path) {
        Optional<Workspace> mount = mountFor(path);
        if (mount.isEmpty()) {
            // Spec 082: mounts are kept as real paths; a path through a link (macOS's /var is /private/var) still finds
            // its mount.
            String r = realForm(path);
            if (r != null) {
                mount = mountFor(r);
                if (mount.isPresent()) {
                    path = r;
                }
            }
        }
        if (mount.isPresent()) {
            Path real = mount.get().resolve(path);
            String rel = mount.get().relative(real);
            check(rel, path);
            guard(real, path, false);
            return new Target(real, real.toString(), rel, true);
        }
        Path real;
        try {
            real = workspace.resolve(path);
        } catch (Workspace.PathException e) {
            // Spec 082: a read of an absolute path outside says how to get the folder mounted.
            boolean absolute;
            try {
                absolute = path != null && Path.of(path).isAbsolute();
            } catch (RuntimeException bad) {
                absolute = false;
            }
            if (absolute && String.valueOf(e.getMessage()).endsWith("is outside the workspace")) {
                throw new Workspace.PathException(e.getMessage() + " and every mount; if the task needs that folder, "
                        + "api.requestMount({path, reason}) asks the user to mount it read-only");
            }
            throw e;
        }
        String rel = workspace.relative(real);
        checkWorkspace(rel, path);
        guard(real, path, false);
        return new Target(real, rel, rel, false);
    }

    /**
     * Spec 212 (D-248): JHarness's own folders, {@code .jharness} in each home, as written and with their links resolved
     * (the home's, and {@code ~/.jharness}'s own when it is a link), by each of {@link RealPath#names}. Worked out at each call,
     * so a folder made or linked since still counts.
     */
    public List<Path> jharnessFolders() {
        LinkedHashSet<Path> out = new LinkedHashSet<>();
        for (Path h : homes) {
            spelled(h.resolve(".jharness")).forEach(f -> out.addAll(RealPath.names(f)));
        }
        return List.copyOf(out);
    }

    /**
     * Spec 212 (D-248): the JHarness folder that {@code p} (absolute) lies in, or with {@code holding} also one it holds,
     * compared as written and with its links resolved, in any spelling ({@link Spelling}); empty if none.
     */
    public Optional<Path> jharnessFolder(Path p, boolean holding) {
        return jharnessFolder(forms(p), holding);
    }

    private Optional<Path> jharnessFolder(List<Path> forms, boolean holding) {
        return jharnessFolder(forms, holding, jharnessFolders());
    }

    private static Optional<Path> jharnessFolder(List<Path> forms, boolean holding, List<Path> folders) {
        for (Path j : folders) {
            for (Path x : forms) {
                if (under(x, j) || holding && under(j, x)) {
                    return Optional.of(j);
                }
            }
        }
        return Optional.empty();
    }

    /** Whether {@code p} is {@code dir} or lies below it, by name, in any spelling ({@link Spelling}). */
    public static boolean under(Path p, Path dir) {
        return key(p).startsWith(key(dir));
    }

    private static Path key(Path p) {
        return Path.of(Spelling.key(p.toString()));
    }

    /**
     * Spec 216 (D-250): the hidden credential file or folder that {@code p} (absolute) lies in, or with {@code holding} also one
     * it holds, compared as written and with its links resolved, in any spelling; empty if none.
     */
    public Optional<Path> credential(Path p, boolean holding) {
        return credential(forms(p), holding);
    }

    private Optional<Path> credential(List<Path> forms, boolean holding) {
        for (Path x : forms) {
            Path xk = key(x);
            for (Credential c : credentials) {
                if (xk.startsWith(c.key()) || holding && c.key().startsWith(xk)) {
                    return Optional.of(c.shown());
                }
            }
        }
        return Optional.empty();
    }

    /**
     * {@code p} absolute and normalized, and with its links resolved when that differs.
     *
     * @throws Workspace.PathException when that is a path with no form to compare ({@link RealPath#reserved})
     */
    private static List<Path> spelled(Path p) {
        Path a = p.toAbsolutePath().normalize();
        try {
            Path r = RealPath.ofExisting(a);
            return r.equals(a) ? List.of(a) : List.of(a, r);
        } catch (RealPath.Reserved e) {
            throw new Workspace.PathException(e.getMessage());
        } catch (java.io.IOException | RuntimeException e) {
            return List.of(a);
        }
    }

    /** {@link #spelled}, and the path by the home or hidden place that the disk says it is in, when that is another. */
    private List<Path> forms(Path p) {
        List<Path> s = spelled(p);
        return with(s, asked().places().by(s.getLast()));
    }

    private static List<Path> with(List<Path> forms, Path known) {
        if (known == null || forms.contains(known)) {
            return forms;
        }
        List<Path> all = new ArrayList<>(forms);
        all.add(known);
        return all;
    }

    /**
     * The homes, the folders above them and the hidden places that are folders, as they are on the disk now. Not files: a
     * hard link gives one a second name that is an ordinary file, as it was.
     */
    private RealPath.Places places() {
        LinkedHashSet<Path> known = new LinkedHashSet<>();
        for (Path h : homes) {
            for (Path at = spelled(h).getLast(); at != null && at.getNameCount() > 0; at = at.getParent()) {
                known.add(at);
            }
        }
        List<Path> hidden = new ArrayList<>(jharnessFolders());
        credentials.forEach(c -> hidden.add(c.shown()));
        for (Path p : hidden) {
            if (java.nio.file.Files.isDirectory(p) || RealPath.reserved(p)) {
                known.add(p);
            }
        }
        return new RealPath.Places(known);
    }

    /**
     * What the disk says, asked again after a second: the {@link #places}, and for {@link #hidden}, which is asked for every
     * result of a search, each folder of the results. A result lies in the folder a listing went through, so its folder says
     * where it is.
     */
    private record Asked(long until, RealPath.Places places, java.util.Map<Path, Optional<Path>> folders) {}

    private volatile Asked asked;

    private Asked asked() {
        Asked a = asked;
        if (a == null || System.nanoTime() - a.until() > 0) {
            a = new Asked(System.nanoTime() + 1_000_000_000L, places(), new java.util.concurrent.ConcurrentHashMap<>());
            asked = a;
        }
        return a;
    }

    private List<Path> formsOfResult(Path p) {
        List<Path> s = spelled(p);
        Path real = s.getLast();
        Path folder = real.getParent();
        Path name = real.getFileName();
        if (folder == null || name == null) {
            return s;
        }
        Asked now = asked();
        Optional<Path> known = now.folders()
                .computeIfAbsent(folder, x -> Optional.ofNullable(now.places().by(x)));
        return with(s, known.map(k -> k.resolve(name)).orElse(null));
    }

    /**
     * What the disk says of the folders in which {@link #hidden} was asked about names that aren't there, for a second: each
     * folder's {@link #formsOfResult}, and JHarness's own folders. An answer that is a second old can't show a file, as there
     * is none at such a name.
     */
    private record Above(long until, List<Path> jharness, java.util.Map<Path, List<Path>> forms) {}

    private volatile Above above;

    private Above above() {
        Above a = above;
        if (a == null || System.nanoTime() - a.until() > 0) {
            a = new Above(
                    System.nanoTime() + 1_000_000_000L,
                    jharnessFolders(),
                    new java.util.concurrent.ConcurrentHashMap<>());
            above = a;
        }
        return a;
    }

    /**
     * The folder in which an absolute path stops existing, or null when all of it is there or that can't be told by its
     * names. Past that folder the disk can't change what the path means: there is no link, no other spelling and no build
     * folder, so only the folder has to be looked up, once for all names in it.
     */
    private static Path lastFolderThere(Path from, Path a) {
        if (!a.equals(a.normalize()) || !a.startsWith(from) || RealPath.reserved(a)) {
            return null;
        }
        Path at = from;
        for (int i = from.getNameCount(); i < a.getNameCount(); i++) {
            Path next = at.resolve(a.getName(i));
            if (!java.nio.file.Files.exists(next, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                return at;
            }
            at = next;
        }
        return null;
    }

    /** {@link #formsOfResult} of a path that isn't there past {@code folder}. */
    private List<Path> formsBelow(Path folder, Path a) {
        List<Path> forms = above().forms().computeIfAbsent(folder, f -> {
            List<Path> s = spelled(f);
            return with(s, asked().places().by(s.getLast()));
        });
        Path rest = folder.relativize(a);
        return forms.stream().map(f -> f.resolve(rest)).toList();
    }

    /**
     * Spec 212: refuses {@code real} when it is in JHarness's own folder, or with {@code holding} when it holds it. Spec 216:
     * the same for the home's credential files and folders.
     */
    private void guard(Path real, String asGiven, boolean holding) {
        List<Path> forms = forms(real);
        Optional<Path> j = jharnessFolder(forms, false);
        if (j.isPresent()) {
            throw new Workspace.PathException(asGiven + " is in JHarness's own folder " + j.get()
                    + " (settings, keys, logs, sessions), which the agent can't read, list or change");
        }
        j = holding ? jharnessFolder(forms, true) : Optional.empty();
        if (j.isPresent()) {
            throw new Workspace.PathException(asGiven + " holds JHarness's own folder " + j.get()
                    + ", which the agent can't change; name the files or folders beside it instead");
        }
        // Spec 216 (D-250): the home's credential files and folders, like the deny list.
        Optional<Path> c = credential(forms, false);
        if (c.isPresent()) {
            throw new Workspace.PathException(asGiven + " is in " + c.get()
                    + ", a credential file or folder JHarness hides from the agent and every process");
        }
        c = holding ? credential(forms, true) : Optional.empty();
        if (c.isPresent()) {
            throw new Workspace.PathException(asGiven + " holds " + c.get()
                    + ", a credential file or folder JHarness hides; name the files or folders beside it instead");
        }
    }

    /**
     * Spec 082: an absolute path with its longest existing part made real ({@link RealPath}), or null when that changes
     * nothing (or the path isn't absolute). The mount's own checks still apply to the result.
     */
    static String realForm(String path) {
        try {
            Path p = Path.of(path).normalize();
            if (!p.isAbsolute()) {
                return null;
            }
            Path real = RealPath.ofExisting(p);
            return real.equals(p) ? null : real.toString();
        } catch (java.io.IOException | RuntimeException e) {
            return null;
        }
    }

    /**
     * A path the agent may write: in the workspace, not denied, not under a {@code .jharness/} at any depth, by its real
     * path (a link may lead into one) or as given (it may be a link itself), in any spelling, as the folder may not exist
     * yet, so its real name can't be asked for.
     */
    public Target write(String path) {
        if (mountFor(path).isPresent()) {
            throw new Workspace.PathException(path + " is in a read-only mounted folder");
        }
        Path real = workspace.resolve(path);
        String rel = workspace.relative(real);
        checkWorkspace(rel, path);
        guard(real, path, true);
        String given = workspace.relative(workspace.root().resolve(path).normalize());
        if (Spelling.inAnyProjectFolder(rel) || Spelling.inAnyProjectFolder(given)) {
            throw new Workspace.PathException(
                    path + " is JHarness project configuration, which the agent can't change" + saveHint(rel));
        }
        return new Target(real, rel, rel, false);
    }

    /**
     * Spec 114: a path the agent may stage or unstage with git ({@code add}, {@code restore --staged}): as {@link #write},
     * except that project configuration ({@code .jharness/}) may be staged, since staging records a file as it is and can't
     * change it. Denied files and read-only mounts stay refused.
     */
    public Target stage(String path) {
        if (mountFor(path).isPresent()) {
            throw new Workspace.PathException(path + " is in a read-only mounted folder");
        }
        Path real = workspace.resolve(path);
        String rel = workspace.relative(real);
        checkWorkspace(rel, path);
        guard(real, path, true);
        return new Target(real, rel, rel, false);
    }

    /** Spec 080: for the folders the agent changes through its own calls, which call to use instead. */
    static String saveHint(String rel) {
        if (rel.startsWith(".jharness/agents/")) {
            return " with file calls; use api.saveAgent or api.deleteAgent, which ask the user";
        }
        if (rel.startsWith(".jharness/commands/")) {
            return " with file calls; use api.saveCommand or api.deleteCommand, which ask the user";
        }
        if (rel.startsWith(".jharness/skills/")) {
            return " with file calls; use api.saveSkill, which asks the user";
        }
        if (rel.startsWith(".jharness/functions/")) {
            return " with file calls; use api.saveFunction or api.deleteFunction";
        }
        return "";
    }

    /**
     * A path the agent may delete (spec 056): as {@link #write}, and never the workspace root or {@code .git}, nor
     * anything under it.
     */
    public Target delete(String path) {
        Target t = write(path);
        String rel = t.relative();
        if (rel.isEmpty() || rel.equals(".")) {
            throw new Workspace.PathException(path + " is the workspace itself, which the agent can't delete");
        }
        if (rel.equals(".git") || rel.startsWith(".git/") || rel.endsWith("/.git") || rel.contains("/.git/")) {
            throw new Workspace.PathException(path + " is git's own data, which the agent can't delete");
        }
        return t;
    }

    /** Whether a workspace-relative path is on the deny list. */
    public boolean denied(String relative) {
        return deny.denied(relative);
    }

    /**
     * Spec 056: whether a file or folder inside a folder to delete keeps the folder from being deleted, because it is on the
     * deny list. Since spec 213 (D-249) not one below a build folder ({@link DenyList#BUILD_FOLDERS}), unless that folder or
     * one above it is: builds and package managers make and remove those folders with whatever they hold, and so may the
     * agent. Since spec 217 (D-251) the agent's calls by name, listings and searches treat such a file as an ordinary one
     * too. A {@code .jharness} folder keeps it the same way, except in a build folder.
     */
    public boolean keepsFolder(String relative) {
        if (Spelling.inAnyProjectFolder(relative) && !deny.inBuildFolder(workspace.root(), relative)) {
            return true;
        }
        if (deny.deniedInWorkspace(relative, this::buildFolder)) {
            return true;
        }
        try {
            return credential(workspace.root().resolve(relative), false).isPresent();
        } catch (RuntimeException e) {
            return true;
        }
    }

    /**
     * Spec 213 (D-249): whether the workspace-relative {@code prefix} is a build folder as the OS sandbox's walk sees one
     * ({@link DenyList#buildFolder}).
     */
    boolean buildFolder(String prefix) {
        return DenyList.buildFolder(workspace.root(), prefix);
    }

    /** The places in the workspace that are hidden whatever the deny list says: JHarness's folders and the home's credentials. */
    public List<Path> hiddenPlaces() {
        List<Path> out = new ArrayList<>(jharnessFolders());
        credentials.forEach(c -> out.add(c.shown()));
        Path root = workspace.root();
        out.removeIf(p -> !p.startsWith(root) || p.equals(root));
        return List.copyOf(out);
    }

    /** {@link #hidden(String)} of an absolute path, in the workspace, a mount or anywhere else. */
    public boolean hidden(Path p) {
        Path root = workspace.root();
        return hidden(p.startsWith(root) && !p.equals(root) ? workspace.relative(p) : p.toString());
    }

    /**
     * Whether a result path (workspace-relative, or absolute in a mount) is hidden by the deny list, or (spec 212) lies in
     * JHarness's own folder, or (spec 216) in one of the home's credential files and folders.
     */
    public boolean hidden(String resultPath) {
        return hidden(resultPath, false);
    }

    /** @param everyStep whether each part of the path is looked up on the disk, also where that can't change the answer */
    boolean hidden(String resultPath, boolean everyStep) {
        Path there;
        try {
            Path p = Path.of(resultPath);
            if (p.isAbsolute() && !p.equals(RealPath.shorter(p))) {
                resultPath = RealPath.shorter(p).toString();
                p = Path.of(resultPath);
            }
            Path a = p.isAbsolute() ? p : workspace.root().resolve(p);
            there = everyStep ? null : lastFolderThere(p.isAbsolute() ? a.getRoot() : workspace.root(), a);
            List<Path> forms = there == null ? formsOfResult(a) : formsBelow(there, a);
            if (jharnessFolder(forms, false, there == null ? jharnessFolders() : above().jharness())
                            .isPresent()
                    || credential(forms, false).isPresent()) {
                return true;
            }
        } catch (RuntimeException e) {
            // Not a path: hidden rather than shown unchecked.
            return true;
        }
        Optional<Workspace> mount = mountFor(resultPath);
        if (mount.isPresent()) {
            return deny.denied(mount.get()
                    .root()
                    .relativize(Path.of(resultPath).normalize())
                    .toString()
                    .replace('\\', '/'));
        }
        // A workspace path in a build folder is hidden only as the OS sandbox's walk would hide it; an absolute one
        // gets
        // no exemption.
        boolean given = isAbsolute(resultPath)
                ? deny.denied(resultPath) || deny.denied(inWorkspace(resultPath))
                : deny.deniedInWorkspace(resultPath, this::buildFolder);
        return given || !workspace.root().equals(there) && deniedOnDisk(resultPath);
    }

    /** An absolute path in the workspace relative to it, so the globs that count from its top apply; else as it is. */
    private String inWorkspace(String absolute) {
        Path p = Path.of(absolute).normalize();
        return p.startsWith(workspace.root())
                ? workspace.root().relativize(p).toString().replace('\\', '/')
                : absolute;
    }

    private static boolean isAbsolute(String p) {
        try {
            return Path.of(p).isAbsolute();
        } catch (RuntimeException e) {
            return true;
        }
    }

    /**
     * Spec 216: whether the workspace path's real form on disk is denied: the deepest part of it that exists, with its
     * links resolved and its names as the file system holds them, then the rest as given. On macOS
     * {@code paßwords/x.txt} is the file {@code passwords/x.txt}. A path whose real form can't be read for another
     * reason than that it doesn't exist is hidden. A real form outside the workspace isn't checked against the deny
     * list here.
     */
    private boolean deniedOnDisk(String relative) {
        Path root = workspace.root();
        Path a;
        try {
            a = root.resolve(relative).normalize();
        } catch (RuntimeException e) {
            return true;
        }
        if (!a.startsWith(root) || a.equals(root)) {
            return false;
        }
        Path existing = a;
        while (existing != null
                && !existing.equals(root)
                && !java.nio.file.Files.exists(existing, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            existing = existing.getParent();
        }
        if (existing == null || existing.equals(root)) {
            return false;
        }
        Path real;
        Path realRoot;
        try {
            realRoot = RealPath.of(root);
            real = RealPath.in(realRoot, existing)
                    .resolve(existing.relativize(a))
                    .normalize();
        } catch (java.nio.file.NoSuchFileException e) {
            return false;
        } catch (java.io.IOException | RuntimeException e) {
            return true;
        }
        if (!real.startsWith(realRoot) || real.equals(realRoot)) {
            return false;
        }
        String rel = realRoot.relativize(real).toString().replace('\\', '/');
        return !rel.equals(relative) && deny.deniedInWorkspace(rel, this::buildFolder);
    }

    /**
     * Refuses a workspace path when either of its forms is on the deny list outside a build folder: where it really is
     * ({@code rel}, links resolved, names as stored) or as given. A path given with {@code ..}, through a link or in
     * another spelling counts as outside, so {@code lnk/s.key} is refused though {@code lnk} leads to {@code target}. A
     * link whose own name the deny list doesn't match ({@code pub.txt} to {@code target/s.key}) opens the file, as its real
     * form is an ordinary file.
     */
    private void checkWorkspace(String rel, String asGiven) {
        String given = givenRelative(asGiven);
        boolean denied = given == null
                ? deny.denied(rel)
                : deny.deniedInWorkspace(rel, this::buildFolder)
                        || !given.equals(rel) && deny.deniedInWorkspace(given, this::buildFolder);
        if (denied) {
            throw new Workspace.PathException(
                    asGiven + " is on the deny list (secrets, keys and .git internals are off limits)");
        }
    }

    /**
     * Whether a search's folder, as given, is a build folder or lies in one that the deny list leaves
     * alone, by the given half of {@link #checkWorkspace}'s rule: {@code ..}, a link on the way or another spelling
     * makes it none. The search checks the real folder itself.
     */
    public boolean givenInBuildFolder(String asGiven) {
        String given = givenRelative(asGiven);
        return given != null && deny.inBuildFolder(workspace.root(), given);
    }

    /**
     * A path as given, relative to the workspace and '/'-separated, without {@code .} and empty parts (which change
     * nothing), {@code ..} kept; null when it can't be read so or, absolute, doesn't name the workspace's root as it is.
     */
    private String givenRelative(String asGiven) {
        if (asGiven == null) {
            return null;
        }
        String s = asGiven;
        String root = workspace.root().toString();
        if (s.startsWith("/")) {
            if (s.equals(root)) {
                return ".";
            }
            if (!s.startsWith(root.endsWith("/") ? root : root + "/")) {
                return null;
            }
            s = s.substring(root.length());
        }
        StringBuilder b = new StringBuilder();
        for (String part : s.split("/", -1)) {
            if (part.isEmpty() || part.equals(".")) {
                continue;
            }
            if (!b.isEmpty()) {
                b.append('/');
            }
            b.append(part);
        }
        return b.isEmpty() ? "." : b.toString();
    }

    private void check(String rel, String asGiven) {
        if (deny.denied(rel)) {
            throw new Workspace.PathException(
                    asGiven + " is on the deny list (secrets, keys and .git internals are off limits)");
        }
    }
}
