package dev.jharness.config;

import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

/**
 * Whose a workspace's {@code .jharness} folder is, and whether what it holds may load.
 *
 * <p>It is really the user's own {@code ~/.jharness} when the workspace is the home folder. The user's files must not be
 * read a second time as the project's: they would get a project's limits, which turned the user's own tools off, and hooks
 * would run twice. A yes only ever leaves the project's side out; it gives nothing to files a project brought. Files are
 * compared by identity, so links and other spellings of the path count, and whatever can't be compared stays the project's,
 * the untrusted side.
 *
 * <p>A project's own configuration loads only from a real folder with real entries (D-263). Only {@code .jharness} itself is
 * kept from the agent and from builds; a file that a link leads to may be one they can write.
 */
public final class ProjectFolder {

    /** The kinds that are one file. Some of what makes them stricter counts behind a link too. */
    private static final List<String> FILES = List.of("settings.json", "network.rules");

    /** The kinds that are a folder, each with the names of its entries that load, relative to the folder. */
    private static final Map<String, String> FOLDERS = new LinkedHashMap<>();

    static {
        FOLDERS.put("tools", "[^/]+\\.json");
        FOLDERS.put("agents", "[^./][^/]*(/(agent\\.json|prompt\\.md|helpers\\.js))?");
        FOLDERS.put("skills", "[^./][^/]*(/[^./][^/]*)*");
        FOLDERS.put("functions", "[^/]+\\.js");
        FOLDERS.put("hooks", "[^/]+\\.js");
        FOLDERS.put("commands", "[^/]+\\.(md|js)");
        FOLDERS.put("plugins", "[^./][^/]*(/plugin\\.(json|js))?");
    }

    /** How many levels down a kind's folder holds what loads, when more than one: a skill's files are read five deep. */
    private static final Map<String, Integer> DEPTH = Map.of("agents", 2, "plugins", 2, "skills", 6);

    /** The most entries of one kind's folder looked at for links. */
    private static final int MAX_ENTRIES = 10_000;

    /** The most links one notice names. */
    private static final int NAMED = 10;

    /** The most bytes a project's settings or rules file may have. */
    public static final long MAX_FILE_BYTES = 8L << 20;

    private ProjectFolder() {}

    /**
     * @param kind the file or folder inside {@code .jharness}, such as {@code tools} or {@code settings.json}
     * @return whether the workspace's {@code .jharness/KIND} is the user's own
     */
    public static boolean isUsers(Path home, Path workspace, String kind) {
        if (home == null || workspace == null) {
            return false;
        }
        Path users = home.resolve(".jharness");
        Path project = workspace.resolve(".jharness");
        return same(home, workspace) || same(users, project) || same(users.resolve(kind), project.resolve(kind));
    }

    /**
     * Whether a save for the project lands in the user's own folder, so it is a save for every project and must be named as
     * one. Not through a link in the workspace: a project could plant one, and the stores refuse to write through it.
     */
    public static boolean savesToUsers(Path home, Path workspace, String kind) {
        return isUsers(home, workspace, kind) && link(workspace, kind) == null;
    }

    /**
     * Whether the workspace's {@code .jharness/KIND} may load as the project's: it isn't the user's own, and neither it nor
     * {@code .jharness} is a link, wherever that leads. Its entries are for the reader to check, as it opens them.
     */
    public static boolean loads(Path home, Path workspace, String kind) {
        return link(workspace, kind) == null && !isUsers(home, workspace, kind);
    }

    /** The link that {@code .jharness/KIND} is behind: {@code .jharness} or the kind's own; null when neither is one. */
    public static Path link(Path workspace, String kind) {
        return link(workspace.resolve(".jharness").resolve(kind));
    }

    /** {@link #link(Path, String)} for the path of a kind's file or folder. */
    public static Path link(Path file) {
        Path dir = file.getParent();
        if (dir != null && Files.isSymbolicLink(dir)) {
            return dir;
        }
        return Files.isSymbolicLink(file) ? file : null;
    }

    /**
     * What to tell the user at the start of a session in a trusted project: which of its configuration is a link, so doesn't
     * load, and what to do; null when none is, or only what is the user's own.
     */
    public static String linkNotice(Path home, Path workspace) {
        List<String> links = links(home, workspace);
        if (links.isEmpty()) {
            return null;
        }
        boolean one = links.size() == 1;
        int more = links.size() - NAMED;
        String names = String.join(", ", links.subList(0, Math.min(NAMED, links.size())))
                + (more > 0 ? " and " + more + " more" : "");
        boolean all = links.contains(".jharness");
        String counts = (all || links.contains(".jharness/settings.json")
                        ? "; of linked settings only files.deny, a stricter permission mode, \"offline\": true and"
                                + " \"folderInstructions\": false count"
                        : "")
                + (all || links.contains(".jharness/network.rules")
                        ? "; of linked network rules only deny lines and a stricter default count"
                        : "");
        return names + (one ? " is a link" : " are links")
                + ", and a project's configuration loads only from a real .jharness folder with real files in it"
                + counts
                + ". To load " + (one ? "it, replace the link" : "them, replace each link")
                + " with the real file or folder.";
    }

    /** The links in the project's {@code .jharness} that keep something from loading, as {@code .jharness/...} paths. */
    static List<String> links(Path home, Path workspace) {
        Path root = workspace.resolve(".jharness");
        List<String> kinds = Stream.concat(FILES.stream(), FOLDERS.keySet().stream())
                .filter(k -> !isUsers(home, workspace, k))
                .toList();
        if (Files.isSymbolicLink(root)) {
            return kinds.isEmpty() ? List.of() : List.of(".jharness");
        }
        List<String> out = new ArrayList<>();
        for (String kind : kinds) {
            Path at = root.resolve(kind);
            if (Files.isSymbolicLink(at)) {
                out.add(".jharness/" + kind);
            } else if (FOLDERS.containsKey(kind)) {
                List<String> in = new ArrayList<>();
                walk(at, "", DEPTH.getOrDefault(kind, 1), new int[] {MAX_ENTRIES}, in);
                in.stream()
                        .filter(p -> p.matches(FOLDERS.get(kind)))
                        .sorted()
                        .forEach(p -> out.add(".jharness/" + kind + "/" + p));
            }
        }
        return out;
    }

    /** The links in a folder, {@code depth} levels down; it follows none, and a folder that can't be listed hides no other's. */
    private static void walk(Path dir, String prefix, int depth, int[] left, List<String> links) {
        if (!Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS)) {
            return;
        }
        try (DirectoryStream<Path> entries = Files.newDirectoryStream(dir)) {
            for (Path p : entries) {
                if (left[0]-- <= 0) {
                    return;
                }
                String name = prefix + p.getFileName();
                if (Files.isSymbolicLink(p)) {
                    links.add(name);
                } else if (depth > 1) {
                    walk(p, name + "/", depth - 1, left, links);
                }
            }
        } catch (IOException | DirectoryIteratorException e) {
            // What is in it doesn't load either; its reader says so.
        }
    }

    /**
     * The text of a project's settings or rules file, or null when there is none, as behind a link to nothing. What it leads to
     * must be a regular file of at most {@link #MAX_FILE_BYTES}: a pipe or device would hold the start up or never end. One
     * that can't be read so stops the start, since leaving it out could leave out what it denies.
     */
    public static String read(Path file) throws ConfigException {
        String why;
        try {
            BasicFileAttributes a = Files.readAttributes(file, BasicFileAttributes.class);
            if (a.isRegularFile() && a.size() <= MAX_FILE_BYTES) {
                try (InputStream in = Files.newInputStream(file)) {
                    byte[] b = in.readNBytes((int) MAX_FILE_BYTES + 1);
                    if (b.length <= MAX_FILE_BYTES) {
                        return StandardCharsets.UTF_8
                                .newDecoder()
                                .decode(ByteBuffer.wrap(b))
                                .toString();
                    }
                }
            }
            why = a.isRegularFile() ? "it is larger than " + (MAX_FILE_BYTES >> 20) + " MB" : "it isn't a regular file";
        } catch (NoSuchFileException e) {
            return null;
        } catch (IOException e) {
            why = e.getMessage();
        }
        throw new ConfigException("cannot read " + file + ": " + why
                + ". Put a real file in its place, or remove it if the project needs none");
    }

    private static boolean same(Path a, Path b) {
        try {
            return Files.isSameFile(a, b);
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }
}
