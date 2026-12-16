package dev.jharness.sandbox;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.SeekableByteChannel;
import java.nio.file.DirectoryStream;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.OpenOption;
import java.nio.file.Path;
import java.nio.file.SecureDirectoryStream;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributeView;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Objects;
import java.util.Set;

import dev.jharness.security.Workspace;

/**
 * Spec 180 review F1: writes and deletes a workspace file without following a link in any part of its path, for edits a
 * language server proposed. The server's own process may change the workspace while the user decides, so the path is
 * checked again as it is written: every folder from the workspace root down must be a plain folder, and the file a plain
 * file or new. Where the platform has {@link SecureDirectoryStream}, each folder is opened relative to its parent, never
 * following a link, and the file is opened in the last one, so a folder swapped for a link at any moment is refused.
 * Linux and macOS have it; elsewhere the edit is refused rather than written by path.
 *
 * <p>Re-review N3: an existing file is never opened. Its new text goes to a new file in the same folder (created with
 * {@code CREATE_NEW}, so it can't be a link, a FIFO or another name of a file elsewhere), which then replaces it by a
 * rename inside the folder. A target with more than one name ({@code unix:nlink} above 1) is refused. Re-review N1: a
 * missing folder is made by path, so its parent's identity is checked right before and after; in a race between them an
 * empty folder may still be made where a swapped parent leads, but nothing is written there.
 *
 * <p>A write or delete either completes or leaves the target as it was (re-review N2): a file this call created and then
 * failed to fill is removed again, through the folder it was created in.
 */
final class PlainFiles {

    private PlainFiles() {}

    static final String UNSUPPORTED = "this system can't write a file without following links (no SecureDirectoryStream), so api.code doesn't apply edits here";

    /** A path that isn't plain any more: a folder became a link or a file, or a new file appeared. */
    static final class NotPlain extends IOException {
        private static final long serialVersionUID = 1L;

        NotPlain(String message) {
            super(message);
        }
    }

    /**
     * Writes {@code data} to {@code file}, creating its missing folders.
     *
     * @param create the file must not exist yet; otherwise it must be a plain file with one name
     */
    static void write(Path root, Path file, byte[] data, boolean create) throws IOException {
        write(root, file, data, create, () -> {});
    }

    /** As {@link #write(Path, Path, byte[], boolean)}; {@code beforeMkdir} runs right before a missing folder is made (tests). */
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes it.
    @SuppressWarnings("ReferenceEquality")
    static void write(Path root, Path file, byte[] data, boolean create, Runnable beforeMkdir) throws IOException {
        List<Path> parts = parts(root, file);
        try (DirectoryStream<Path> top = Files.newDirectoryStream(root)) {
            if (top instanceof SecureDirectoryStream<Path> sds) {
                SecureDirectoryStream<Path> dir = folder(sds, root, parts, true, beforeMkdir);
                try {
                    Path name = parts.getLast();
                    if (create) {
                        create(dir, name, file, data);
                    } else {
                        replace(dir, name, file, data);
                    }
                } finally {
                    if (dir != sds) {
                        dir.close();
                    }
                }
                return;
            }
        }
        throw new NotPlain(UNSUPPORTED);
    }

    private static final Set<OpenOption> NEW_FILE = Set.of(StandardOpenOption.WRITE, StandardOpenOption.CREATE_NEW, LinkOption.NOFOLLOW_LINKS);

    /** A new file: refused, changing nothing, when anything has the name; removed again when it can't be filled. */
    private static void create(SecureDirectoryStream<Path> dir, Path name, Path file, byte[] data) throws IOException {
        SeekableByteChannel ch;
        try {
            ch = dir.newByteChannel(name, NEW_FILE);
        } catch (FileAlreadyExistsException e) {
            throw new NotPlain(file + " appeared while the edit waited");
        }
        fill(dir, name, ch, data);
    }

    /**
     * An existing plain file's text replaced by a new file renamed over it, in the same folder. The new file gets the old
     * one's permission bits from its creation; a file with setuid or setgid is refused, as the rename would drop them.
     */
    private static void replace(SecureDirectoryStream<Path> dir, Path name, Path file, byte[] data) throws IOException {
        BasicFileAttributes before = plainFile(dir, name, file);
        if ((mode(file, before.fileKey()) & 06000) != 0) {
            throw new NotPlain(file + " has the setuid or setgid bit, which replacing it would drop");
        }
        Set<PosixFilePermission> perms = null;
        PosixFileAttributeView posix = dir.getFileAttributeView(name, PosixFileAttributeView.class, LinkOption.NOFOLLOW_LINKS);
        if (posix != null) {
            perms = posix.readAttributes().permissions();
        }
        byte[] r = new byte[8];
        RANDOM.nextBytes(r);
        // Short and fixed in length, so a long file name can't make it too long for the system.
        Path tmp = Path.of(".jh-" + HexFormat.of().formatHex(r) + ".tmp");
        SeekableByteChannel ch = perms == null ? dir.newByteChannel(tmp, NEW_FILE)
                : dir.newByteChannel(tmp, NEW_FILE, PosixFilePermissions.asFileAttribute(perms));
        boolean moved = false;
        try {
            fill(dir, tmp, ch, data);
            if (perms != null) {
                // The umask may have narrowed them at creation (never widened).
                dir.getFileAttributeView(tmp, PosixFileAttributeView.class, LinkOption.NOFOLLOW_LINKS).setPermissions(perms);
            }
            // The same plain file with one name as checked, right before it is replaced.
            BasicFileAttributes now = plainFile(dir, name, file);
            if (!Objects.equals(now.fileKey(), before.fileKey())) {
                throw new NotPlain(file + " was replaced while the edit was written");
            }
            dir.move(tmp, dir, name);
            moved = true;
        } finally {
            if (!moved) {
                try {
                    dir.deleteFile(tmp);
                } catch (IOException ignored) {
                    // Its own new file: already gone, or left only if the folder itself went away.
                }
            }
        }
    }

    /** The file's {@code unix:mode}, read by path and used only while that path is still the checked file; 0 where unknown. */
    private static int mode(Path file, Object key) throws IOException {
        try {
            var m = Files.readAttributes(file, "unix:mode,fileKey", LinkOption.NOFOLLOW_LINKS);
            if (!Objects.equals(m.get("fileKey"), key)) {
                throw new NotPlain(file + " changed while it was checked");
            }
            return m.get("mode") instanceof Integer n ? n : 0;
        } catch (UnsupportedOperationException | IllegalArgumentException e) {
            return 0;
        }
    }

    /** Writes a file this call just created, closing it; removes it again if that fails. */
    private static void fill(SecureDirectoryStream<Path> dir, Path name, SeekableByteChannel ch, byte[] data) throws IOException {
        try (ch) {
            ByteBuffer b = ByteBuffer.wrap(data);
            while (b.hasRemaining()) {
                ch.write(b);
            }
        } catch (IOException | RuntimeException e) {
            try {
                dir.deleteFile(name);
            } catch (IOException ignored) {
                // It was ours and new; the error below says the write failed.
            }
            throw e;
        }
    }

    private static final SecureRandom RANDOM = new SecureRandom();

    /** Deletes the plain file {@code file}; refused when a part of its path is a link or it isn't a plain file. */
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes it.
    @SuppressWarnings("ReferenceEquality")
    static void delete(Path root, Path file) throws IOException {
        List<Path> parts = parts(root, file);
        try (DirectoryStream<Path> top = Files.newDirectoryStream(root)) {
            if (top instanceof SecureDirectoryStream<Path> sds) {
                SecureDirectoryStream<Path> dir = folder(sds, root, parts, false, () -> {});
                try {
                    plainFile(dir, parts.getLast(), file);
                    dir.deleteFile(parts.getLast());
                } finally {
                    if (dir != sds) {
                        dir.close();
                    }
                }
                return;
            }
        }
        throw new NotPlain(UNSUPPORTED);
    }

    /** Whether the file exists as anything, a link included, without following one. */
    static boolean exists(Path file) {
        return Files.exists(file, LinkOption.NOFOLLOW_LINKS);
    }

    /** The file's path below the root, part by part; the root itself and paths outside it are refused. */
    private static List<Path> parts(Path root, Path file) throws IOException {
        Path f = file.normalize();
        if (!f.equals(file) || !f.startsWith(root) || f.equals(root)) {
            throw new Workspace.PathException(file + " is outside the workspace");
        }
        List<Path> out = new ArrayList<>();
        root.relativize(f).forEach(out::add);
        return out;
    }

    /** The folder that holds the file, opened part by part from the root without following links; created when asked. */
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes it.
    @SuppressWarnings("ReferenceEquality")
    private static SecureDirectoryStream<Path> folder(SecureDirectoryStream<Path> top, Path root, List<Path> parts, boolean create,
            Runnable beforeMkdir) throws IOException {
        SecureDirectoryStream<Path> dir = top;
        Path lexical = root;
        try {
            for (int i = 0; i < parts.size() - 1; i++) {
                Path name = parts.get(i);
                Path parent = lexical;
                lexical = lexical.resolve(name);
                SecureDirectoryStream<Path> next;
                try {
                    next = dir.newDirectoryStream(name, LinkOption.NOFOLLOW_LINKS);
                } catch (NoSuchFileException e) {
                    if (!create) {
                        throw e;
                    }
                    next = made(dir, parent, name, lexical, beforeMkdir);
                } catch (IOException e) {
                    throw new NotPlain(lexical + " isn't a plain folder: " + e.getMessage());
                }
                if (dir != top) {
                    dir.close();
                }
                dir = next;
            }
            return dir;
        } catch (IOException | RuntimeException e) {
            if (dir != top) {
                dir.close();
            }
            throw e;
        }
    }

    /**
     * Makes the missing folder {@code name} in {@code dir} and opens it. Java has no mkdir relative to an open folder, so
     * it is made by path: the path to its parent must lead to the very folder open as {@code dir} right before and right
     * after, and the new folder is then opened through {@code dir} without following a link.
     */
    private static SecureDirectoryStream<Path> made(SecureDirectoryStream<Path> dir, Path parent, Path name, Path lexical, Runnable beforeMkdir)
            throws IOException {
        Object key = dir.getFileAttributeView(BasicFileAttributeView.class).readAttributes().fileKey();
        beforeMkdir.run();
        if (!leadsTo(parent, key)) {
            throw new NotPlain(parent + " changed while the edit was written");
        }
        try {
            Files.createDirectory(lexical);
        } catch (FileAlreadyExistsException raced) {
            // Someone made it meanwhile; opening it below checks what it is.
        }
        if (!leadsTo(parent, key)) {
            throw new NotPlain(parent + " changed while its folder " + name + " was made");
        }
        try {
            return dir.newDirectoryStream(name, LinkOption.NOFOLLOW_LINKS);
        } catch (IOException e) {
            throw new NotPlain(lexical + " isn't a plain folder: " + e.getMessage());
        }
    }

    /** Whether {@code path}, its last part not followed, is the file whose key is {@code key}. */
    private static boolean leadsTo(Path path, Object key) {
        try {
            return key != null && key.equals(Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS).fileKey());
        } catch (IOException e) {
            return false;
        }
    }

    /** The target's attributes, when it is a plain file with one name; refused otherwise. */
    private static BasicFileAttributes plainFile(SecureDirectoryStream<Path> dir, Path name, Path file) throws IOException {
        BasicFileAttributes a;
        try {
            a = dir.getFileAttributeView(name, BasicFileAttributeView.class, LinkOption.NOFOLLOW_LINKS).readAttributes();
        } catch (NoSuchFileException e) {
            throw new NotPlain(file + " is gone");
        }
        if (!a.isRegularFile()) {
            throw new NotPlain(file + " isn't a plain file any more");
        }
        if (links(file, a.fileKey()) > 1) {
            throw new NotPlain(file + " has more than one name (a hard link), so it may be a file outside the workspace too");
        }
        return a;
    }

    /**
     * How many names the file has ({@code unix:nlink}), read by path and counted only when that path is still the file the
     * folder holds; 1 where the attribute isn't available.
     */
    private static int links(Path file, Object key) throws IOException {
        try {
            var m = Files.readAttributes(file, "unix:nlink,fileKey", LinkOption.NOFOLLOW_LINKS);
            if (!Objects.equals(m.get("fileKey"), key)) {
                throw new NotPlain(file + " changed while it was checked");
            }
            return m.get("nlink") instanceof Integer n ? n : 1;
        } catch (UnsupportedOperationException | IllegalArgumentException e) {
            return 1;
        }
    }
}
