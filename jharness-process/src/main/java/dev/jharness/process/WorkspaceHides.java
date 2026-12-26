package dev.jharness.process;

import dev.jharness.events.RealPath;
import dev.jharness.security.DenyList;
import dev.jharness.security.LinkedFiles;
import dev.jharness.security.Spelling;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.AccessDeniedException;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.DirectoryStream;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/**
 * What the deny list hides of the workspace from one run (spec 177), found by walking it: {@code hide}, the files and
 * folders the run can't read, and {@code readOnly}, those a tool's {@code reads} globs give back to it. A denied folder is
 * one entry. {@code .git}, which builds and git read, is left out, and so is what a real {@code node_modules} or
 * {@code target} folder holds (D-249). No link is followed; a denied link hides the file it leads to, and so does what the
 * session's {@link dev.jharness.security.LinkedFiles} holds, whether a link still leads there or not. A link to the workspace
 * or to a folder above it hides nothing: that would leave no run anything to work on.
 *
 * <p>One method decides each folder ({@link Folder} says how) and one each file. Two rules hold whatever {@code files.deny} and {@code reads} say:
 * another deny glob never shows a file that was hidden without it, and a {@code reads} glob never shows what the home's
 * hidden list holds.
 */
record WorkspaceHides(List<Path> hide, List<Path> readOnly) {

    /** What the walk does with a folder. */
    private enum Folder {
        /** Not denied: each entry in it is decided on its own. */
        OPEN,
        /** Not looked into: {@code .git}, or a build folder the deny list doesn't name. */
        LEFT_ALONE,
        /** Hidden whole. */
        HIDDEN,
        /** Given back whole, as {@code files.deny} names it as written. */
        GIVEN_BACK,
        /**
         * Given back, and each entry in it still decided on its own: only the wider reading of a glob such as
         * {@code a/vault/} denies it (D-255), and before that reading its secrets were hidden from the tool.
         */
        GIVEN_BACK_WITHOUT_SECRETS
    }

    /**
     * @param reads the deny globs of workspace files the run reads back, matched as written
     * @param homeHidden the hidden home paths this run can't read, of which nothing is given back here
     * @param homeBack the paths inside those that the run reads back by {@code ~/PATH}
     */
    static WorkspaceHides of(ChildSandbox.Policy p, List<String> reads, List<Path> homeHidden, List<Path> homeBack) {
        Walk w = new Walk(p, reads, homeHidden, homeBack);
        try {
            Files.walkFileTree(w.ws, w);
        } catch (IOException e) {
            throw new UncheckedIOException("cannot list " + w.ws + " for its deny-listed files: " + e.getMessage(), e);
        }
        return w.result();
    }

    static final class Walk extends SimpleFileVisitor<Path> {

        private final Path ws;
        private final Path tmp;
        private final DenyList deny;
        /** The deny globs as written, without the wider reading. */
        private final DenyList asWritten;

        private final DenyList reads;
        private final Set<Path> homeHidden = new LinkedHashSet<>();
        private final List<Path> homeBack;

        private final Set<Path> hide = new LinkedHashSet<>();
        private final Set<Path> readOnly = new LinkedHashSet<>();
        /** The session's list. */
        private final LinkedFiles known;
        /** Where denied links lead, and what the session's list holds: hidden only for that, not because the deny list names it itself. */
        private final Set<Path> linked = new LinkedHashSet<>();
        /** The folder hidden or given back whole that the walk is in, where it looks at links only; else null. */
        private Path whole;
        /** {@link DenyList#each}, made when the first link needs it. */
        private List<DenyList> each;

        Walk(ChildSandbox.Policy p, List<String> reads, List<Path> homeHidden, List<Path> homeBack) {
            this.ws = p.workspace();
            this.tmp = p.tmp();
            this.deny = p.deny();
            this.asWritten = DenyList.only(deny.globs());
            this.reads = DenyList.only(reads);
            this.known = p.linked();
            for (Path h : homeHidden) {
                this.homeHidden.add(h.toAbsolutePath().normalize());
                this.homeHidden.add(ChildSandbox.realOrAbsolute(h));
            }
            this.homeBack = homeBack;
        }

        private Folder folder(Path dir) {
            if (named(dir, ".git")) {
                return Folder.LEFT_ALONE;
            }
            boolean build = DenyList.BUILD_FOLDERS.contains(String.valueOf(dir.getFileName()));
            if (!deny.deniedEntry(ws.relativize(dir))) {
                return build ? Folder.LEFT_ALONE : Folder.OPEN;
            }
            if (!givenBack(dir)) {
                return Folder.HIDDEN;
            }
            // Of a build folder nothing was hidden before the wider reading either.
            return build || asWritten.deniedEntry(ws.relativize(dir))
                    ? Folder.GIVEN_BACK
                    : Folder.GIVEN_BACK_WITHOUT_SECRETS;
        }

        @Override
        public FileVisitResult preVisitDirectory(Path dir, BasicFileAttributes attrs) {
            if (dir.equals(ws)) {
                return FileVisitResult.CONTINUE;
            }
            boolean build = DenyList.BUILD_FOLDERS.contains(String.valueOf(dir.getFileName()));
            if (whole != null) {
                return build || named(dir, ".git") ? FileVisitResult.SKIP_SUBTREE : FileVisitResult.CONTINUE;
            }
            Folder f = folder(dir);
            switch (f) {
                case HIDDEN -> hide(ChildSandbox.realOrAbsolute(dir));
                case GIVEN_BACK, GIVEN_BACK_WITHOUT_SECRETS -> giveBack(dir);
                default -> {}
            }
            // Without the glob that denies it a build folder is left alone, links and all.
            if (f == Folder.LEFT_ALONE || build && f != Folder.OPEN) {
                return FileVisitResult.SKIP_SUBTREE;
            }
            if (f == Folder.HIDDEN || f == Folder.GIVEN_BACK) {
                whole = dir;
            }
            return FileVisitResult.CONTINUE;
        }

        @Override
        public FileVisitResult postVisitDirectory(Path dir, IOException e) {
            if (e != null) {
                // The listing stopped half-way: what it didn't reach would stay readable, and so would the targets of
                // links in a denied folder.
                throw unlisted(dir, e);
            }
            if (dir.equals(whole)) {
                whole = null;
            }
            return FileVisitResult.CONTINUE;
        }

        @Override
        public FileVisitResult visitFile(Path f, BasicFileAttributes attrs) {
            if (whole != null && !attrs.isSymbolicLink()) {
                return FileVisitResult.CONTINUE;
            }
            Path rel = ws.relativize(f);
            if (named(f, ".git") || !deny.deniedEntry(rel)) {
                return FileVisitResult.CONTINUE;
            }
            Path real = ChildSandbox.realOrAbsolute(f);
            if (attrs.isSymbolicLink() && hidesNothing(real)) {
                return FileVisitResult.CONTINUE;
            }
            if (whole != null) {
                // Not a folder that holds this one, up to the workspace: denying a folder would hide all of it.
                if (!real.startsWith(whole) && !whole.startsWith(real) && deniedByItself(rel)) {
                    linked.add(real);
                }
            } else if (givenBack(f)) {
                giveBack(f);
            } else if (attrs.isSymbolicLink()) {
                linked.add(real);
            } else {
                hide(real);
            }
            return FileVisitResult.CONTINUE;
        }

        /**
         * A link is hidden where it leads, as the child would open it; one that leads nowhere, to the host's {@code /tmp}
         * outside what the child sees, or to the workspace or above it, has nothing to hide. A file that is no link counts
         * even when it can't be checked again, since a child may have just made its folder unreadable (spec 210).
         */
        private boolean hidesNothing(Path real) {
            return !Files.exists(real) || unseen(real) || holdsWorkspace(real);
        }

        /** In the host's {@code /tmp}, of which the child sees only its own folders. */
        private boolean unseen(Path real) {
            return real.startsWith(ChildSandbox.TMP) && !real.startsWith(ws) && !real.startsWith(tmp);
        }

        /** By both paths macOS shows a folder at. */
        private boolean holdsWorkspace(Path real) {
            return RealPath.names(ws).stream().anyMatch(w -> w.startsWith(real));
        }

        /** The most links followed for one path; one that needs more leads nowhere. */
        private static final int MAX_LINKS = 40;

        /**
         * What to hide for a path of the session's list: what stands there now, where its links lead; empty when it is known
         * to be gone, or has nothing to hide. The walk doesn't look into every folder, so one on the way may be closed: what
         * can't be looked at isn't gone, and the last folder that can be seen is hidden whole.
         */
        private Optional<Path> now(Path listed) {
            Deque<Path> rest = new ArrayDeque<>();
            listed.forEach(rest::add);
            Path at = listed.getRoot();
            int links = 0;
            boolean closed = false;
            while (!closed && !rest.isEmpty()) {
                Path name = rest.pop();
                if (name.toString().equals("..")) {
                    at = at.getParent() == null ? at : at.getParent();
                    continue;
                }
                Path next = at.resolve(name).normalize();
                try {
                    if (!Files.readAttributes(next, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS)
                            .isSymbolicLink()) {
                        at = next;
                        continue;
                    }
                    if (++links > MAX_LINKS) {
                        return Optional.empty();
                    }
                    Path to = Files.readSymbolicLink(next);
                    List<Path> names = new ArrayList<>();
                    to.forEach(names::add);
                    names.reversed().forEach(rest::push);
                    at = to.isAbsolute() ? to.getRoot() : at;
                } catch (NoSuchFileException e) {
                    return Optional.empty();
                } catch (AccessDeniedException e) {
                    closed = true;
                } catch (IOException e) {
                    // A folder that can be listed says whether it has the name, whatever went wrong. It has none that
                    // the system refuses as a name, such as one that is too long.
                    if (lacks(at, name)) {
                        return Optional.empty();
                    }
                    closed = true;
                }
            }
            if (closed) {
                Optional<Path> seen = lastSeen(at);
                if (seen.isEmpty()) {
                    return seen;
                }
                at = seen.get();
            }
            Path real = ChildSandbox.realOrAbsolute(at);
            if (unseen(real)) {
                return Optional.empty();
            }
            if (!holdsWorkspace(real)) {
                return Optional.of(real);
            }
            if (!closed) {
                return Optional.empty();
            }
            throw new OperationException(
                    "cannot look into " + real + " for files that are hidden from processes, and the"
                            + " OS sandbox can't hide the workspace itself, so nothing runs. Check that the folder can be read, and"
                            + " that no background process (/processes) is changing it");
        }

        /** Whether the folder can be listed whole and has no entry of this name, in any spelling. */
        private static boolean lacks(Path folder, Path name) {
            String key = Spelling.key(name.toString());
            try (DirectoryStream<Path> entries = Files.newDirectoryStream(folder)) {
                for (Path e : entries) {
                    if (Spelling.key(String.valueOf(e.getFileName())).equals(key)) {
                        return false;
                    }
                }
                return true;
            } catch (IOException | DirectoryIteratorException e) {
                return false;
            }
        }

        /**
         * The folder {@code at}, or when that was closed meanwhile the nearest above it that can be seen; empty when it is gone
         * or a file, which has no files in it.
         */
        static Optional<Path> lastSeen(Path at) {
            for (Path up = at; up != null; up = up.getParent()) {
                try {
                    return Files.readAttributes(up, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS)
                                    .isDirectory()
                            ? Optional.of(up)
                            : Optional.empty();
                } catch (NoSuchFileException e) {
                    return Optional.empty();
                } catch (IOException e) {
                    // Further up.
                }
            }
            return Optional.of(at);
        }

        /**
         * Whether some deny glob matches the link and no folder above it. It would hide the link's target if the folder
         * weren't denied, so it still does. A glob such as {@code vault/**} matches every link in {@code vault} only because
         * it names the folder: {@code vault/readme} doesn't hide the README it leads to.
         */
        private boolean deniedByItself(Path link) {
            if (each == null) {
                each = deny.each();
            }
            for (DenyList one : each) {
                if (one.deniedEntry(link)) {
                    boolean above = false;
                    for (Path up = link.getParent(); up != null && !above; up = up.getParent()) {
                        above = one.deniedEntry(up);
                    }
                    if (!above) {
                        return true;
                    }
                }
            }
            return false;
        }

        /**
         * Whether a {@code reads} glob gives this denied entry back. Only what the workspace really holds, through no link
         * below it, so a link (committed or made by a build) never chooses what is shown; and nothing the home's hidden list
         * holds when the workspace reaches it, which only {@code ~/PATH} names.
         */
        private boolean givenBack(Path x) {
            if (!reads.denied(ws.relativize(x).toString().replace('\\', '/'))) {
                return false;
            }
            Path real = ChildSandbox.realOrAbsolute(x);
            return real.equals(x)
                    && ChildSandbox.linkFreeBelow(x, ws)
                    && (homeHidden.stream().noneMatch(real::startsWith)
                            || homeBack.stream().anyMatch(real::startsWith));
        }

        /**
         * What the walk can't read is hidden whole, so a child that makes a folder unreadable shows nothing in it. The
         * links in such a folder stay unseen, so the files outside it that they lead to are not hidden for them.
         */
        @Override
        public FileVisitResult visitFileFailed(Path f, IOException e) {
            if (e instanceof NoSuchFileException) {
                // Gone: nothing to hide there. A child can't move a hidden file's folders (D-247), so this isn't one.
                return FileVisitResult.CONTINUE;
            }
            if (whole != null) {
                // Hidden or given back already, with the folder it is in.
                return FileVisitResult.CONTINUE;
            }
            boolean isFolder = Files.isDirectory(f, LinkOption.NOFOLLOW_LINKS);
            if (isFolder && !named(f, ".git") && folder(f) == Folder.LEFT_ALONE) {
                return FileVisitResult.CONTINUE;
            }
            Path unread = isFolder ? f : f.getParent();
            if (unread == null || unread.equals(ws) || !unread.startsWith(ws)) {
                throw new OperationException("cannot list " + ws + " for its deny-listed files (" + e.getMessage()
                        + "), and the OS sandbox can't hide the workspace itself, so nothing runs. A running process may be"
                        + " changing the folder's permissions: check your background processes (/processes) and stop it, or"
                        + " make it readable again");
            }
            hide(unread);
            return FileVisitResult.CONTINUE;
        }

        private OperationException unlisted(Path dir, IOException e) {
            return new OperationException("cannot list all of " + dir + " for the workspace's deny-listed files ("
                    + e.getMessage() + "), so nothing runs: what the listing missed would stay readable. Check that the"
                    + " folder can be read, and that no background process (/processes) is changing it");
        }

        private static boolean named(Path x, String name) {
            return name.equals(String.valueOf(x.getFileName()));
        }

        private void hide(Path x) {
            hide.add(x);
            checkCount();
        }

        private void giveBack(Path x) {
            readOnly.add(x);
            checkCount();
        }

        private void checkCount() {
            if (hide.size() + readOnly.size() > ChildSandbox.MAX_HIDDEN_FILES) {
                throw new OperationException("the workspace has more than " + ChildSandbox.MAX_HIDDEN_FILES
                        + " files on the deny list (files.deny and the built-in globs such as *.pem) or folders it can't"
                        + " read; the OS sandbox can't hide them all, so nothing runs. Narrow files.deny, or move them out"
                        + " of the workspace");
            }
        }

        /**
         * A path given back that {@code files.deny} names as written wins over a denied link to it. One that only the wider
         * reading of a glob denies doesn't: before that reading such a link hid it from the tool.
         */
        WorkspaceHides result() {
            Set<Path> named = new LinkedHashSet<>();
            for (Path x : readOnly) {
                if (asWritten.deniedEntry(ws.relativize(x))) {
                    named.add(x);
                }
            }
            for (Path x : known.paths()) {
                now(x).ifPresent(linked::add);
            }
            for (Path x : linked) {
                if (!atOrUnder(x, named) && !atOrUnder(x, hide)) {
                    hide(x);
                }
            }
            readOnly.removeIf(x -> !named.contains(x) && atOrUnder(x, hide));
            return new WorkspaceHides(List.copyOf(hide), List.copyOf(readOnly));
        }
    }

    static boolean atOrUnder(Path x, Set<Path> any) {
        for (Path up = x; up != null; up = up.getParent()) {
            if (any.contains(up)) {
                return true;
            }
        }
        return false;
    }
}
