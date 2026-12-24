package dev.jharness.process;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Optional;
import java.util.Set;

/**
 * Resolves the tools JHarness may run to absolute paths (D-008, D-027). {@code PATH} entries that
 * are relative or inside the workspace are skipped, so a repository can't plant its own {@code git};
 * so are files and folders anyone may write to.
 */
public final class Executables {

    /** The tools JHarness runs itself (D-008, D-027); the rest come from tool definitions (D-066). */
    public static final Set<String> BUILT_IN = Set.of("git", "rg");

    private Executables() {}

    public static Optional<Executable> resolve(String name, String pathEnv, Path workspace) {
        if (!ToolDefinition.EXECUTABLE.matcher(name).matches() || ToolDefinition.REFUSED.contains(name)) {
            throw new IllegalArgumentException(
                    name
                            + " is not a program JHarness runs (shells and command runners never are; constitution Article IV)");
        }
        if (pathEnv == null) {
            return Optional.empty();
        }
        Path ws = realOrSelf(workspace);
        for (String dir : pathEnv.split(java.io.File.pathSeparator)) {
            if (dir.isEmpty()) {
                continue;
            }
            Path d = Path.of(dir);
            if (!d.isAbsolute()) {
                continue;
            }
            if (unnamed(d) || unnamed(d.resolve(name))) {
                continue;
            }
            Path realDir = realOrSelf(d);
            if (ws != null && realDir.startsWith(ws)) {
                continue;
            }
            Path candidate = d.resolve(name);
            if (Files.isRegularFile(candidate) && Files.isExecutable(candidate)) {
                Path real = realOrSelf(candidate);
                if (ws != null && real.startsWith(ws) || othersCanWrite(real) || othersCanWrite(real.getParent())) {
                    continue;
                }
                // A multi-call binary (rustup's cargo is a link to rustup) acts on the name it was started as, so it
                // starts through its PATH link, which must then sit in a folder only its owner can write.
                if (!real.getFileName().toString().contains(name) && Files.isSymbolicLink(candidate)) {
                    if (othersCanWrite(d)) {
                        continue;
                    }
                    return Optional.of(new Executable(name, real, d, candidate));
                }
                return Optional.of(new Executable(name, real, d));
            }
        }
        return Optional.empty();
    }

    /** Resolves from this process's {@code PATH}. */
    public static Optional<Executable> resolve(String name, Path workspace) {
        return resolve(name, dev.jharness.config.Environment.get("PATH"), workspace);
    }

    /** The local reviewer's model process (spec 075, D-108), shipped next to {@code jharness}. */
    public static final String MODEL_HELPER = "jharness-model-helper";

    /**
     * {@code jharness-model-helper} in the folder of the running {@code jharness} binary's real path (spec 075, AC-04).
     * Never from {@code PATH} or the workspace. Empty when this process isn't a {@code jharness} binary (the JVM in tests).
     */
    public static Optional<Executable> modelHelper(Path workspace) {
        Optional<String> self = ProcessHandle.current().info().command();
        if (self.isEmpty() || !Path.of(self.get()).getFileName().toString().equals("jharness")) {
            return Optional.empty();
        }
        return modelHelper(Path.of(self.get()), workspace);
    }

    /**
     * The helper next to {@code binary}, after its symlinks: present, executable, outside the workspace, and neither it
     * nor its folder writable by others.
     */
    public static Optional<Executable> modelHelper(Path binary, Path workspace) {
        if (unnamed(binary) || unnamed(binary.resolveSibling(MODEL_HELPER))) {
            return Optional.empty();
        }
        Path dir = realOrSelf(binary).getParent();
        if (dir == null) {
            return Optional.empty();
        }
        Path candidate = dir.resolve(MODEL_HELPER);
        if (!Files.isRegularFile(candidate) || !Files.isExecutable(candidate)) {
            return Optional.empty();
        }
        Path real = realOrSelf(candidate);
        Path ws = realOrSelf(workspace);
        if (ws != null && real.startsWith(ws) || othersCanWrite(real) || othersCanWrite(real.getParent())) {
            return Optional.empty();
        }
        return Optional.of(new Executable(MODEL_HELPER, real, dir));
    }

    /** A file or folder anyone may write to (mode {@code o+w}) could be swapped under us (spec 015, AC-05). */
    static boolean othersCanWrite(Path p) {
        if (p == null) {
            return false;
        }
        try {
            return Files.getPosixFilePermissions(p).contains(java.nio.file.attribute.PosixFilePermission.OTHERS_WRITE);
        } catch (IOException | UnsupportedOperationException e) {
            return true;
        }
    }

    /** Whether where the path leads has no name to compare with the workspace's. */
    private static boolean unnamed(Path p) {
        try {
            realOrSelf(p);
            return false;
        } catch (java.io.UncheckedIOException e) {
            return true;
        }
    }

    private static Path realOrSelf(Path p) {
        return p == null ? null : dev.jharness.events.RealPath.orAbsolute(p);
    }
}
