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
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import dev.jharness.security.Workspace;

/**
 * Spec 180 review F1: writes and deletes a workspace file without following a link in any part of its path, for edits a
 * language server proposed. The server's own process may change the workspace while the user decides, so the path is
 * checked again as it is written: every folder from the workspace root down must be a plain folder, and the file a plain
 * file or new. Where the platform has {@link SecureDirectoryStream}, each folder is opened relative to its parent, never
 * following a link, and the file is opened in the last one, so a folder swapped for a link at any moment is refused;
 * elsewhere each part is checked, the file is opened without following a link, and its folder's real path is checked
 * again after the write.
 */
final class PlainFiles {

    private PlainFiles() {}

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
     * @param create the file must not exist yet; otherwise it must be a plain file
     */
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes it.
    @SuppressWarnings("ReferenceEquality")
    static void write(Path root, Path file, byte[] data, boolean create) throws IOException {
        List<Path> parts = parts(root, file);
        Set<OpenOption> opts = create
                ? Set.of(StandardOpenOption.WRITE, StandardOpenOption.CREATE_NEW, LinkOption.NOFOLLOW_LINKS)
                : Set.of(StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING, LinkOption.NOFOLLOW_LINKS);
        try (DirectoryStream<Path> top = Files.newDirectoryStream(root)) {
            if (top instanceof SecureDirectoryStream<Path> sds) {
                SecureDirectoryStream<Path> dir = folder(sds, root, parts, true);
                try {
                    if (!create) {
                        plainFile(dir, parts.getLast(), file);
                    }
                    try (SeekableByteChannel ch = dir.newByteChannel(parts.getLast(), opts)) {
                        writeAll(ch, data);
                    }
                } catch (FileAlreadyExistsException e) {
                    throw new NotPlain(file + " appeared while the edit waited");
                } finally {
                    if (dir != sds) {
                        dir.close();
                    }
                }
                return;
            }
        }
        Path parent = checkedFolders(root, file, parts, true);
        if (!create && (Files.isSymbolicLink(file) || !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS))) {
            throw new NotPlain(file + " isn't a plain file any more");
        }
        try (SeekableByteChannel ch = Files.newByteChannel(file, opts)) {
            writeAll(ch, data);
        } catch (FileAlreadyExistsException e) {
            throw new NotPlain(file + " appeared while the edit waited");
        }
        if (!parent.toRealPath().equals(parent)) {
            throw new NotPlain(parent + " became a link while the edit was written");
        }
    }

    /** Deletes the plain file {@code file}; refused when a part of its path is a link or it isn't a plain file. */
    // The folder stream is the root's own (closed by its try) or one opened here: the very object decides who closes it.
    @SuppressWarnings("ReferenceEquality")
    static void delete(Path root, Path file) throws IOException {
        List<Path> parts = parts(root, file);
        try (DirectoryStream<Path> top = Files.newDirectoryStream(root)) {
            if (top instanceof SecureDirectoryStream<Path> sds) {
                SecureDirectoryStream<Path> dir = folder(sds, root, parts, false);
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
        checkedFolders(root, file, parts, false);
        if (Files.isSymbolicLink(file) || !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
            throw new NotPlain(file + " isn't a plain file any more");
        }
        Files.delete(file);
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
    private static SecureDirectoryStream<Path> folder(SecureDirectoryStream<Path> top, Path root, List<Path> parts, boolean create)
            throws IOException {
        SecureDirectoryStream<Path> dir = top;
        Path lexical = root;
        try {
            for (int i = 0; i < parts.size() - 1; i++) {
                Path name = parts.get(i);
                lexical = lexical.resolve(name);
                SecureDirectoryStream<Path> next;
                try {
                    next = dir.newDirectoryStream(name, LinkOption.NOFOLLOW_LINKS);
                } catch (NoSuchFileException e) {
                    if (!create) {
                        throw e;
                    }
                    // No mkdir relative to an open folder in Java: make it by path, then open it relative to its parent,
                    // which refuses it if the path led anywhere else.
                    try {
                        Files.createDirectory(lexical);
                    } catch (FileAlreadyExistsException raced) {
                        // Someone made it meanwhile; opening it below checks what it is.
                    }
                    next = dir.newDirectoryStream(name, LinkOption.NOFOLLOW_LINKS);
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

    private static void plainFile(SecureDirectoryStream<Path> dir, Path name, Path file) throws IOException {
        BasicFileAttributes a;
        try {
            a = dir.getFileAttributeView(name, BasicFileAttributeView.class, LinkOption.NOFOLLOW_LINKS).readAttributes();
        } catch (NoSuchFileException e) {
            throw new NotPlain(file + " is gone");
        }
        if (!a.isRegularFile()) {
            throw new NotPlain(file + " isn't a plain file any more");
        }
    }

    /** Checks (and makes, when asked) each folder from the root: a plain folder, no link. Returns the file's folder. */
    private static Path checkedFolders(Path root, Path file, List<Path> parts, boolean create) throws IOException {
        Path dir = root;
        for (int i = 0; i < parts.size() - 1; i++) {
            dir = dir.resolve(parts.get(i));
            if (Files.isSymbolicLink(dir)) {
                throw new NotPlain(dir + " is a link");
            }
            if (!Files.exists(dir, LinkOption.NOFOLLOW_LINKS)) {
                if (!create) {
                    throw new NoSuchFileException(dir.toString());
                }
                Files.createDirectory(dir);
            } else if (!Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS)) {
                throw new NotPlain(dir + " isn't a folder");
            }
        }
        if (!dir.toRealPath().equals(dir)) {
            throw new NotPlain(file + " goes through a link");
        }
        return dir;
    }

    private static void writeAll(SeekableByteChannel ch, byte[] data) throws IOException {
        ByteBuffer b = ByteBuffer.wrap(data);
        while (b.hasRemaining()) {
            ch.write(b);
        }
    }
}
