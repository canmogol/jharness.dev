package dev.jharness.process;

import java.io.IOException;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Spec 201 (threat model F-13): the paths a bubblewrap child reads back, opened by JHarness before the child starts and
 * handed to bubblewrap as descriptors ({@code --ro-bind-fd}), so a path swapped for a link after the check binds the file
 * that was checked or nothing. Each path is opened from {@code /} one name at a time, never following a link: folders
 * with {@code O_PATH | O_DIRECTORY | O_NOFOLLOW}, the last name with {@code O_PATH | O_NOFOLLOW}; it must be a folder or a
 * plain file. A path that can't be opened that way refuses the run.
 *
 * <p>The child gets descriptor {@code 3 + i} for the {@code i}-th path; bubblewrap closes each once it is bound, so the
 * program it runs never holds one. JHarness's own copies are closed by {@link #close()}, once the child has started.
 */
final class ReadsDescriptors implements AutoCloseable {

    /** Paths bound by descriptor in one run, at most, as many as the deny list may hide; more refuse the run. */
    static final int MAX = ChildSandbox.MAX_HIDDEN_FILES;

    /** Descriptors left for everything else JHarness has open while a run with many binds starts. */
    static final int SPARE_DESCRIPTORS = 256;

    /** The first bubblewrap with {@code --ro-bind-fd}. */
    static final int[] MIN_BUBBLEWRAP = {0, 8, 0};

    private final Runnable beforeOpen;
    private final List<Integer> fds = new ArrayList<>();
    private boolean closed;
    private long limit = -1;

    /** @param beforeOpen runs before each open (a test hook) */
    ReadsDescriptors(Runnable beforeOpen) {
        this.beforeOpen = java.util.Objects.requireNonNull(beforeOpen, "beforeOpen");
    }

    /**
     * Opens {@code path} and returns bubblewrap's arguments that bind it read-only at {@code dest}.
     *
     * @throws OperationException when it can't be opened without following a link, isn't a folder or a plain file, or
     *     there are more than {@link #MAX}
     */
    synchronized List<String> bind(Path path, Path dest) {
        if (closed) {
            throw new IllegalStateException("closed");
        }
        // bubblewrap closes each descriptor once it is bound, so a path bound twice is opened twice.
        if (fds.size() >= MAX) {
            throw new OperationException(
                    "this run reads back more than " + MAX + " paths (reads, processes.readable and deny-listed"
                            + " workspace files); the OS sandbox can't bind them all safely, so nothing runs");
        }
        if (limit < 0) {
            try {
                limit = Libc.openFilesLimit();
            } catch (IOException e) {
                limit = 1024;
            }
        }
        String few = tooFewDescriptors(fds.size() + 1, limit);
        if (few != null) {
            throw new OperationException(few);
        }
        beforeOpen.run();
        fds.add(open(path));
        int i = fds.size() - 1;
        return List.of("--ro-bind-fd", Integer.toString(3 + i), dest.toString());
    }

    /** JHarness's descriptors, in the order the child gets them as 3, 4, ... */
    synchronized int[] descriptors() {
        return fds.stream().mapToInt(Integer::intValue).toArray();
    }

    synchronized boolean isEmpty() {
        return fds.isEmpty();
    }

    @Override
    public synchronized void close() {
        if (!closed) {
            closed = true;
            fds.forEach(Libc::close);
        }
    }

    /**
     * Why {@code n} binds don't fit under the soft limit {@code soft} on open descriptors, or null: each needs its own and,
     * while the run starts, a copy above the child's numbers, besides the ones JHarness keeps open.
     */
    static String tooFewDescriptors(int n, long soft) {
        if (3 + 2L * n + SPARE_DESCRIPTORS <= soft) {
            return null;
        }
        return "this run reads back " + n
                + " paths (reads, processes.readable and deny-listed workspace files), more than the limit" + " of "
                + soft
                + " open files (ulimit -n) leaves room to bind safely, so nothing runs. Raise the limit, or read back fewer";
    }

    /** {@code openat}, replaceable in tests. */
    interface OpenAt {
        int openat(int dirfd, byte[] name, int flags) throws IOException;
    }

    /** Opens {@code path}, an absolute path, from {@code /} without following a link anywhere. */
    static int open(Path path) {
        return open(path, Libc::openat);
    }

    static int open(Path path, OpenAt calls) {
        String why = "it changed after it was checked";
        Libc.Platform p = Libc.PLATFORM;
        if (p == null) {
            throw new OperationException(
                    "cannot bind " + path + ": " + Libc.unsupported().orElse("unsupported platform"));
        }
        List<byte[]> names = names(path);
        if (names == null) {
            throw new OperationException(
                    "cannot bind " + path + " into the run: its name doesn't map to the same bytes, so nothing runs");
        }
        int fd = -1;
        try {
            fd = calls.openat(Libc.AT_FDCWD, new byte[] {'/'}, Libc.O_PATH | p.oDirectory() | Libc.O_CLOEXEC);
            for (int k = 0; k < names.size(); k++) {
                boolean last = k == names.size() - 1;
                int flags = Libc.O_PATH | p.oNofollow() | Libc.O_CLOEXEC;
                int next;
                try {
                    // Review F4: a folder, the last name too, is opened as one, so an automount point is mounted first.
                    next = calls.openat(fd, names.get(k), flags | p.oDirectory());
                } catch (Libc.Failed f) {
                    if (!last || f.errno != Libc.ENOTDIR) {
                        throw f;
                    }
                    next = calls.openat(fd, names.get(k), flags);
                }
                Libc.close(fd);
                fd = next;
            }
            int type = Libc.fstatMode(fd) & Libc.S_IFMT;
            if (type != Libc.S_IFDIR && type != Libc.S_IFREG) {
                why = type == 0120000 ? "it is a link now" : "it isn't a folder or a plain file";
                throw new IOException(why);
            }
            return fd;
        } catch (IOException e) {
            if (fd >= 0) {
                Libc.close(fd);
            }
            if (e instanceof Libc.Failed f) {
                why = switch (f.errno) {
                    case Libc.ENOENT -> "it is gone";
                    case Libc.ELOOP, Libc.ENOTDIR -> "a link is on its way now";
                    default -> e.getMessage();
                };
            }
            throw new OperationException("cannot bind " + path + " into the run: " + why
                    + ", so nothing runs (spec 201: a read-back path" + " is opened without following links)");
        }
    }

    /** The names on the way to {@code path}, as the bytes the JDK uses, or null when one doesn't round-trip (spec 203's rule). */
    static List<byte[]> names(Path path) {
        if (!path.isAbsolute() || !path.normalize().equals(path)) {
            return null;
        }
        List<byte[]> out = new ArrayList<>();
        for (Path n : path) {
            String s = n.toString();
            try {
                if (s.indexOf('\0') >= 0 || !path.getFileSystem().getPath(s).equals(n)) {
                    return null;
                }
            } catch (InvalidPathException e) {
                return null;
            }
            byte[] b = s.getBytes(Libc.NATIVE_CHARSET);
            if (!new String(b, Libc.NATIVE_CHARSET).equals(s)) {
                return null;
            }
            out.add(b);
        }
        return out.isEmpty() ? null : out;
    }

    private static final Pattern VERSION = Pattern.compile("bubblewrap (\\d+)\\.(\\d+)(?:\\.(\\d+))?");

    /** Why {@code bwrap --version}'s output names a bubblewrap without {@code --ro-bind-fd}, or null when it has it. */
    static String tooOld(String versionOutput) {
        Matcher m = VERSION.matcher(versionOutput == null ? "" : versionOutput);
        if (!m.find()) {
            return "bubblewrap's version is unknown (" + (versionOutput == null ? "" : versionOutput.strip())
                    + "); binding read-back paths" + " safely needs bubblewrap 0.8 or later";
        }
        int[] v = {
            Integer.parseInt(m.group(1)),
            Integer.parseInt(m.group(2)),
            m.group(3) == null ? 0 : Integer.parseInt(m.group(3))
        };
        for (int k = 0; k < 3; k++) {
            if (v[k] != MIN_BUBBLEWRAP[k]) {
                return v[k] > MIN_BUBBLEWRAP[k]
                        ? null
                        : "bubblewrap " + m.group(1) + "." + m.group(2) + " has no --ro-bind-fd; a run that reads"
                                + " back paths (reads, processes.readable) needs bubblewrap 0.8 or later";
            }
        }
        return null;
    }
}
