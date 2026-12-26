package dev.jharness.agent;

import dev.jharness.sandbox.CheckedFiles;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Spec 144 (D-179): the project's instruction files for the system prompt. The listed files (the {@code instructions}
 * setting, {@code ["AGENTS.md"]} unless set) are read in order, then the workspace's {@code JHARNESS.md}, always last. Each
 * path must be relative and inside the workspace after its symlinks are followed, a regular file of at most 1 MiB, not on the
 * deny list and not under {@code .jharness/}; a refused path is a warning, a missing file is skipped. Each file goes in cut at
 * {@link SystemPrompt#MEMORY_CHARS}; the listed files together at most {@link #TOTAL_CHARS}.
 */
public final class InstructionFiles {

    private InstructionFiles() {}

    /** The workspace's own file, read after the listed ones. */
    public static final String JHARNESS_MD = "JHARNESS.md";
    /** The most characters the listed files (not {@code JHARNESS.md}) put in the prompt together. */
    static final int TOTAL_CHARS = 64 * 1024;

    static final long MAX_BYTES = 1L << 20;

    /** One file as it goes into the prompt: its path as listed and its text, already cut. */
    public record File(String name, String text) {}

    /** A listed path that wasn't read, and why. */
    public record Refused(String path, String reason) {
        /** One line for the start-up warning. */
        public String line() {
            return "instruction file " + path + " isn't read: " + reason;
        }
    }

    /**
     * @param listed the setting's list for the profile, as written
     * @param files what goes into the prompt, in order, {@code JHARNESS.md} last
     * @param missing listed paths that don't exist (and a missing {@code JHARNESS.md} is not listed)
     */
    public record Loaded(List<String> listed, List<File> files, List<String> missing, List<Refused> refused) {
        public static final Loaded NONE = new Loaded(List.of(), List.of(), List.of(), List.of());

        public List<String> names() {
            return files.stream().map(File::name).toList();
        }
    }

    /**
     * Reads the listed files and then {@code JHARNESS.md} from the workspace.
     *
     * @param policy the session's own, so that a file it hides is hidden here too
     */
    public static Loaded read(FilePolicy policy, List<String> listed) {
        List<File> files = new ArrayList<>();
        List<String> missing = new ArrayList<>();
        List<Refused> refused = new ArrayList<>();
        Set<Path> seen = new LinkedHashSet<>();
        int total = 0;
        for (String p : listed) {
            if (p.equals(JHARNESS_MD)) {
                continue;
            }
            Object r = one(policy, p);
            if (r == null) {
                missing.add(p);
            } else if (r instanceof Refused x) {
                refused.add(x);
            } else {
                Read f = (Read) r;
                if (f.text.isBlank() || !seen.add(f.real)) {
                    continue;
                }
                if (total >= TOTAL_CHARS) {
                    refused.add(new Refused(
                            p,
                            "the listed files already fill the " + TOTAL_CHARS / 1024 + " KB they may take together"));
                    continue;
                }
                String text = SystemPrompt.cut(f.text);
                if (total + text.length() > TOTAL_CHARS) {
                    text = text.substring(0, TOTAL_CHARS - total) + "\n[cut: the listed instruction files take at most "
                            + TOTAL_CHARS / 1024 + " KB together]";
                }
                total += text.length();
                files.add(new File(p, text));
            }
        }
        Object j = one(policy, JHARNESS_MD);
        if (j instanceof Refused x) {
            refused.add(x);
        } else if (j instanceof Read f && !f.text.isBlank() && seen.add(f.real)) {
            files.add(new File(JHARNESS_MD, SystemPrompt.cut(f.text)));
        }
        return new Loaded(List.copyOf(listed), List.copyOf(files), List.copyOf(missing), List.copyOf(refused));
    }

    /** A file read: its real path and its whole text. */
    record Read(Path real, String text) {}

    /** A {@link Read}, a {@link Refused}, or null for a file that doesn't exist. */
    static Object one(FilePolicy policy, String path) {
        Workspace ws = policy.workspace();
        Path rel;
        try {
            rel = Path.of(path);
        } catch (InvalidPathException e) {
            return new Refused(path, "not a valid path");
        }
        if (rel.isAbsolute() || path.startsWith("/") || path.startsWith("\\") || path.startsWith("~")) {
            return new Refused(path, "only paths relative to the workspace are read");
        }
        for (Path part : rel) {
            if (part.toString().equals("..")) {
                return new Refused(path, "\"..\" isn't allowed; name a file inside the workspace");
            }
        }
        String norm = rel.normalize().toString().replace('\\', '/');
        if (dev.jharness.security.Spelling.inProjectFolder(norm)) {
            return new Refused(path, ".jharness/ holds JHarness's own settings, which the model never sees");
        }
        if (!Files.exists(ws.root().resolve(rel), java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            return null;
        }
        FilePolicy.Target file;
        try {
            file = policy.read(norm);
        } catch (Workspace.PathException e) {
            return new Refused(path, e.getMessage());
        }
        Path real = file.path();
        if (dev.jharness.security.Spelling.inProjectFolder(file.relative())) {
            return new Refused(path, "it leads into .jharness/, which holds JHarness's own settings");
        }
        try {
            if (!Files.isRegularFile(real)) {
                return new Refused(path, "not a regular file");
            }
            CheckedFiles.Start read = CheckedFiles.read(policy, file, (int) MAX_BYTES);
            if (read.size() > MAX_BYTES) {
                return new Refused(path, "larger than 1 MiB");
            }
            // Refuses what isn't UTF-8.
            String text = StandardCharsets.UTF_8
                    .newDecoder()
                    .decode(ByteBuffer.wrap(read.data()))
                    .toString();
            return new Read(real, text);
        } catch (IllegalArgumentException e) {
            return new Refused(path, e.getMessage());
        } catch (IOException | java.io.UncheckedIOException e) {
            return new Refused(path, "can't be read as UTF-8 text");
        }
    }
}
