package dev.jharness.lsp;

import java.io.Closeable;
import java.io.IOException;
import java.lang.foreign.Arena;
import java.lang.foreign.MemorySegment;
import java.nio.ByteBuffer;
import java.nio.channels.ClosedChannelException;
import java.nio.channels.NonWritableChannelException;
import java.nio.channels.SeekableByteChannel;
import java.nio.file.AccessDeniedException;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.DirectoryStream;
import java.nio.file.FileSystemException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.NotDirectoryException;
import java.nio.file.OpenOption;
import java.nio.file.Path;
import java.nio.file.SecureDirectoryStream;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributeView;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFileAttributes;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * Spec 203 (D-229, #312 D2): a workspace folder held open, whose names are opened without following a link and without
 * ever blocking. Java has no {@code O_NONBLOCK}, so its {@link SecureDirectoryStream} waits forever opening a FIFO swapped
 * in for a file or a folder. Here every open of an existing name is {@code openat(folder, name, O_NONBLOCK | O_NOFOLLOW |
 * O_CLOEXEC | O_NOCTTY)} through the Foreign Function and Memory API ({@link Posix}), and the descriptor is checked with
 * {@code fstat} before anything else is done with it: a folder must be a folder ({@code O_DIRECTORY} too), a file to read
 * or change the mode of must be a plain file. A FIFO, a device or a socket is refused at once, never read.
 *
 * <p>The rest (attributes without following a link, a new file with {@code CREATE_NEW}, a rename and a delete in the
 * folder) goes through a {@link SecureDirectoryStream} on the very same folder: the JDK's, opened on this descriptor
 * through {@code /proc/self/fd/N} (Linux) or {@code /dev/fd/N} (macOS), which name the open folder itself, never a path
 * that could be swapped. Its file key must be the descriptor's, or the folder is refused. None of those calls opens an
 * existing name, so none can block on a FIFO. Nothing here can open an existing name another way.
 *
 * <p>Not thread-safe: one caller uses a folder and closes it.
 */
public final class NonBlockingFolder implements Closeable {

    /** Refused without being read: what has the name isn't a plain file (a FIFO, a device, a socket, a folder or a link). */
    public static final class NotAFile extends FileSystemException {
        private static final long serialVersionUID = 1L;

        private final String kind;

        NotAFile(Path name, String kind) {
            super(name.toString(), null, "not a plain file (" + kind + "), refused without reading it");
            this.kind = kind;
        }

        /** What it is instead, such as {@code a FIFO}. */
        public String kind() {
            return kind;
        }
    }

    /**
     * #325 review F1, F2: what has the name isn't the file checked (another file swapped in, or a name whose bytes would
     * open a different file); refused without being read or changed.
     */
    public static final class NotTheFileChecked extends FileSystemException {
        private static final long serialVersionUID = 1L;

        NotTheFileChecked(Path name) {
            super(
                    name.toString(),
                    null,
                    "not the file checked (swapped meanwhile, or a name that isn't valid text here); refused");
        }
    }

    private final int fd;
    private final SecureDirectoryStream<Path> stream;
    private volatile boolean closed;

    private NonBlockingFolder(int fd, SecureDirectoryStream<Path> stream) {
        this.fd = fd;
        this.stream = stream;
    }

    private static volatile Runnable watch;

    /**
     * For tests: {@code w} runs on the calling thread right before each open of an existing name (a folder after its type
     * was read, a file to read, a file whose mode is set), so a test can swap something in there; null to stop.
     */
    public static void watchOpens(Runnable w) {
        watch = w;
    }

    private static void watched() {
        Runnable w = watch;
        if (w != null) {
            w.run();
        }
    }

    /** Whether this platform has non-blocking opens (Linux on x86-64 or AArch64, macOS on AArch64). */
    public static boolean supported() {
        return Posix.PLATFORM != null;
    }

    /**
     * The folder {@code root}, which is followed if it is a link (as {@link Files#newDirectoryStream(Path)} does); opened
     * without blocking, and refused when it isn't a folder.
     */
    public static NonBlockingFolder open(Path root) throws IOException {
        Posix.Platform p = platform();
        int flags = p.oDirectory() | p.oNonblock() | p.oCloexec() | p.oNoctty();
        int dfd;
        try {
            Path abs = root.toAbsolutePath();
            byte[] bytes = Posix.pathBytes(abs);
            if (bytes == null) {
                throw new FileSystemException(abs.toString(), null, "a path that isn't valid text here; refused");
            }
            dfd = Posix.openat(p.atFdcwd(), bytes, flags);
        } catch (Posix.Failed e) {
            throw folderError(root, e, p);
        }
        return wrap(root, dfd);
    }

    /**
     * The folder {@code name} in this one, never following a link and never blocking. Its type is read first, so
     * anything else at the name (a link, a file, a FIFO) is refused without an open.
     *
     * @throws NoSuchFileException when nothing has the name
     * @throws NotDirectoryException when the name isn't a folder (a link, a file, a FIFO)
     */
    public NonBlockingFolder folder(Path name) throws IOException {
        ensureOpen();
        byte[] n = oneName(name);
        BasicFileAttributes a = attributes(name);
        if (!a.isDirectory()) {
            throw new NotDirectoryException(name + " (" + (a.isSymbolicLink() ? "a link" : "not a folder") + ")");
        }
        Posix.Platform p = platform();
        watched();
        int child;
        try {
            child = Posix.openat(fd, n, p.oDirectory() | p.oNofollow() | p.oNonblock() | p.oCloexec() | p.oNoctty());
        } catch (Posix.Failed e) {
            throw folderError(name, e, p);
        }
        try {
            sameFile(name, child, a.fileKey());
        } catch (IOException | RuntimeException e) {
            Posix.close(child);
            throw e;
        }
        return wrap(name, child);
    }

    /**
     * The plain file {@code name} in this folder, opened for reading without following a link and without blocking; a
     * FIFO, a device, a socket, a folder or a link is refused ({@link NotAFile}) before a byte is read, and so is any file
     * but the one whose key the caller checked ({@link NotTheFileChecked}).
     *
     * @param key the {@code fileKey()} the caller read for the name
     */
    public SeekableByteChannel forReading(Path name, Object key) throws IOException {
        ensureOpen();
        int file = openFile(name, false, key);
        try {
            Posix.blocking(file, platform().oNonblock());
        } catch (IOException | RuntimeException e) {
            Posix.close(file);
            throw e;
        }
        return new ReadChannel(file);
    }

    /**
     * Sets the permission bits of the plain file {@code name}, not following a link and never blocking: the file is
     * opened as {@link #forReading} does (for writing, without truncating, when it can't be read), checked, then {@code
     * fchmod}ed, only when it is the file whose key the caller checked (#325 review F2).
     *
     * @param key the {@code fileKey()} of the file meant
     */
    public void setPermissions(Path name, Set<PosixFilePermission> perms, Object key) throws IOException {
        ensureOpen();
        int file;
        try {
            file = openFile(name, false, key);
        } catch (AccessDeniedException e) {
            file = openFile(name, true, key);
        }
        try {
            Posix.fchmod(file, mode(perms));
        } catch (Posix.Failed e) {
            throw error(name, e, platform());
        } finally {
            Posix.close(file);
        }
    }

    /** The attributes of {@code name} in this folder, not following a link; opens nothing. */
    public BasicFileAttributes attributes(Path name) throws IOException {
        ensureOpen();
        oneName(name);
        return stream.getFileAttributeView(name, BasicFileAttributeView.class, LinkOption.NOFOLLOW_LINKS)
                .readAttributes();
    }

    /** This folder's own attributes. */
    public BasicFileAttributes attributes() throws IOException {
        ensureOpen();
        return stream.getFileAttributeView(BasicFileAttributeView.class).readAttributes();
    }

    /** The POSIX attributes of {@code name}, not following a link; null where the system has none. Opens nothing. */
    public PosixFileAttributes posixAttributes(Path name) throws IOException {
        ensureOpen();
        oneName(name);
        PosixFileAttributeView v =
                stream.getFileAttributeView(name, PosixFileAttributeView.class, LinkOption.NOFOLLOW_LINKS);
        return v == null ? null : v.readAttributes();
    }

    private static final Set<OpenOption> NEW_FILE =
            Set.of(StandardOpenOption.WRITE, StandardOpenOption.CREATE_NEW, LinkOption.NOFOLLOW_LINKS);

    /**
     * A new file {@code name}, for writing; refused when anything has the name ({@code CREATE_NEW}, so never a link, a FIFO
     * or another name of a file elsewhere).
     *
     * @param perms its permission bits (the umask may narrow them), or null for the default
     */
    public SeekableByteChannel createNew(Path name, Set<PosixFilePermission> perms) throws IOException {
        ensureOpen();
        oneName(name);
        return perms == null
                ? stream.newByteChannel(name, NEW_FILE)
                : stream.newByteChannel(name, NEW_FILE, PosixFilePermissions.asFileAttribute(perms));
    }

    /** Renames {@code from} to {@code to} in this folder, over what has that name; follows neither. */
    public void rename(Path from, Path to) throws IOException {
        ensureOpen();
        oneName(from);
        oneName(to);
        stream.move(from, stream, to);
    }

    /** Removes the name {@code name} (not a folder), not following a link. */
    public void deleteFile(Path name) throws IOException {
        ensureOpen();
        oneName(name);
        stream.deleteFile(name);
    }

    /**
     * Removes the folder {@code root} and all it holds, as far as it can. Every folder is opened from the one above it,
     * never following a link, and every name is removed in the open folder that held it. So a process that swaps a folder
     * for a link meanwhile sends nothing elsewhere: the link itself is removed. (Listing the tree first and then deleting
     * by full path would follow it.)
     *
     * @return whether it is gone
     */
    public static boolean deleteTree(Path root) {
        Path abs = root.toAbsolutePath().normalize();
        Path above = abs.getParent();
        Path name = abs.getFileName();
        if (above == null || name == null) {
            return false;
        }
        try (NonBlockingFolder parent = open(above)) {
            return parent.deleteAll(name);
        } catch (IOException e) {
            return !Files.exists(abs, LinkOption.NOFOLLOW_LINKS);
        }
    }

    private boolean deleteAll(Path name) {
        try {
            if (!stream.getFileAttributeView(name, BasicFileAttributeView.class, LinkOption.NOFOLLOW_LINKS)
                    .readAttributes()
                    .isDirectory()) {
                stream.deleteFile(name);
                return true;
            }
            boolean all = true;
            try (NonBlockingFolder f = folder(name)) {
                f.makeWritable();
                // Read whole before the first delete, which some file systems' listings don't bear.
                List<Path> names = new ArrayList<>();
                f.stream.forEach(p -> names.add(p.getFileName()));
                for (Path n : names) {
                    all &= f.deleteAll(n);
                }
            } catch (NotDirectoryException | NotTheFileChecked e) {
                // Swapped since it was looked at: what has the name now is a link or a file, or stays.
                stream.deleteFile(name);
                return true;
            }
            if (all) {
                stream.deleteDirectory(name);
            }
            return all;
        } catch (NoSuchFileException e) {
            return true;
        } catch (IOException | DirectoryIteratorException e) {
            return false;
        }
    }

    /** What a read-only folder of the user's holds (a Go module cache's) can't be deleted before. */
    private void makeWritable() throws IOException {
        PosixFileAttributeView v = stream.getFileAttributeView(PosixFileAttributeView.class);
        if (v != null && !v.readAttributes().permissions().contains(PosixFilePermission.OWNER_WRITE)) {
            v.setPermissions(PosixFilePermissions.fromString("rwx------"));
        }
    }

    /** Removes the empty folder {@code name}, not following a link. */
    public void deleteFolder(Path name) throws IOException {
        ensureOpen();
        oneName(name);
        stream.deleteDirectory(name);
    }

    @Override
    public void close() throws IOException {
        if (closed) {
            return;
        }
        closed = true;
        try {
            stream.close();
        } finally {
            Posix.close(fd);
        }
    }

    private void ensureOpen() throws ClosedChannelException {
        if (closed) {
            throw new ClosedChannelException();
        }
    }

    /** Opens {@code name} without blocking and returns its descriptor only when it is the plain file with {@code key}. */
    private int openFile(Path name, boolean write, Object key) throws IOException {
        byte[] n = oneName(name);
        Posix.Platform p = platform();
        int flags = (write ? p.oWronly() : 0) | p.oNofollow() | p.oNonblock() | p.oCloexec() | p.oNoctty();
        watched();
        int file;
        try {
            file = Posix.openat(fd, n, flags);
        } catch (Posix.Failed e) {
            throw error(name, e, p);
        }
        try {
            Posix.Stat st = Posix.fstat(file);
            if (st.type() != Posix.S_IFREG) {
                throw new NotAFile(name, Posix.kind(st.type()));
            }
            if (key == null || !key.toString().equals(st.javaFileKey())) {
                throw new NotTheFileChecked(name);
            }
            return file;
        } catch (IOException | RuntimeException e) {
            Posix.close(file);
            throw e;
        }
    }

    private static Posix.Platform platform() throws IOException {
        Posix.Platform p = Posix.PLATFORM;
        if (p == null) {
            throw new IOException(
                    "this system can't open a file without blocking (non-blocking opens are for Linux and macOS on AArch64)");
        }
        return p;
    }

    /** The descriptor {@code dfd} of a folder, with the JDK's folder stream on the same folder; closed on any failure. */
    // The stream outlives this call: the folder returned owns and closes it.
    @SuppressWarnings("StreamResourceLeak")
    private static NonBlockingFolder wrap(Path name, int dfd) throws IOException {
        try {
            Posix.Stat st = Posix.fstat(dfd);
            if (st.type() != Posix.S_IFDIR) {
                throw new NotDirectoryException(name + " (" + Posix.kind(st.type()) + ")");
            }
            Path self = Path.of(
                    Posix.MACOS_AARCH64.equals(Posix.PLATFORM) ? "/dev/fd" : "/proc/self/fd", Integer.toString(dfd));
            DirectoryStream<Path> ds = Files.newDirectoryStream(self);
            if (!(ds instanceof SecureDirectoryStream<Path> sds)) {
                ds.close();
                throw new IOException("this system has no SecureDirectoryStream, so " + name + " isn't opened");
            }
            try {
                Object key = sds.getFileAttributeView(BasicFileAttributeView.class)
                        .readAttributes()
                        .fileKey();
                if (key == null || !key.toString().equals(st.javaFileKey())) {
                    throw new IOException(name + " couldn't be held open: " + self + " isn't the folder opened (" + key
                            + ", not " + st.javaFileKey() + ")");
                }
            } catch (IOException | RuntimeException e) {
                sds.close();
                throw e;
            }
            return new NonBlockingFolder(dfd, sds);
        } catch (IOException | RuntimeException e) {
            Posix.close(dfd);
            throw e;
        }
    }

    /**
     * The bytes of the one name {@code name} is, for {@code openat}; anything with a separator, {@code .} or {@code ..} is
     * refused, and so is a name whose string doesn't give the same bytes back (#325 review F1).
     */
    private static byte[] oneName(Path name) throws IOException {
        String s = name.toString();
        if (name.isAbsolute()
                || name.getNameCount() != 1
                || s.isEmpty()
                || s.equals(".")
                || s.equals("..")
                || s.indexOf('/') >= 0
                || s.indexOf('\0') >= 0) {
            throw new FileSystemException(s, null, "not one name in the folder");
        }
        byte[] b = Posix.pathBytes(name);
        if (b == null) {
            throw new FileSystemException(s, null, "a name that isn't valid text here; refused");
        }
        return b;
    }

    /** The descriptor {@code d} must be the file whose key was read for {@code name}. */
    private static void sameFile(Path name, int d, Object key) throws IOException {
        if (key == null || !key.toString().equals(Posix.fstat(d).javaFileKey())) {
            throw new NotTheFileChecked(name);
        }
    }

    private static IOException folderError(Path name, Posix.Failed e, Posix.Platform p) {
        if (e.errno == Posix.ENOTDIR || e.errno == p.eloop()) {
            return new NotDirectoryException(name + " (not a folder any more)");
        }
        return error(name, e, p);
    }

    private static IOException error(Path name, Posix.Failed e, Posix.Platform p) {
        String n = name.toString();
        if (e.errno == Posix.ENOENT) {
            return new NoSuchFileException(n);
        }
        if (e.errno == Posix.EACCES || e.errno == Posix.EPERM) {
            return new AccessDeniedException(n);
        }
        if (e.errno == p.eloop()) {
            return new NotAFile(name, "a link");
        }
        if (e.errno == Posix.ENXIO || e.errno == p.eopnotsupp()) {
            return new NotAFile(name, "a socket or a device");
        }
        return new FileSystemException(n, null, e.getMessage());
    }

    /** The {@code chmod} bits of {@code perms}. */
    static int mode(Set<PosixFilePermission> perms) {
        int m = 0;
        for (PosixFilePermission q : perms) {
            m |= switch (q) {
                case OWNER_READ -> 0400;
                case OWNER_WRITE -> 0200;
                case OWNER_EXECUTE -> 0100;
                case GROUP_READ -> 040;
                case GROUP_WRITE -> 020;
                case GROUP_EXECUTE -> 010;
                case OTHERS_READ -> 04;
                case OTHERS_WRITE -> 02;
                case OTHERS_EXECUTE -> 01;
            };
        }
        return m;
    }

    /** A plain file's descriptor, read with {@code pread} at the channel's own position; never written. Thread-safe. */
    static final class ReadChannel implements SeekableByteChannel {

        /** Bytes read per call at most. */
        private static final int CHUNK = 64 << 10;

        private final int fd;
        private long position;
        private boolean closed;

        ReadChannel(int fd) {
            this.fd = fd;
        }

        @Override
        public synchronized int read(ByteBuffer dst) throws IOException {
            check();
            int n = Math.min(dst.remaining(), CHUNK);
            if (n == 0) {
                return 0;
            }
            try (Arena arena = Arena.ofConfined()) {
                MemorySegment seg = arena.allocate(n);
                long r = Posix.pread(fd, seg, position);
                if (r == 0) {
                    return -1;
                }
                dst.put(seg.asSlice(0, r).asByteBuffer());
                position += r;
                return (int) r;
            }
        }

        @Override
        public int write(ByteBuffer src) {
            throw new NonWritableChannelException();
        }

        @Override
        public synchronized long position() throws IOException {
            check();
            return position;
        }

        @Override
        public synchronized SeekableByteChannel position(long newPosition) throws IOException {
            check();
            if (newPosition < 0) {
                throw new IllegalArgumentException("negative position");
            }
            position = newPosition;
            return this;
        }

        @Override
        public synchronized long size() throws IOException {
            check();
            return Posix.fstat(fd).size();
        }

        @Override
        public SeekableByteChannel truncate(long size) {
            throw new NonWritableChannelException();
        }

        @Override
        public synchronized boolean isOpen() {
            return !closed;
        }

        @Override
        public synchronized void close() {
            if (!closed) {
                closed = true;
                Posix.close(fd);
            }
        }

        private void check() throws ClosedChannelException {
            if (closed) {
                throw new ClosedChannelException();
            }
        }
    }
}
