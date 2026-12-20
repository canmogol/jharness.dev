package dev.jharness.process;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;

/**
 * Spec 197 (D-227): what a bubblewrap child's root holds on Linux. In place of a read-only view of {@code /}, the child gets
 * an empty root with only these bound in, read-only: the system folders, the folders of the run's toolchain (its program,
 * its {@code PATH}, paths in its environment and arguments), a few files in the home that tools read by themselves, and the
 * folders the user's settings add. A Unix socket outside them isn't in the child's root, so it can't be reached however,
 * whenever and wherever it was bound (F-08 to F-11). Spec 194's covers stay for the sockets inside them.
 *
 * <p>A host link on the way to a folder is put back as a link, hop by hop, so a path through {@code current} or merged
 * {@code /usr}'s {@code /bin} works. Never bound: {@code /}, {@code /tmp}, the home or a folder above it, a folder above
 * the session's temp folder. Under {@code /tmp}, the runtime folders, {@code /dev}, {@code /proc} and {@code /sys} other
 * rules decide (specs 101, 194).
 *
 * @param folders the real folders and files bound read-only, each outside the others
 * @param links host links on the way to them, put back as links: where each is, and its target as written
 * @param readable spec 201: those of {@code folders} that a {@code processes.readable} entry or a tool's own {@code reads}
 *     brought in, or that hold one; bound by descriptor where bubblewrap can (spec 201)
 * @param reads those of {@code readable} that a tool's own {@code reads} brought in, or that hold one: bound by
 *     descriptor or not at all (spec 201 review F2)
 */
record RootAllowlist(List<Path> folders, Map<Path, String> links, List<Path> readable, List<Path> reads) {

    RootAllowlist(List<Path> folders, Map<Path, String> links) {
        this(folders, links, List.of(), List.of());
    }

    static final Path ROOT = Path.of("/");

    /** Bound when they exist; a link among them stays a link. */
    static final List<Path> SYSTEM = List.of(
            Path.of("/usr"),
            Path.of("/bin"),
            Path.of("/sbin"),
            Path.of("/lib"),
            Path.of("/lib32"),
            Path.of("/lib64"),
            Path.of("/libx32"),
            Path.of("/etc"),
            Path.of("/opt"),
            Path.of("/nix"),
            Path.of("/gnu"),
            Path.of("/var/lib/ca-certificates"),
            Path.of("/var/run"));

    /**
     * Read by tools by themselves, relative to the home: git's identity and ignores, rustup's toolchains (behind
     * {@code ~/.cargo/bin}), Python's user packages.
     */
    static final List<String> HOME_DEFAULTS = List.of(".gitconfig", ".config/git", ".rustup", ".local/lib");

    /**
     * Folders other rules own: bubblewrap's own {@code /dev} and {@code /proc}, {@code /sys} bound whole, the private /tmp; and
     * {@code /run} with the runtime folders, which every child sees empty (spec 194).
     */
    static final List<Path> OWN = List.of(Path.of("/dev"), Path.of("/proc"), Path.of("/sys"), ChildSandbox.TMP);

    /** Links followed for one path at most, as the kernel's limit. */
    static final int MAX_HOPS = 40;

    RootAllowlist {
        folders = List.copyOf(folders);
        links = java.util.Collections.unmodifiableMap(new LinkedHashMap<>(links));
        readable = List.copyOf(readable);
        reads = List.copyOf(reads);
    }

    /** How a path widens to what is bound. */
    enum Kind {
        /** The path itself, a folder or a file. */
        SELF,
        /** A program: its folder, and that folder's parent when it is {@code bin} (the toolchain's prefix). */
        PROGRAM,
        /** A {@code PATH} entry: the folder, and its parent when it is {@code bin}. */
        PATH_ENTRY,
        /** An argument: a folder as it is, a file with its folder. */
        ARGUMENT
    }

    /**
     * The allowlist for one run.
     *
     * @param home the real user's home (children get it as {@code HOME}); never bound itself
     * @param sessionTmp the session's temp folder; nothing above it is bound
     * @param runtime the runtime folders every child sees empty (spec 194)
     * @param readable what the user's settings add ({@code processes.readable}) and the tool's own non-hidden {@code reads}
     * @param commands the program and its arguments, and the proxy bridge's when it starts the program
     * @param env the run's environment: each {@code PATH} entry, and each other value that is one absolute path
     */
    static RootAllowlist of(
            Path home,
            Path sessionTmp,
            List<Path> runtime,
            List<Path> readable,
            List<String> argv,
            Map<String, String> env) {
        return ofCommands(home, sessionTmp, runtime, readable, List.of(argv), env);
    }

    static RootAllowlist ofCommands(
            Path home,
            Path sessionTmp,
            List<Path> runtime,
            List<Path> readable,
            List<List<String>> commands,
            Map<String, String> env) {
        return ofCommands(home, sessionTmp, runtime, readable, commands, env, null, ChildSandbox.Confined.NONE);
    }

    /**
     * As above, trusting only the host and the user (review A1 of PR #308): the argv entries and environment variables in
     * {@code confined}, which a trusted project's tool file or the model chose, bring nothing in, nor does the {@code #!}
     * line of a program in the workspace; what they name is seen only when it lies in the workspace, a grant or a folder
     * the root already holds, and otherwise a failed run names it in {@code process.unlisted}.
     */
    static RootAllowlist ofCommands(
            Path home,
            Path sessionTmp,
            List<Path> runtime,
            List<Path> readable,
            List<List<String>> commands,
            Map<String, String> env,
            Path workspace,
            ChildSandbox.Confined confined) {
        return ofCommands(home, sessionTmp, runtime, readable, List.of(), commands, env, workspace, confined);
    }

    /** As above; {@code toolReads}, among {@code readable}, are a tool's own {@code reads} (spec 201). */
    static RootAllowlist ofCommands(
            Path home,
            Path sessionTmp,
            List<Path> runtime,
            List<Path> readable,
            List<Path> toolReads,
            List<List<String>> commands,
            Map<String, String> env,
            Path workspace,
            ChildSandbox.Confined confined) {
        Builder b = new Builder(home, sessionTmp, runtime);
        for (Path s : SYSTEM) {
            b.add(s, Kind.SELF);
        }
        if (home != null) {
            for (String d : HOME_DEFAULTS) {
                b.add(home.resolve(d), Kind.SELF);
            }
        }
        for (Path r : readable) {
            Path bound = b.add(r, Kind.SELF);
            if (bound != null) {
                b.readable.add(bound);
                if (toolReads.contains(r)) {
                    b.reads.add(bound);
                }
            }
        }
        Path ws = workspace == null ? null : Builder.real(workspace);
        for (List<String> argv : commands) {
            command(b, argv, confined.args(), ws);
        }
        for (Map.Entry<String, String> e : new java.util.TreeMap<>(env).entrySet()) {
            String v = e.getValue();
            if (confined.env().contains(e.getKey())) {
                continue;
            }
            if (e.getKey().equals("PATH")) {
                for (String p : v.split(":")) {
                    b.add(p, Kind.PATH_ENTRY);
                }
            } else if (v.startsWith("/") && v.indexOf(':') < 0 && v.indexOf(' ') < 0) {
                b.add(v, Kind.SELF);
            }
        }
        return b.build();
    }

    /** A program (its folder as a {@code PATH} entry and where it really is) and the absolute paths among its arguments. */
    private static void command(Builder b, List<String> argv, List<String> confined, Path workspace) {
        for (int i = 0; i < argv.size(); i++) {
            String a = argv.get(i);
            if (!a.startsWith("/") || confined.contains(a)) {
                continue;
            }
            if (i == 0) {
                program(b, a, 0, workspace);
                continue;
            }
            // A class path names several, separated by colons (the bridge on the JVM).
            for (String part : a.split(":")) {
                b.add(part, Kind.ARGUMENT);
            }
        }
    }

    /** Interpreters followed from a program's {@code #!} line, at most: a script run by a script's interpreter. */
    static final int MAX_INTERPRETERS = 2;

    /**
     * A program: the folder it was started from, as a PATH entry, and where it really is (npm's {@code bin/npm} is a link into
     * {@code lib/node_modules}, and node sits next to the link); and the interpreter its {@code #!} line names, so a virtual
     * environment's {@code bin/pytest} brings the Python its {@code bin/python} leads to.
     */
    private static void program(Builder b, String a, int depth, Path workspace) {
        int slash = a.lastIndexOf('/');
        if (slash > 0) {
            b.add(a.substring(0, slash), Kind.PATH_ENTRY);
        }
        b.add(a, Kind.PROGRAM);
        if (depth < MAX_INTERPRETERS && !inWorkspace(a, workspace)) {
            String interpreter = interpreter(a);
            if (interpreter != null) {
                program(b, interpreter, depth + 1, workspace);
            }
        }
    }

    /** Whether the program, followed through its links, lies in the workspace: the repository chose its {@code #!} line. */
    private static boolean inWorkspace(String program, Path workspace) {
        if (workspace == null) {
            return false;
        }
        try {
            Path p = Path.of(program).toAbsolutePath().normalize();
            return p.startsWith(workspace) || Builder.real(p).startsWith(workspace);
        } catch (java.nio.file.InvalidPathException e) {
            return true;
        }
    }

    /** The absolute path a script's {@code #!} line starts with, or null. */
    static String interpreter(String program) {
        byte[] head = new byte[256];
        int n;
        try (var in = Files.newInputStream(Path.of(program))) {
            n = in.readNBytes(head, 0, head.length);
        } catch (IOException | RuntimeException e) {
            return null;
        }
        if (n < 3 || head[0] != '#' || head[1] != '!') {
            return null;
        }
        String line = new String(head, 2, n - 2, java.nio.charset.StandardCharsets.UTF_8)
                .lines()
                .findFirst()
                .orElse("")
                .strip();
        String first = line.split("\\s+", 2)[0];
        return first.startsWith("/") ? first : null;
    }

    /** Whether {@code p} lies in a bound folder (or is a bound file). */
    boolean shows(Path p) {
        return HostSockets.underAny(p, folders);
    }

    /**
     * The bubblewrap arguments: each folder read-only, then each link; {@code /sys} read-only; the home as an empty folder
     * when nothing in it is bound, so it exists as it did.
     */
    List<String> args(Path home) {
        return args(home, f -> List.of("--ro-bind", f.toString(), f.toString()));
    }

    /** As above, each folder bound by {@code bind}'s arguments (spec 201: some by descriptor). */
    List<String> args(Path home, java.util.function.Function<Path, List<String>> bind) {
        List<String> a = new ArrayList<>();
        for (Path f : folders) {
            a.addAll(bind.apply(f));
        }
        for (Map.Entry<Path, String> l : links.entrySet()) {
            a.addAll(List.of("--symlink", l.getValue(), l.getKey().toString()));
        }
        a.addAll(List.of("--ro-bind", "/sys", "/sys"));
        if (home != null && home.isAbsolute() && !shows(home) && !home.equals(ROOT)) {
            a.addAll(List.of("--dir", home.toString()));
        }
        return a;
    }

    private static final class Builder {
        private final List<Path> homes = new ArrayList<>();
        /** JHarness's own folder, never bound, by whatever path or link (review A5 of PR #308). */
        private final List<Path> forbidden = new ArrayList<>();

        private final Path sessionTmp;
        private final List<Path> own = new ArrayList<>(OWN);
        private final TreeSet<Path> folders = new TreeSet<>();
        private final Map<Path, String> links = new LinkedHashMap<>();
        /** Spec 201: the folders bound for {@code readable} entries. */
        private final List<Path> readable = new ArrayList<>();

        private final List<Path> reads = new ArrayList<>();

        Builder(Path home, Path sessionTmp, List<Path> runtime) {
            if (home != null) {
                homes.add(home.toAbsolutePath().normalize());
                homes.add(real(home));
                for (Path h : homes) {
                    forbidden.add(h.resolve(".jharness"));
                }
            }
            this.sessionTmp = sessionTmp == null ? null : real(sessionTmp);
            own.add(HostSockets.RUN);
            own.addAll(runtime);
        }

        void add(String p, Kind k) {
            if (!p.startsWith("/") || p.indexOf('\0') >= 0) {
                return;
            }
            try {
                add(Path.of(p), k);
            } catch (java.nio.file.InvalidPathException e) {
                // not a path this JVM can name
            }
        }

        /** Adds what {@code p} brings in; returns the folder bound for it, or null. */
        Path add(Path p, Kind k) {
            if (!p.isAbsolute()) {
                return null;
            }
            Map<Path, String> seen = new LinkedHashMap<>();
            Path r = walk(p.normalize(), seen);
            if (r == null) {
                return null;
            }
            if (HostSockets.underAny(r, own)) {
                // Its own rule puts it there (a named path under /tmp, an emptied /run); a link on the way, such as
                // /var/run, stays.
                links.putAll(seen);
                return null;
            }
            Path bind = widen(r, k);
            if (bind == null
                    || HostSockets.underAny(bind, forbidden)
                    || forbidden.stream().anyMatch(f -> f.startsWith(bind))) {
                return null;
            }
            folders.add(bind);
            links.putAll(seen);
            return bind;
        }

        /** What {@code r}, a real path, brings in; null when nothing may be bound for it. */
        private Path widen(Path r, Kind k) {
            boolean dir = Files.isDirectory(r, LinkOption.NOFOLLOW_LINKS);
            Path base = switch (k) {
                case SELF, PATH_ENTRY -> r;
                case PROGRAM -> dir ? r : r.getParent();
                case ARGUMENT -> dir || never(r.getParent()) ? r : r.getParent();
            };
            if (base == null || never(base)) {
                return k == Kind.PROGRAM && !never(r) ? r : null;
            }
            Path name = base.getFileName();
            if ((k == Kind.PROGRAM || k == Kind.PATH_ENTRY)
                    && name != null
                    && name.toString().equals("bin")) {
                Path prefix = base.getParent();
                if (prefix != null && !never(prefix)) {
                    return prefix;
                }
            }
            return base;
        }

        /** {@code /}, /tmp, the home and the folders above them, and the folders above the session's temp folder. */
        private boolean never(Path x) {
            if (x == null || x.getNameCount() == 0 || ChildSandbox.TMP.startsWith(x)) {
                return true;
            }
            for (Path h : homes) {
                if (h.startsWith(x)) {
                    return true;
                }
            }
            return sessionTmp != null && sessionTmp.startsWith(x) && !sessionTmp.equals(x);
        }

        /**
         * {@code p}'s real path, following each link on the way and noting where it is and what it says; null when the path
         * doesn't exist or has too many links.
         */
        private static Path walk(Path p, Map<Path, String> seen) {
            Deque<Path> rest = new ArrayDeque<>();
            p.forEach(rest::add);
            Path cur = ROOT;
            int hops = 0;
            while (!rest.isEmpty()) {
                String name = rest.pollFirst().toString();
                if (name.equals(".") || name.isEmpty()) {
                    continue;
                }
                if (name.equals("..")) {
                    cur = cur.getParent() == null ? ROOT : cur.getParent();
                    continue;
                }
                Path next = cur.resolve(name);
                if (Files.isSymbolicLink(next)) {
                    if (++hops > MAX_HOPS) {
                        return null;
                    }
                    Path target;
                    try {
                        target = Files.readSymbolicLink(next);
                    } catch (IOException | UnsupportedOperationException e) {
                        return null;
                    }
                    seen.putIfAbsent(next, target.toString());
                    List<Path> t = new ArrayList<>();
                    target.forEach(t::add);
                    for (int i = t.size() - 1; i >= 0; i--) {
                        rest.addFirst(t.get(i));
                    }
                    if (target.isAbsolute()) {
                        cur = ROOT;
                    }
                    continue;
                }
                if (!Files.exists(next, LinkOption.NOFOLLOW_LINKS)) {
                    return null;
                }
                cur = next;
            }
            return cur;
        }

        RootAllowlist build() {
            List<Path> kept = new ArrayList<>();
            for (Path f : folders) {
                if (!HostSockets.underAny(f, kept)) {
                    kept.add(f);
                }
            }
            Map<Path, String> ls = new LinkedHashMap<>();
            for (Map.Entry<Path, String> l : links.entrySet()) {
                if (!HostSockets.underAny(l.getKey(), kept) && !HostSockets.underAny(l.getKey(), own)) {
                    ls.put(l.getKey(), l.getValue());
                }
            }
            List<Path> byDescriptor = kept.stream()
                    .filter(f -> readable.stream().anyMatch(r -> r.startsWith(f)))
                    .toList();
            List<Path> toolReads = kept.stream()
                    .filter(f -> reads.stream().anyMatch(r -> r.startsWith(f)))
                    .toList();
            return new RootAllowlist(kept, ls, byDescriptor, toolReads);
        }

        static Path real(Path p) {
            try {
                return p.toRealPath();
            } catch (IOException e) {
                return p.toAbsolutePath().normalize();
            }
        }
    }
}
