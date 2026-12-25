package dev.jharness.process;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Timeouts;
import dev.jharness.security.DenyList;
import dev.jharness.security.Workspace;
import java.nio.file.Path;
import java.util.Optional;

/**
 * Backs {@code api.grep} and {@code api.listFiles}. Both implementations return the same shapes:
 * {@code {"matches":[{"path","line","text"}],"truncated"}} and {@code {"files":[…],"truncated"}}, with
 * workspace-relative paths sorted by path (D-027). The Java text search also names the files
 * and folders it couldn't look into (too large or unreadable) in {@code "unsearched":[path]}, for callers that must know whether the matches are all.
 */
public interface Search {

    int DEFAULT_MAX = 200;
    int MAX = 5000;
    int LINE_CHARS = 500;

    /**
     * @param dir a real path inside the workspace
     * @param glob optional
     * @param max results
     * @param givenInBuildFolder whether the folder as the caller gave it is a build folder or lies in one
     *     ({@code FilePolicy.givenInBuildFolder}). Deny-listed files are shown only when this holds and {@code dir} is one
     *     or lies in one when the search runs ({@link #inBuildFolder})
     */
    ObjectNode grep(String pattern, Path dir, String glob, boolean ignoreCase, int max, boolean givenInBuildFolder);

    /** The parameters are {@link #grep(String, Path, String, boolean, int, boolean)}'s. */
    ObjectNode listFiles(Path dir, String glob, int max, boolean givenInBuildFolder);

    /** As a search outside a build folder: the deny list applies whatever {@code dir} is. */
    default ObjectNode grep(String pattern, Path dir, String glob, boolean ignoreCase, int max) {
        return grep(pattern, dir, glob, ignoreCase, max, false);
    }

    /** As a search outside a build folder: the deny list applies whatever {@code dir} is. */
    default ObjectNode listFiles(Path dir, String glob, int max) {
        return listFiles(dir, glob, max, false);
    }

    /**
     * As {@link #grep(String, Path, String, boolean, int)} over the whole workspace, without what is in folders of these
     * names, at any depth.
     */
    ObjectNode grepOutside(String pattern, java.util.Set<String> folders, int max);

    /** Which implementation, for events and tests: {@code rg} or {@code java}. */
    String engine();

    /** {@code rg} when it is installed and the OS sandbox works, else the Java fallback (D-048). */
    static Search create(Workspace ws, ProcessRunner runner, Timeouts timeouts) {
        return create(ws, runner, timeouts, new DenyList(java.util.List.of()));
    }

    /** @param deny files left out of results ({@code rg -g '!glob'}, and the same globs in the Java walk) */
    static Search create(Workspace ws, ProcessRunner runner, Timeouts timeouts, DenyList deny) {
        return create(ws, runner, timeouts, deny, java.util.List::of);
    }

    /** @param mounts the mounted folders' roots at the time of a search, where the deny list's paths count from in them */
    static Search create(
            Workspace ws,
            ProcessRunner runner,
            Timeouts timeouts,
            DenyList deny,
            java.util.function.Supplier<java.util.List<Path>> mounts) {
        return create(ws, runner, timeouts, deny, mounts, java.util.List::of, p -> false);
    }

    /**
     * @param places what else in the workspace is hidden, by absolute path. The caller leaves it out of the results; rg gets it
     *     as exclusions too
     * @param hidden the file policy's word on a result's path, for the event of rg's run: rg reads the deny list in ways of
     *     its own, so it prints some of what the caller then leaves out
     */
    static Search create(
            Workspace ws,
            ProcessRunner runner,
            Timeouts timeouts,
            DenyList deny,
            java.util.function.Supplier<java.util.List<Path>> mounts,
            java.util.function.Supplier<java.util.List<Path>> places,
            java.util.function.Predicate<String> hidden) {
        Optional<Executable> rg = Executables.resolve("rg", ws.root());
        if (rg.isPresent() && runner.sandbox().available()) {
            return new RipgrepSearch(runner, rg.get(), ws, timeouts.rg(), deny, places, hidden);
        }
        return new JavaSearch(ws, deny, mounts);
    }

    /**
     * Whether a search's folder (a real path) is a real build folder of the workspace or lies in one that
     * the deny list leaves alone ({@link DenyList#inBuildFolder(Path, String)}): then the deny list leaves nothing below it
     * out, as no child is kept from it; the engine's own dotfile and ignore rules still apply. A mounted folder never is.
     */
    static boolean inBuildFolder(Workspace ws, DenyList deny, Path dir) {
        return dir.startsWith(ws.root()) && !dir.equals(ws.root()) && deny.inBuildFolder(ws.root(), ws.relative(dir));
    }

    /** Paths in results: workspace-relative inside the workspace, absolute elsewhere (mounted folders). */
    static String display(Workspace ws, Path p) {
        return p.startsWith(ws.root()) ? ws.relative(p) : p.toString();
    }

    static String clip(String line) {
        String s = line.endsWith("\n") ? line.substring(0, line.length() - 1) : line;
        if (s.endsWith("\r")) {
            s = s.substring(0, s.length() - 1);
        }
        return s.length() > LINE_CHARS ? s.substring(0, LINE_CHARS) + "…" : s;
    }
}
