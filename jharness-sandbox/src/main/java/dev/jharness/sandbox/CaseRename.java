package dev.jharness.sandbox;

import dev.jharness.config.Glob;
import dev.jharness.security.Spelling;
import dev.jharness.security.Workspace;
import java.io.IOException;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.function.BiPredicate;

/**
 * Tells a new spelling of a file's own name ({@code price.js} to {@code Price.js}) on a disk that ignores case from every
 * other way in which two names lead to one file: a link, or a second name (a hard link), which are entries of their own.
 */
final class CaseRename {

    private CaseRename() {}

    /**
     * The path the file gets when {@code to}, as given, is its own name in another letter case; null when it is anything
     * else, the same name in another Unicode normalization too.
     *
     * @param file the file's real path, with its name as the folder lists it
     * @param oneEntry whether two names in one folder are one entry of it: {@link #oneEntry}, or a test's
     */
    static Path target(Workspace ws, Path file, String to, BiPredicate<Path, Path> oneEntry) {
        Path given = ws.root().resolve(to).normalize();
        Path name = given.getFileName();
        Path was = file.getFileName();
        if (name == null
                || was == null
                || Glob.nfc(name.toString()).equals(Glob.nfc(was.toString()))
                || !Spelling.same(name.toString(), was.toString())) {
            return null;
        }
        // Only the folder's links are followed: the name itself may be one.
        Path folder = given.getParent();
        if (folder == null || !ws.resolve(folder.toString()).equals(file.getParent())) {
            return null;
        }
        Path spelled = file.resolveSibling(name);
        return oneEntry.test(file, spelled) ? spelled : null;
    }

    /** Whether both names, in one folder, are one entry of it, listed as the first. */
    static boolean oneEntry(Path listed, Path other) {
        try {
            Object key = key(listed);
            return key != null && key.equals(key(other)) && listed(listed) && !listed(other);
        } catch (IOException e) {
            return false;
        }
    }

    private static Object key(Path p) throws IOException {
        BasicFileAttributes a = Files.readAttributes(p, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        return a.isRegularFile() ? a.fileKey() : null;
    }

    /**
     * The entry that has the place of {@code p} under another spelling, as its folder lists it: a file, a link or a folder.
     * Null when the folder lists {@code p} itself, or nothing stands in its way.
     */
    static Path inPlaceOf(Path p, BiPredicate<Path, Path> oneEntry) {
        Path folder = p.getParent();
        Path name = p.getFileName();
        if (folder == null || name == null || listed(p)) {
            return null;
        }
        try (var entries = Files.newDirectoryStream(folder)) {
            for (Path e : entries) {
                String other = String.valueOf(e.getFileName());
                Path at = p.resolveSibling(other);
                if (Spelling.same(other, name.toString())
                        && (oneEntry.test(at, p) || Files.exists(p, LinkOption.NOFOLLOW_LINKS))) {
                    return at;
                }
            }
        } catch (IOException | DirectoryIteratorException e) {
            return null;
        }
        return null;
    }

    /** Whether the folder lists this very name, in this letter case. */
    static boolean listed(Path p) {
        Path folder = p.getParent();
        Path name = p.getFileName();
        if (folder == null || name == null) {
            return false;
        }
        String wanted = Glob.nfc(name.toString());
        try (var entries = Files.newDirectoryStream(folder)) {
            for (Path e : entries) {
                if (wanted.equals(Glob.nfc(String.valueOf(e.getFileName())))) {
                    return true;
                }
            }
        } catch (IOException | DirectoryIteratorException e) {
            return false;
        }
        return false;
    }
}
