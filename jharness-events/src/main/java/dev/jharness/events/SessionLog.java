package dev.jharness.events;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileAttribute;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;

/**
 * Appends every event but the live stream chunks ({@link #LIVE_ONLY}, D-046) as one JSON line to
 * {@code <home>/.jharness/sessions/<project-folder>/<session-id>.jsonl} (D-038, D-070). Folders are 0700 and the
 * file 0600. Each line is written and forced to the file before {@link #accept} returns.
 */
public final class SessionLog implements Consumer<Event>, AutoCloseable {

    /** Streamed chunks: live subscribers see them; the log has the whole text on {@code model.completed} (D-046). */
    public static final Set<String> LIVE_ONLY = Set.of("model.delta", "model.thinking_delta");

    private static final Set<PosixFilePermission> DIR = PosixFilePermissions.fromString("rwx------");
    private static final Set<PosixFilePermission> FILE = PosixFilePermissions.fromString("rw-------");

    private final Path path;
    /** A plain stream, not a FileChannel: an interrupted thread (Esc) must not close the log. */
    private final FileOutputStream out;
    /** The length of the file up to the last line written whole. */
    private long good;
    /** Events not written since the last failure began, or -1 while writes work. */
    private long failing = -1;

    private long lost;
    /** Set by {@link #close}: a later event writes nothing (spec 185). */
    private boolean closed;

    private Consumer<String> notices = n -> {};

    private SessionLog(Path path, FileOutputStream out, long good) {
        this.path = path;
        this.out = out;
        this.good = good;
    }

    /** A log over an open stream, for tests that make its writes fail (spec 163). */
    static SessionLog over(Path file, FileOutputStream out) throws IOException {
        return new SessionLog(file, out, Files.size(file));
    }

    /** Longest slug part of a project folder name. */
    static final int SLUG_CHARS = 80;
    /** A project folder name: a slug, '-', and 7 hex characters. */
    public static final java.util.regex.Pattern FOLDER =
            java.util.regex.Pattern.compile("[a-z0-9.-]{1,80}-[0-9a-f]{7}");

    /**
     * The folder for a workspace under {@code sessions/}, {@code projects/} and {@code checkpoints/} (D-070):
     * its {@link RealPath} as a lower-case slug, then the first 7 hex characters of the path's SHA-256, such as
     * {@code users-xyz-projects-jharness.dev-2787870}.
     */
    public static String projectFolder(Path workspace) {
        try {
            return folderFor(RealPath.of(workspace).toString());
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    static String folderFor(String real) {
        String slug = real.toLowerCase(java.util.Locale.ROOT)
                .replaceAll("[^a-z0-9.]+", "-")
                .replaceAll("^[-.]+|[-.]+$", "");
        if (slug.length() > SLUG_CHARS) {
            // The end of a path names the project, so a long slug keeps its last characters.
            slug = slug.substring(slug.length() - SLUG_CHARS).replaceAll("^[-.]+", "");
        }
        if (slug.isEmpty()) {
            slug = "root";
        }
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(real.getBytes(StandardCharsets.UTF_8));
            return slug + "-" + HexFormat.of().formatHex(d).substring(0, 7);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    public static Path pathFor(Path home, Path workspace, String session) {
        return home.resolve(".jharness")
                .resolve("sessions")
                .resolve(projectFolder(workspace))
                .resolve(session + ".jsonl");
    }

    public static SessionLog open(Path home, Path workspace, String session) throws IOException {
        Path file = pathFor(home, workspace, session);
        createPrivateDirs(home, file.getParent());
        boolean posix = posix();
        FileAttribute<?>[] attrs =
                posix ? new FileAttribute<?>[] {PosixFilePermissions.asFileAttribute(FILE)} : new FileAttribute<?>[0];
        if (!Files.exists(file)) {
            Files.createFile(file, attrs);
        }
        if (posix) {
            Files.setPosixFilePermissions(file, FILE);
        }
        long good = cutTornTail(file);
        return new SessionLog(file, new FileOutputStream(file.toFile(), true), good);
    }

    /**
     * Spec 163: a log that ends inside a line (a crash or power loss mid-write) is cut back to its last whole line, so the
     * next event starts a line of its own instead of joining the torn one.
     *
     * @return the length of the file after the cut
     */
    private static long cutTornTail(Path file) throws IOException {
        try (RandomAccessFile f = new RandomAccessFile(file.toFile(), "rw")) {
            long len = f.length();
            long end = len;
            byte[] buf = new byte[8192];
            while (end > 0) {
                int n = (int) Math.min(buf.length, end);
                f.seek(end - n);
                f.readFully(buf, 0, n);
                for (int i = n - 1; i >= 0; i--) {
                    if (buf[i] == '\n') {
                        long whole = end - n + i + 1;
                        if (whole != len) {
                            f.setLength(whole);
                        }
                        return whole;
                    }
                }
                end -= n;
            }
            if (len > 0) {
                f.setLength(0);
            }
            return 0;
        }
    }

    private static boolean posix() {
        return FileSystems.getDefault().supportedFileAttributeViews().contains("posix");
    }

    /** Creates each missing folder from {@code .jharness} down with mode 0700. */
    static void createPrivateDirs(Path home, Path dir) throws IOException {
        Path base = home.resolve(".jharness");
        List<Path> chain = new ArrayList<>();
        for (Path p = dir; p != null && p.startsWith(base); p = p.getParent()) {
            chain.addFirst(p);
        }
        for (Path p : chain) {
            if (!Files.isDirectory(p)) {
                if (posix()) {
                    Files.createDirectories(p, PosixFilePermissions.asFileAttribute(DIR));
                    Files.setPosixFilePermissions(p, DIR);
                } else {
                    Files.createDirectories(p);
                }
            }
        }
    }

    public Path path() {
        return path;
    }

    /**
     * Spec 163: where the log says it can't write (a full disk, say) and when it writes again. Called on the publishing
     * thread, inside the bus, so it must not publish there itself.
     */
    public synchronized void onNotice(Consumer<String> notices) {
        this.notices = notices;
    }

    /** Events that could not be written. */
    public synchronized long lost() {
        return lost;
    }

    /**
     * Writes the event as one line. Spec 163: a write that fails is cut back off the file, so no half line stays; the
     * event still reaches the bus's other subscribers, and {@link #onNotice} hears of the first failure and the recovery.
     * Spec 185: after {@link #close} an event writes nothing; the failed write's clean-up would open the file again and put
     * it back into a session folder that's being deleted.
     */
    @Override
    public synchronized void accept(Event event) {
        if (closed || LIVE_ONLY.contains(event.type())) {
            return;
        }
        byte[] line = (event.toJsonLine() + "\n").getBytes(StandardCharsets.UTF_8);
        try {
            out.write(line);
            out.getFD().sync();
        } catch (IOException e) {
            failed(e);
            return;
        }
        good += line.length;
        if (failing >= 0) {
            long n = failing;
            failing = -1;
            notices.accept(
                    "the session log is written again; " + n + (n == 1 ? " event was" : " events were") + " lost");
        }
    }

    private void failed(IOException e) {
        lost++;
        // RandomAccessFile, not a channel: an interrupted thread must not close the file.
        try (RandomAccessFile f = new RandomAccessFile(path.toFile(), "rw")) {
            if (f.length() > good) {
                f.setLength(good);
            }
        } catch (IOException ignored) {
            // The next write that works starts after whatever is left; read skips a torn line at the end.
        }
        if (failing < 0) {
            failing = 1;
            notices.accept(
                    "cannot write the session log " + path + ": " + e.getMessage() + "; events are not being saved");
        } else {
            failing++;
        }
    }

    /** Reads a session log back, one JSON object per line; a torn last line (a crash mid-write) is skipped. */
    public static List<JsonNode> read(Path file) throws IOException {
        List<JsonNode> out = new ArrayList<>();
        String text = Files.readString(file, StandardCharsets.UTF_8);
        List<String> lines = text.lines().toList();
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            if (line.isBlank()) {
                continue;
            }
            try {
                out.add(Json.parse(line));
            } catch (IllegalArgumentException e) {
                if (i == lines.size() - 1 && !text.endsWith("\n")) {
                    break;
                }
                throw e;
            }
        }
        return out;
    }

    @Override
    public synchronized void close() throws IOException {
        closed = true;
        out.close();
    }
}
