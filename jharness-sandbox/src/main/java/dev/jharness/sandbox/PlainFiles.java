package dev.jharness.sandbox;

import dev.jharness.lsp.NonBlockingFolder;
import dev.jharness.security.Workspace;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.SeekableByteChannel;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.PosixFileAttributes;
import java.nio.file.attribute.PosixFilePermission;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Objects;
import java.util.Set;

/**
 * Writes and deletes a workspace file without following a link in any part of its path, for edits a
 * language server proposed. The server's own process may change the workspace while the user decides, so the path is
 * checked again as it is written: every folder from the workspace root down must be a plain folder, and the file a plain
 * file or new. Each folder is opened relative to its parent ({@link NonBlockingFolder}), never following a link and never
 * blocking, and the file is opened in the last one, so a folder swapped for a link, a FIFO or anything else at any moment
 * is refused at once (spec 203). Linux and macOS on AArch64 have it; elsewhere the edit is refused rather than written by
 * path.
 *
 * <p>An existing file is never opened. Its new text goes to a new file in the same folder (created with
 * {@code CREATE_NEW}, so it can't be a link, a FIFO or another name of a file elsewhere), which then replaces it by a
 * rename inside the folder. A target with more than one name ({@code unix:nlink} above 1) is refused. A
 * missing folder is made by path, so its parent's identity is checked right before and after; in a race between them an
 * empty folder may still be made where a swapped parent leads, but nothing is written there.
 *
 * <p>A write or delete either completes or leaves the target as it was: a file this call created and then
 * failed to fill is removed again, through the folder it was created in.
 */
final class PlainFiles {

    private PlainFiles() {}

    static final String UNSUPPORTED =
            "this system can't write a file without following links or blocking (no non-blocking open), so api.code doesn't apply edits here";

    /** A path that isn't plain any more: a folder became a link, a file or a FIFO, or a new file appeared. */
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
        write(root, file, data, create, PlainFiles::noHook);
    }

    /**
     * For {@code /undo}: as {@link #write(Path, Path, byte[], boolean)}, but a file with a second
     * name (a hard link) is replaced too. That is safe: the rename gives only this name the new text and never writes the
     * file's other names, which keep the text they have.
     *
     * @param perms the permission bits the file gets from its creation, so its text is never readable by more people than
     *     they say; null for the old file's, or the default for a new one
     * @return whether the file replaced had other names
     */
    static boolean restore(Path root, Path file, byte[] data, boolean create, Set<PosixFilePermission> perms)
            throws IOException {
        return write(root, file, data, create, true, perms, PlainFiles::noHook);
    }

    /** Spec 227: as {@link #write(Path, Path, byte[], boolean)}, with the permission bits {@link #restore} describes. */
    static void write(Path root, Path file, byte[] data, boolean create, Set<PosixFilePermission> perms)
            throws IOException {
        write(root, file, data, create, false, perms, PlainFiles::noHook);
    }

    private static void noHook(String stage) {
        // No test hook.
    }

    /**
     * As {@link #write(Path, Path, byte[], boolean)}; {@code at} runs at each stage, for tests: {@code mkdir} right before a
     * missing folder is made, {@code folder} right before each folder on the way is opened, {@code read} right before the
     * old text is read, {@code created} after a new file is written, {@code filled} after a replacing file is written,
     * {@code chmod} right before its permission bits are set again, {@code rename} right before it is renamed over the old
     * one, {@code renamed} right after.
     */
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes
    // it.
    @SuppressWarnings("ReferenceEquality")
    static void write(Path root, Path file, byte[] data, boolean create, java.util.function.Consumer<String> at)
            throws IOException {
        write(root, file, data, create, false, null, at);
    }

    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes
    // it.
    @SuppressWarnings("ReferenceEquality")
    private static boolean write(
            Path root,
            Path file,
            byte[] data,
            boolean create,
            boolean otherNames,
            Set<PosixFilePermission> perms,
            java.util.function.Consumer<String> at)
            throws IOException {
        List<Path> parts = parts(root, file);
        try (NonBlockingFolder top = top(root)) {
            NonBlockingFolder dir = folder(top, root, parts, true, at);
            try {
                Path name = parts.getLast();
                if (create) {
                    create(dir, name, file, data, perms, at);
                    return false;
                }
                return replace(dir, name, file, data, otherNames, otherNames, perms, at);
            } finally {
                if (dir != top) {
                    dir.close();
                }
            }
        }
    }

    /** The workspace root held open; refused where the platform has no non-blocking open. */
    private static NonBlockingFolder top(Path root) throws IOException {
        if (!NonBlockingFolder.supported()) {
            throw new NotPlain(UNSUPPORTED);
        }
        return NonBlockingFolder.open(root);
    }

    /**
     * A new file: refused, changing nothing, when anything has the name; removed again when it can't be filled. Once
     * written, the name must still be the very file created; a link put there meanwhile is removed, never
     * followed.
     */
    private static void create(
            NonBlockingFolder dir,
            Path name,
            Path file,
            byte[] data,
            Set<PosixFilePermission> perms,
            java.util.function.Consumer<String> at)
            throws IOException {
        SeekableByteChannel ch;
        try {
            ch = dir.createNew(name, perms);
        } catch (FileAlreadyExistsException e) {
            throw new NotPlain(file + " appeared while the edit waited");
        }
        Object key;
        try {
            key = attributes(dir, name).fileKey();
        } catch (IOException | RuntimeException e) {
            ch.close();
            throw e;
        }
        fill(dir, name, ch, data);
        at.accept("created");
        if (!ours(dir, name, key)) {
            unlinkIfNotAFile(dir, name);
            throw new NotPlain(file + " was swapped while the edit was written; nothing was written there");
        }
        if (perms != null) {
            // The umask may have narrowed them at creation, never widened.
            PosixFileAttributes made = dir.posixAttributes(name);
            if (made != null && !made.permissions().equals(perms)) {
                try {
                    dir.setPermissions(name, perms, key);
                } catch (NonBlockingFolder.NotAFile | NonBlockingFolder.NotTheFileChecked e) {
                    throw new NotPlain(file + " was swapped while its permission bits were set");
                }
            }
        }
    }

    /**
     * An existing plain file's text replaced by a new file renamed over it, in the same folder. The new file gets the old
     * one's permission bits from its creation; a file with setuid or setgid is refused, as the rename would drop them.
     *
     * @param otherNames whether a file with a second name is replaced too, rather than refused
     * @param wanted the new file's permission bits, or null for the old one's
     * @param restoring for {@code /undo}: the old text isn't read, since what is put back after a swap
     *     is the restored text itself; that avoids an open the restore doesn't need
     * @return whether it had other names
     */
    private static boolean replace(
            NonBlockingFolder dir,
            Path name,
            Path file,
            byte[] data,
            boolean otherNames,
            boolean restoring,
            Set<PosixFilePermission> wanted,
            java.util.function.Consumer<String> at)
            throws IOException {
        BasicFileAttributes before = plainFile(dir, name, file, otherNames);
        boolean linked = links(file, before.fileKey()) > 1;
        if ((mode(file, before.fileKey()) & 06000) != 0) {
            throw new NotPlain(file + " has the setuid or setgid bit, which replacing it would drop");
        }
        Set<PosixFilePermission> perms = null;
        PosixFileAttributes posix = dir.posixAttributes(name);
        if (posix != null) {
            perms = wanted != null ? wanted : posix.permissions();
        }
        // The old text, read through the folder, to put back if the name is swapped while it is replaced.
        byte[] old;
        if (restoring) {
            old = data;
        } else {
            at.accept("read");
            old = readOpen(dir, name, file, before.fileKey());
        }
        byte[] r = new byte[8];
        RANDOM.nextBytes(r);
        // Short and fixed in length, so a long file name can't make it too long for the system.
        Path tmp = Path.of(".jh-" + HexFormat.of().formatHex(r) + ".tmp");
        SeekableByteChannel ch = dir.createNew(tmp, perms);
        boolean moved = false;
        try {
            Object key;
            try {
                key = attributes(dir, tmp).fileKey();
            } catch (IOException | RuntimeException e) {
                ch.close();
                throw e;
            }
            fill(dir, tmp, ch, data);
            at.accept("filled");
            // The temporary name must still be the file written, and the target the file checked.
            if (!ours(dir, tmp, key)) {
                throw new NotPlain(file + "'s new text was swapped before it replaced the file; nothing was replaced");
            }
            if (perms != null) {
                // The umask may have narrowed them at creation (never widened). Set again only then (no
                // open a write doesn't need); the name must still be the file written, read without opening it.
                at.accept("chmod");
                PosixFileAttributes made;
                try {
                    made = dir.posixAttributes(tmp);
                } catch (IOException e) {
                    throw new NotPlain(
                            file + "'s new text was swapped before it replaced the file; nothing was replaced");
                }
                if (made == null || !made.isRegularFile() || !Objects.equals(made.fileKey(), key)) {
                    throw new NotPlain(
                            file + "'s new text was swapped before it replaced the file; nothing was replaced");
                }
                if (!made.permissions().equals(perms)) {
                    try {
                        // Non-blocking, so a FIFO swapped in at the name is refused at once.
                        dir.setPermissions(tmp, perms, key);
                    } catch (NonBlockingFolder.NotAFile | NonBlockingFolder.NotTheFileChecked e) {
                        throw new NotPlain(
                                file + "'s new text was swapped before it replaced the file; nothing was replaced");
                    }
                }
            }
            BasicFileAttributes now = plainFile(dir, name, file, otherNames);
            if (!Objects.equals(now.fileKey(), before.fileKey())) {
                throw new NotPlain(file + " was replaced while the edit was written");
            }
            at.accept("rename");
            dir.rename(tmp, name);
            moved = true;
            at.accept("renamed");
            // And after the rename, the name must be that file: anything else was swapped in, so it is taken back.
            if (!ours(dir, name, key)) {
                String failed = putOldBack(dir, name, old, perms);
                throw new NotPlain(file + " was swapped while the edit was written; "
                        + (failed == null
                                ? "its old text was put back"
                                : "its old text couldn't be put back (" + failed + ")"));
            }
            return linked;
        } finally {
            if (!moved) {
                try {
                    dir.deleteFile(tmp);
                } catch (IOException ignored) {
                    // Its own new file (or what was swapped in for it, removed without being followed): already gone,
                    // or left only if the folder itself went away.
                }
            }
        }
    }

    /** The attributes of {@code name} in {@code dir}, not following a link. */
    private static BasicFileAttributes attributes(NonBlockingFolder dir, Path name) throws IOException {
        return dir.attributes(name);
    }

    /** Whether {@code name} is still the plain file with this key, not following a link. */
    private static boolean ours(NonBlockingFolder dir, Path name, Object key) {
        try {
            BasicFileAttributes a = attributes(dir, name);
            return a.isRegularFile() && key != null && key.equals(a.fileKey());
        } catch (IOException e) {
            return false;
        }
    }

    /** Removes {@code name} from {@code dir} when it is a link or another non-file, never following it; leaves plain files. */
    private static void unlinkIfNotAFile(NonBlockingFolder dir, Path name) {
        try {
            BasicFileAttributes a = attributes(dir, name);
            if (!a.isRegularFile() && !a.isDirectory()) {
                dir.deleteFile(name);
            }
        } catch (IOException ignored) {
            // Gone already, or not removable: nothing is written there either way.
        }
    }

    /**
     * After a swap at {@code name}: removes a link put there and writes the old text back as a new plain file.
     *
     * @return null when the old text is back; otherwise why not, such as another file holding the name
     */
    private static String putOldBack(NonBlockingFolder dir, Path name, byte[] old, Set<PosixFilePermission> perms) {
        unlinkIfNotAFile(dir, name);
        try {
            SeekableByteChannel ch = dir.createNew(name, perms);
            fill(dir, name, ch, old);
            return null;
        } catch (FileAlreadyExistsException e) {
            return "something else has the name now, left as it is";
        } catch (IOException e) {
            return e.getMessage();
        }
    }

    /**
     * Reads the plain file {@code name} through {@code dir} without following a link, refusing a FIFO or another
     * non-file at once: the open never blocks ({@link NonBlockingFolder#forReading}).
     */
    private static byte[] readOpen(NonBlockingFolder dir, Path name, Path file, Object key) throws IOException {
        SeekableByteChannel opened;
        try {
            opened = dir.forReading(name, key);
        } catch (NonBlockingFolder.NotAFile e) {
            throw new NotPlain(file + " isn't a plain file any more (" + e.kind() + ")");
        } catch (NonBlockingFolder.NotTheFileChecked e) {
            throw new NotPlain(file + " changed while it was read");
        } catch (NoSuchFileException gone) {
            throw new NotPlain(file + " is gone: " + gone.getMessage());
        }
        try (SeekableByteChannel ch = opened) {
            try {
                ch.position();
            } catch (IOException e) {
                throw new NotPlain(file + " isn't a plain file any more");
            }
            if (!ours(dir, name, key)) {
                throw new NotPlain(file + " changed while it was read");
            }
            long size = ch.size();
            if (size > Integer.MAX_VALUE - 16) {
                throw new NotPlain(file + " is too large");
            }
            ByteBuffer b = ByteBuffer.allocate((int) size);
            while (b.hasRemaining() && ch.read(b) >= 0) {
                // Until full, or the end if it shrank meanwhile.
            }
            return java.util.Arrays.copyOf(b.array(), b.position());
        }
    }

    /**
     * The plain file's bytes, read through folders opened from the root without following a link;
     * null when nothing has the name; refused ({@link NotPlain}) for a link, a FIFO or anything else.
     */
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes
    // it.
    @SuppressWarnings("ReferenceEquality")
    static byte[] read(Path root, Path file) throws IOException {
        return read(root, file, PlainFiles::noHook);
    }

    /** As {@link #read(Path, Path)}; {@code at} runs at {@code folder} and right before the file is opened ({@code open}), for tests. */
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes
    // it.
    @SuppressWarnings("ReferenceEquality")
    static byte[] read(Path root, Path file, java.util.function.Consumer<String> at) throws IOException {
        List<Path> parts = parts(root, file);
        try (NonBlockingFolder top = top(root)) {
            NonBlockingFolder dir;
            try {
                dir = folder(top, root, parts, false, at);
            } catch (NoSuchFileException e) {
                return null;
            }
            try {
                Path name = parts.getLast();
                BasicFileAttributes a;
                try {
                    a = attributes(dir, name);
                } catch (NoSuchFileException e) {
                    return null;
                }
                if (!a.isRegularFile()) {
                    throw new NotPlain(file + " isn't a plain file");
                }
                at.accept("open");
                return readOpen(dir, name, file, a.fileKey());
            } finally {
                if (dir != top) {
                    dir.close();
                }
            }
        }
    }

    /** Spec 227: a file's bytes and its permission bits (null where the file system has none). */
    @SuppressWarnings("ArrayRecordComponent") // handed from one read to one write
    record Kept(byte[] data, Set<PosixFilePermission> perms) {}

    /**
     * Spec 227: as {@link #read(Path, Path)}, with the permission bits the same file has once it is read, so bits narrowed
     * meanwhile count; null when nothing has the name.
     */
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes
    // it.
    @SuppressWarnings("ReferenceEquality")
    static Kept keep(Path root, Path file) throws IOException {
        List<Path> parts = parts(root, file);
        try (NonBlockingFolder top = top(root)) {
            NonBlockingFolder dir;
            try {
                dir = folder(top, root, parts, false, PlainFiles::noHook);
            } catch (NoSuchFileException e) {
                return null;
            }
            try {
                Path name = parts.getLast();
                BasicFileAttributes a;
                try {
                    a = attributes(dir, name);
                } catch (NoSuchFileException e) {
                    return null;
                }
                if (!a.isRegularFile()) {
                    throw new NotPlain(file + " isn't a plain file");
                }
                byte[] data = readOpen(dir, name, file, a.fileKey());
                PosixFileAttributes p;
                try {
                    p = dir.posixAttributes(name);
                } catch (NoSuchFileException e) {
                    throw new NotPlain(file + " changed while it was read");
                }
                if (p != null && !Objects.equals(p.fileKey(), a.fileKey())) {
                    throw new NotPlain(file + " changed while it was read");
                }
                return new Kept(data, p == null ? null : Set.copyOf(p.permissions()));
            } finally {
                if (dir != top) {
                    dir.close();
                }
            }
        }
    }

    /**
     * The plain file {@code file} opened for reading through the folders from
     * {@code root} down, none followed if it is a link, so the file read is at the very path the file policy checked: a
     * folder swapped since for a link (to the JHarness folder, or out of the workspace) is refused, never followed. Where
     * the platform has no non-blocking open (none JHarness ships for), by path as before.
     *
     * @throws NoSuchFileException when nothing has the name
     * @throws NotPlain when a folder on the way or the file isn't plain any more (a link, a FIFO, a folder)
     */
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes
    // it.
    @SuppressWarnings("ReferenceEquality")
    static SeekableByteChannel openForReading(Path root, Path file) throws IOException {
        if (!NonBlockingFolder.supported()) {
            return Files.newByteChannel(file, java.nio.file.StandardOpenOption.READ);
        }
        List<Path> parts = parts(root, file);
        try (NonBlockingFolder top = top(root)) {
            NonBlockingFolder dir = folder(top, root, parts, false, PlainFiles::noHook);
            try {
                Path name = parts.getLast();
                BasicFileAttributes a = attributes(dir, name);
                if (!a.isRegularFile()) {
                    throw new NotPlain(file + " isn't a plain file" + (a.isSymbolicLink() ? " (a link)" : ""));
                }
                try {
                    return dir.forReading(name, a.fileKey());
                } catch (NonBlockingFolder.NotAFile e) {
                    throw new NotPlain(file + " isn't a plain file any more (" + e.kind() + ")");
                } catch (NonBlockingFolder.NotTheFileChecked e) {
                    throw new NotPlain(file + " changed while it was opened");
                }
            } finally {
                if (dir != top) {
                    dir.close();
                }
            }
        }
    }

    /**
     * Writes {@code data} to {@code file} as {@link #restore} does, through folders opened from
     * {@code root} without following a link, creating the missing ones; a file with other names gets only this one
     * replaced. Where the platform has no non-blocking open, by path and with default permission bits.
     *
     * @param perms the file's permission bits, as {@link #restore} takes them
     */
    static void save(Path root, Path file, byte[] data, Set<PosixFilePermission> perms) throws IOException {
        if (!NonBlockingFolder.supported()) {
            Path parent = file.getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
            Files.write(file, data);
            return;
        }
        boolean create = !exists(file);
        if (!create && !Files.isWritable(file)) {
            // The rename would replace a file its mode keeps from being written, as Files.write never did.
            throw new java.nio.file.AccessDeniedException(file.toString(), null, "the file isn't writable");
        }
        restore(root, file, data, create, perms);
    }

    /** Deletes the plain file {@code file} as {@link #delete(Path, Path, boolean)} does, any number of names. */
    static void remove(Path root, Path file) throws IOException {
        if (!NonBlockingFolder.supported()) {
            Files.delete(file);
            return;
        }
        delete(root, file, true);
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
    private static void fill(NonBlockingFolder dir, Path name, SeekableByteChannel ch, byte[] data) throws IOException {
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
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes
    // it.
    @SuppressWarnings("ReferenceEquality")
    static void delete(Path root, Path file) throws IOException {
        delete(root, file, false);
    }

    /**
     * As {@link #delete(Path, Path)}; with {@code otherNames} (for {@code /undo}) a file with a second name is
     * deleted too, which removes only this name.
     */
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes
    // it.
    @SuppressWarnings("ReferenceEquality")
    static void delete(Path root, Path file, boolean otherNames) throws IOException {
        List<Path> parts = parts(root, file);
        try (NonBlockingFolder top = top(root)) {
            NonBlockingFolder dir = folder(top, root, parts, false, PlainFiles::noHook);
            try {
                plainFile(dir, parts.getLast(), file, otherNames);
                dir.deleteFile(parts.getLast());
            } finally {
                if (dir != top) {
                    dir.close();
                }
            }
        }
    }

    /**
     * Renames {@code from} to {@code to}, a name in the same folder that differs only in its letter case and leads to the same
     * file there ({@link CaseRename}): one step, so the file is never without a name.
     */
    // As in delete: the very object decides who closes the folder stream.
    @SuppressWarnings("ReferenceEquality")
    static void respell(Path root, Path from, Path to, java.util.function.BiPredicate<Path, Path> oneEntry)
            throws IOException {
        List<Path> parts = parts(root, from);
        try (NonBlockingFolder top = top(root)) {
            NonBlockingFolder dir = folder(top, root, parts, false, PlainFiles::noHook);
            try {
                Path name = parts.getLast();
                Object key = plainFile(dir, name, from, true).fileKey();
                // Asked last: where the two names aren't one, a rename would replace the other file.
                if (!oneEntry.test(from, to)) {
                    throw new NotPlain(from + " and " + to + " aren't one file any more");
                }
                dir.rename(name, to.getFileName());
                if (!ours(dir, to.getFileName(), key) || !CaseRename.listed(to)) {
                    throw new NotPlain(from + " didn't get its new name");
                }
            } finally {
                if (dir != top) {
                    dir.close();
                }
            }
        }
    }

    /** Deletes the empty folder {@code folder}, through the folders from the root, none followed if it is a link. */
    // As in delete: the very object decides who closes the folder stream.
    @SuppressWarnings("ReferenceEquality")
    static void removeFolder(Path root, Path folder) throws IOException {
        List<Path> parts = parts(root, folder);
        try (NonBlockingFolder top = top(root)) {
            NonBlockingFolder dir = folder(top, root, parts, false, PlainFiles::noHook);
            try {
                dir.deleteFolder(parts.getLast());
            } finally {
                if (dir != top) {
                    dir.close();
                }
            }
        }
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
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes
    // it.
    @SuppressWarnings("ReferenceEquality")
    private static NonBlockingFolder folder(
            NonBlockingFolder top, Path root, List<Path> parts, boolean create, java.util.function.Consumer<String> at)
            throws IOException {
        NonBlockingFolder dir = top;
        Path lexical = root;
        try {
            for (int i = 0; i < parts.size() - 1; i++) {
                Path name = parts.get(i);
                Path parent = lexical;
                lexical = lexical.resolve(name);
                NonBlockingFolder next;
                at.accept("folder");
                try {
                    // Non-blocking, so a FIFO swapped in for the folder is refused at once.
                    next = dir.folder(name);
                } catch (NoSuchFileException e) {
                    if (!create) {
                        throw e;
                    }
                    next = made(dir, parent, name, lexical, () -> at.accept("mkdir"));
                } catch (NotPlain e) {
                    throw e;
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
    private static NonBlockingFolder made(
            NonBlockingFolder dir, Path parent, Path name, Path lexical, Runnable beforeMkdir) throws IOException {
        Object key = dir.attributes().fileKey();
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
            return dir.folder(name);
        } catch (IOException e) {
            throw new NotPlain(lexical + " isn't a plain folder: " + e.getMessage());
        }
    }

    /** Whether {@code path}, its last part not followed, is the file whose key is {@code key}. */
    private static boolean leadsTo(Path path, Object key) {
        try {
            return key != null
                    && key.equals(Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS)
                            .fileKey());
        } catch (IOException e) {
            return false;
        }
    }

    /** The target's attributes, when it is a plain file with one name (or any, with {@code otherNames}); refused otherwise. */
    private static BasicFileAttributes plainFile(NonBlockingFolder dir, Path name, Path file, boolean otherNames)
            throws IOException {
        BasicFileAttributes a;
        try {
            a = dir.attributes(name);
        } catch (NoSuchFileException e) {
            throw new NotPlain(file + " is gone");
        }
        if (!a.isRegularFile()) {
            throw new NotPlain(file + " isn't a plain file any more");
        }
        if (!otherNames && links(file, a.fileKey()) > 1) {
            throw new NotPlain(
                    file + " has more than one name (a hard link), so it may be a file outside the workspace too");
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
