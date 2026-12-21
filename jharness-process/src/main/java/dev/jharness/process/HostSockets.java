package dev.jharness.process;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeSet;
import java.util.function.Predicate;

/**
 * Spec 194 (D-226): the Unix sockets of services outside the sandbox, which a bubblewrap child must not reach. A read-only
 * bind doesn't stop {@code connect()}, and a service on the other end (the session bus, the system bus, a container engine,
 * an agent) may act outside the sandbox for whoever connects. Two rules close them:
 * <ol>
 * <li>The folders where services keep their sockets are empty in every child: {@code /run}, and {@code /var/run} when it is
 * a real folder. A few things builds read there are put back.</li>
 * <li>Every socket bound with a path in the host's network namespace ({@code /proc/net/unix}) gets {@code /dev/null} bound
 * over it where a child would see it. Children have network namespaces of their own, so each socket listed there was bound
 * by a process outside every sandbox; only the session's proxy socket is let through.</li>
 * </ol>
 * Abstract sockets need nothing: they belong to the network namespace, and each child has its own.
 *
 * @param folders the folders every child sees empty
 * @param bound the absolute paths of the sockets bound in the host's network namespace
 */
record HostSockets(List<Path> folders, List<Path> bound) {

    static final Path RUN = Path.of("/run");
    static final Path VAR_RUN = Path.of("/var/run");
    static final Path PROC_NET_UNIX = Path.of("/proc/net/unix");
    static final Path RESOLV_CONF = Path.of("/etc/resolv.conf");

    /** NixOS keeps its system profile, setuid wrappers and GPU drivers under /run: links and folders, no sockets. */
    static final List<String> RUN_KEPT =
            List.of("current-system", "booted-system", "wrappers", "opengl-driver", "opengl-driver-32");

    /** A run that would need more binds over sockets than this is refused rather than run with some of them reachable. */
    static final int MAX_COVERED = 2000;

    static final HostSockets NONE = new HostSockets(List.of(), List.of());

    HostSockets {
        folders = List.copyOf(folders);
        bound = List.copyOf(bound);
    }

    /**
     * This machine's: the runtime folders, and the sockets in {@code /proc/net/unix}.
     *
     * @throws OperationException when {@code /proc/net/unix} can't be read: without it, sockets outside the runtime folders
     *     would stay reachable
     */
    static HostSockets read() {
        String list;
        try {
            list = Files.readString(PROC_NET_UNIX);
        } catch (IOException | RuntimeException e) {
            throw new OperationException("cannot read " + PROC_NET_UNIX
                    + " to keep services' sockets out of the sandbox: " + e.getMessage());
        }
        return new HostSockets(runtimeFolders(), parse(list));
    }

    /**
     * {@link #read} on Linux; elsewhere, where only a test builds bubblewrap arguments, nothing. On Linux an unreadable
     * listing still fails closed.
     */
    static HostSockets ofThisHost() {
        return System.getProperty("os.name", "")
                        .toLowerCase(java.util.Locale.ROOT)
                        .contains("linux")
                ? read()
                : NONE;
    }

    /**
     * {@code /run}, and {@code /var/run} when it is a folder rather than the usual link to /run. A runtime folder elsewhere
     * ({@code XDG_RUNTIME_DIR} under /tmp is already emptied) is covered socket by socket.
     */
    static List<Path> runtimeFolders() {
        List<Path> out = new ArrayList<>();
        if (Files.isDirectory(RUN, LinkOption.NOFOLLOW_LINKS)) {
            out.add(RUN);
        }
        if (Files.isDirectory(VAR_RUN, LinkOption.NOFOLLOW_LINKS)) {
            out.add(VAR_RUN);
        }
        return List.copyOf(out);
    }

    /**
     * The absolute paths in a {@code /proc/net/unix} listing ({@code Num RefCount Protocol Flags Type St Inode Path}). Unbound
     * sockets have no path, abstract ones start with {@code @}; a relative path can't be placed and is left out.
     */
    static List<Path> parse(String procNetUnix) {
        TreeSet<Path> out = new TreeSet<>();
        for (String line : procNetUnix.split("\n")) {
            String[] f = line.strip().split("\\s+", 8);
            if (f.length == 8 && f[7].startsWith("/") && f[7].indexOf('\0') < 0) {
                try {
                    out.add(Path.of(f[7]).normalize());
                } catch (java.nio.file.InvalidPathException e) {
                    // not a path this JVM can name
                }
            }
        }
        return List.copyOf(out);
    }

    /** Whether {@code folders} includes /run: then the NixOS links and resolv.conf's target are put back. */
    private boolean emptiesRun() {
        return folders.contains(RUN);
    }

    /**
     * The bubblewrap arguments that empty the folders and put back what builds read there: the NixOS entries (a link stays a
     * link, a folder is bound read-only) and the file {@code /etc/resolv.conf} leads to.
     */
    List<String> emptyFolders() {
        List<String> a = new ArrayList<>();
        for (Path f : folders) {
            a.addAll(List.of("--tmpfs", f.toString()));
        }
        for (Path k : kept()) {
            if (Files.isSymbolicLink(k)) {
                try {
                    a.addAll(List.of("--symlink", Files.readSymbolicLink(k).toString(), k.toString()));
                } catch (IOException e) {
                    // gone since: nothing to put back
                }
            } else {
                a.addAll(List.of("--ro-bind", k.toString(), k.toString()));
            }
        }
        return a;
    }

    /** What {@link #emptyFolders} puts back, as the paths a child sees. */
    List<Path> kept() {
        List<Path> out = new ArrayList<>();
        if (!emptiesRun()) {
            return out;
        }
        for (String n : RUN_KEPT) {
            Path k = RUN.resolve(n);
            if (Files.isSymbolicLink(k) || Files.isDirectory(k, LinkOption.NOFOLLOW_LINKS)) {
                out.add(k);
            }
        }
        // The stub resolver's file on systemd-resolved machines. Children have no network of their own, so DNS isn't
        // used,
        // but tools that read the file to set up keep working; the varlink sockets next to it stay gone.
        Path resolv = real(RESOLV_CONF);
        if (!resolv.equals(RESOLV_CONF)
                && underAny(resolv, folders)
                && Files.isRegularFile(resolv, LinkOption.NOFOLLOW_LINKS)) {
            out.add(resolv);
        }
        return out;
    }

    /**
     * The host's sockets a child would see, which get {@code /dev/null} bound over them: each listed socket, by its real path,
     * that the child sees ({@link #visible}), except {@code allowed}.
     *
     * @param emptied what the child sees empty or not at all: the runtime folders, /tmp, /dev, the hidden folders
     * @param boundBack what is bound again inside them: the workspace, the session's folders, paths the run names
     * @throws OperationException when there are more than {@link #MAX_COVERED}
     */
    List<Path> covered(List<Path> emptied, List<Path> boundBack, List<Path> allowed) {
        return covered(emptied, boundBack, allowed, EVERYWHERE);
    }

    /** As if the child's root were a read-only view of {@code /}, as before spec 197. */
    static final List<Path> EVERYWHERE = List.of(Path.of("/"));

    /**
     * Spec 197: {@link #covered(List, List, List)} for a child whose root holds only {@code shown} (the allowlist's folders)
     * and {@code boundBack}; a socket in neither isn't in its root and needs no cover.
     */
    List<Path> covered(List<Path> emptied, List<Path> boundBack, List<Path> allowed, List<Path> shown) {
        return covered(emptied, boundBack, allowed, shown, HostSockets::isSocket);
    }

    List<Path> covered(List<Path> emptied, List<Path> boundBack, List<Path> allowed, Predicate<Path> socket) {
        return covered(emptied, boundBack, allowed, EVERYWHERE, socket);
    }

    List<Path> covered(
            List<Path> emptied, List<Path> boundBack, List<Path> allowed, List<Path> shown, Predicate<Path> socket) {
        List<Path> allow = allowed.stream().map(HostSockets::real).toList();
        TreeSet<Path> out = new TreeSet<>();
        for (Path r : candidates(
                socket,
                d -> visible(d, emptied, boundBack, shown)
                        || HostSockets.underAny(d, boundBack)
                        || boundBack.stream().anyMatch(b -> b.startsWith(d)))) {
            if (!allow.contains(r) && socket.test(r) && visible(r, emptied, boundBack, shown)) {
                out.add(r);
            }
        }
        if (out.size() > MAX_COVERED) {
            throw new OperationException(
                    "more than " + MAX_COVERED + " Unix sockets of other programs are in reach of the sandbox ("
                            + out.size() + "); JHarness runs nothing rather than leave some connectable");
        }
        return List.copyOf(out);
    }

    /**
     * Each listed socket by its real path, and every other socket in its folder: a program may bind a socket under a
     * temporary name and rename it into place (ssh's control sockets do), and the kernel keeps showing the name it was bound
     * with; and a socket bound by a relative path next to another isn't placed by the listing either. Only the folder is
     * read, not what lies below it.
     */
    private List<Path> candidates(Predicate<Path> socket, Predicate<Path> seen) {
        TreeSet<Path> out = new TreeSet<>();
        TreeSet<Path> folders = new TreeSet<>();
        for (Path b : bound) {
            Path r = real(b);
            out.add(r);
            Path dir = r.getParent();
            if (dir != null) {
                folders.add(dir);
            }
        }
        for (Path given : folders) {
            // Where it really is: a socket renamed away is gone from the path it was bound through, which may be a
            // link.
            Path dir = real(given);
            if (!seen.test(dir)) {
                // Spec 197: a folder the child's root doesn't hold; nothing in it can be in reach.
                continue;
            }
            try (var list = Files.list(dir)) {
                list.limit(MAX_COVERED * 4L).filter(socket).forEach(f -> out.add(real(f)));
            } catch (IOException | RuntimeException e) {
                // a folder this user can't list holds nothing it can reach by name either, unless it knows the name
            }
        }
        return List.copyOf(out);
    }

    /**
     * Whether a child sees {@code p}: the deepest of the emptied and bound-back folders holding it decides, as bubblewrap's
     * later, deeper mounts sit on the earlier ones; under none of them it is in the read-only view of /.
     */
    static boolean visible(Path p, List<Path> emptied, List<Path> boundBack) {
        return visible(p, emptied, boundBack, EVERYWHERE);
    }

    /**
     * Spec 197: the same with a root that holds only {@code shown} (bound first, read-only) and {@code boundBack}: a path in
     * neither isn't in it; otherwise it is seen unless an emptied folder holds it and no bound-back folder as deep or deeper
     * does. A shown folder never wins over an emptied one: it is bound first, so a later empty folder above it hides it.
     */
    static boolean visible(Path p, List<Path> emptied, List<Path> boundBack, List<Path> shown) {
        int empty = deepest(p, emptied);
        int back = deepest(p, boundBack);
        int seen = deepest(p, shown);
        if (seen < 0 && back < 0) {
            return false;
        }
        return empty < 0 || back >= empty;
    }

    private static int deepest(Path p, List<Path> roots) {
        int best = -1;
        for (Path r : roots) {
            if (p.startsWith(r)) {
                best = Math.max(best, r.getNameCount());
            }
        }
        return best;
    }

    static boolean underAny(Path p, List<Path> roots) {
        for (Path r : roots) {
            if (p.startsWith(r)) {
                return true;
            }
        }
        return false;
    }

    static boolean isSocket(Path p) {
        try {
            return Files.readAttributes(p, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS)
                    .isOther();
        } catch (IOException e) {
            return false;
        }
    }

    private static Path real(Path p) {
        try {
            return p.toRealPath();
        } catch (IOException e) {
            return p.toAbsolutePath().normalize();
        }
    }
}
