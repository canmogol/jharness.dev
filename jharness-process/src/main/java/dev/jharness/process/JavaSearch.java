package dev.jharness.process;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.security.DenyList;
import dev.jharness.security.Workspace;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileSystems;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.PathMatcher;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/**
 * Search without {@code rg} (D-027): Java NIO walk plus {@code java.util.regex}. Like {@code rg} it
 * skips hidden files and folders, binary files and symlinks; unlike {@code rg} it does not read
 * {@code .gitignore}. Same result format as {@link RipgrepSearch}.
 */
public final class JavaSearch implements Search {

    static final long MAX_FILE_BYTES = 10L << 20;

    private final Workspace ws;
    private final DenyList deny;
    /** The mounted folders' roots: the deny list's paths in one count from there, whichever folder in it is searched. */
    private final Supplier<List<Path>> mounts;

    public JavaSearch(Workspace ws) {
        this(ws, new DenyList(List.of()));
    }

    public JavaSearch(Workspace ws, DenyList deny) {
        this(ws, deny, List::of);
    }

    public JavaSearch(Workspace ws, DenyList deny, Supplier<List<Path>> mounts) {
        this.ws = ws;
        this.deny = deny;
        this.mounts = mounts;
    }

    /** The folder the deny list's paths count from in a search of {@code dir}: the workspace, or the mount that holds it. */
    private Path denyRoot(Path dir) {
        return dir.startsWith(ws.root())
                ? ws.root()
                : mounts.get().stream().filter(dir::startsWith).findFirst().orElse(dir);
    }

    private static String rel(Path root, Path p) {
        return root.relativize(p).toString().replace('\\', '/');
    }

    @Override
    public String engine() {
        return "java";
    }

    /** rg-style glob: without a '/', it matches the file name anywhere; a leading '!' excludes. */
    static PathMatcher glob(String glob) {
        if (glob == null) {
            return p -> true;
        }
        boolean negate = glob.startsWith("!");
        String g = negate ? glob.substring(1) : glob;
        PathMatcher m = FileSystems.getDefault().getPathMatcher("glob:" + g);
        boolean byName = !g.contains("/");
        PathMatcher base = p -> byName ? m.matches(p.getFileName()) : m.matches(p);
        return negate ? p -> !base.matches(p) : base;
    }

    /** @param unread gets the folders that couldn't be listed */
    private List<Path> walk(Path dir, String glob, boolean givenInBuildFolder, Set<String> without, List<Path> unread) {
        PathMatcher matcher = glob(glob);
        Path base = dir.startsWith(ws.root()) ? ws.root() : dir;
        Path denyRoot = denyRoot(dir);
        // The deny list leaves nothing out below a real build folder, as no child is kept from it.
        boolean open = givenInBuildFolder && Search.inBuildFolder(ws, deny, dir);
        List<Path> out = new ArrayList<>();
        try {
            Files.walkFileTree(dir, new SimpleFileVisitor<>() {
                @Override
                public FileVisitResult preVisitDirectory(Path d, BasicFileAttributes a) {
                    return leftOut(d) ? FileVisitResult.SKIP_SUBTREE : FileVisitResult.CONTINUE;
                }

                private boolean leftOut(Path d) {
                    return !d.equals(dir)
                            && (hidden(d)
                                    || without.contains(String.valueOf(d.getFileName()))
                                    || !open && deny.denied(rel(denyRoot, d)));
                }

                @Override
                public FileVisitResult visitFile(Path f, BasicFileAttributes a) {
                    if (a.isRegularFile()
                            && !hidden(f)
                            && (open || !deny.denied(rel(denyRoot, f)))
                            && matcher.matches(base.relativize(f))) {
                        out.add(f);
                    }
                    return FileVisitResult.CONTINUE;
                }

                @Override
                public FileVisitResult visitFileFailed(Path f, IOException e) {
                    if (Files.isDirectory(f, LinkOption.NOFOLLOW_LINKS) && !leftOut(f)) {
                        unread.add(f);
                    }
                    return FileVisitResult.CONTINUE;
                }
            });
        } catch (IOException e) {
            throw new OperationException("cannot list " + Search.display(ws, dir) + ": " + e.getMessage());
        }
        out.sort(null);
        return out;
    }

    private static boolean hidden(Path p) {
        Path name = p.getFileName();
        return name != null && name.toString().startsWith(".");
    }

    @Override
    public ObjectNode listFiles(Path dir, String glob, int max, boolean givenInBuildFolder) {
        ObjectNode out = Json.object();
        ArrayNode files = out.putArray("files");
        boolean truncated = false;
        for (Path f : walk(dir, glob, givenInBuildFolder, Set.of(), new ArrayList<>())) {
            if (files.size() >= max) {
                truncated = true;
                break;
            }
            files.add(Search.display(ws, f));
        }
        out.put("truncated", truncated);
        return out;
    }

    @Override
    public ObjectNode grep(
            String pattern, Path dir, String glob, boolean ignoreCase, int max, boolean givenInBuildFolder) {
        List<Path> unread = new ArrayList<>();
        List<Path> files =
                Files.isRegularFile(dir) ? List.of(dir) : walk(dir, glob, givenInBuildFolder, Set.of(), unread);
        return grep(pattern, files, unread, ignoreCase, max);
    }

    @Override
    public ObjectNode grepOutside(String pattern, Set<String> folders, int max) {
        List<Path> unread = new ArrayList<>();
        return grep(pattern, walk(ws.root(), null, false, folders, unread), unread, false, max);
    }

    private ObjectNode grep(String pattern, List<Path> files, List<Path> unread, boolean ignoreCase, int max) {
        Pattern p;
        try {
            p = Pattern.compile(pattern, ignoreCase ? Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE : 0);
        } catch (PatternSyntaxException e) {
            throw new OperationException("bad pattern: " + e.getDescription());
        }
        ObjectNode out = Json.object();
        ArrayNode matches = out.putArray("matches");
        ArrayNode unsearched = Json.array();
        unread.forEach(d -> unsearched.add(Search.display(ws, d)));
        for (Path f : files) {
            try {
                if (binary(f)) {
                    continue;
                }
                if (Files.size(f) > MAX_FILE_BYTES) {
                    unsearched.add(Search.display(ws, f));
                    continue;
                }
                try (BufferedReader r = new BufferedReader(new StringReader(text(Files.readAllBytes(f))))) {
                    String line;
                    int n = 0;
                    while ((line = r.readLine()) != null) {
                        n++;
                        if (p.matcher(line).find()) {
                            if (matches.size() >= max) {
                                out.put("truncated", true);
                                if (!unsearched.isEmpty()) {
                                    out.set("unsearched", unsearched);
                                }
                                return out;
                            }
                            matches.addObject()
                                    .put("path", Search.display(ws, f))
                                    .put("line", n)
                                    .put("text", Search.clip(line));
                        }
                    }
                }
            } catch (IOException e) {
                // Unreadable files are left out, as rg does with --no-messages.
                unsearched.add(Search.display(ws, f));
            }
        }
        out.put("truncated", false);
        if (!unsearched.isEmpty()) {
            out.set("unsearched", unsearched);
        }
        return out;
    }

    /** UTF-16 when it starts with a byte order mark, else UTF-8, or Latin-1 when it isn't: rg searches such files too. */
    private static String text(byte[] b) {
        if (utf16(b)) {
            return new String(b, StandardCharsets.UTF_16);
        }
        try {
            return StandardCharsets.UTF_8
                    .newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(b))
                    .toString();
        } catch (CharacterCodingException e) {
            return new String(b, StandardCharsets.ISO_8859_1);
        }
    }

    private static boolean utf16(byte[] b) {
        return b.length > 1
                && (b[0] == (byte) 0xFF && b[1] == (byte) 0xFE || b[0] == (byte) 0xFE && b[1] == (byte) 0xFF);
    }

    private static boolean binary(Path f) throws IOException {
        try (InputStream in = Files.newInputStream(f)) {
            byte[] b = in.readNBytes(8192);
            if (utf16(b)) {
                return false;
            }
            for (byte x : b) {
                if (x == 0) {
                    return true;
                }
            }
            return false;
        }
    }
}
