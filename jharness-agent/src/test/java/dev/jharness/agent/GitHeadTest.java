package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 137: the branch read from HEAD, without a process: plain, detached, worktrees, no repository, and unsafe files. */
class GitHeadTest {

    @TempDir
    Path tmp;

    private Path repo(String name, String head) throws Exception {
        Path ws = Files.createDirectories(tmp.resolve(name));
        Files.createDirectories(ws.resolve(".git"));
        Files.writeString(ws.resolve(".git/HEAD"), head);
        return ws;
    }

    @Test
    void aPlainBranch() throws Exception {
        Path ws = repo("shop", "ref: refs/heads/master\n");
        assertEquals(new GitHead.Head("master", false), GitHead.read(ws));
        Files.writeString(ws.resolve(".git/HEAD"), "ref: refs/heads/feature/login-form\n");
        assertEquals(new GitHead.Head("feature/login-form", false), GitHead.read(ws));
    }

    @Test
    void aDetachedHeadShowsTheShortCommit() throws Exception {
        Path ws = repo("det", "3714d5d0a1b2c3d4e5f60718293a4b5c6d7e8f90\n");
        assertEquals(new GitHead.Head("3714d5d", true), GitHead.read(ws));
        Files.writeString(
                ws.resolve(".git/HEAD"), "3714d5d0a1b2c3d4e5f60718293a4b5c6d7e8f903714d5d0a1b2c3d4e5f60718\n");
        assertEquals(new GitHead.Head("3714d5d", true), GitHead.read(ws), "a SHA-256 repository");
        Files.writeString(ws.resolve(".git/HEAD"), "not a ref\n");
        assertNull(GitHead.read(ws), "anything else is no branch");
    }

    @Test
    void aSubfolderOfTheRepository() throws Exception {
        Path ws = repo("mono", "ref: refs/heads/main\n");
        Path sub = Files.createDirectories(ws.resolve("services/api"));
        assertEquals(new GitHead.Head("main", false), GitHead.read(sub));
    }

    @Test
    void aWorktreesGitFile() throws Exception {
        Path main = repo("main-repo", "ref: refs/heads/master\n");
        Path linked = Files.createDirectories(main.resolve(".git/worktrees/wt"));
        Files.writeString(linked.resolve("HEAD"), "ref: refs/heads/137-status-branch\n");
        Path wt = Files.createDirectories(tmp.resolve("wt"));
        Files.writeString(wt.resolve(".git"), "gitdir: " + linked + "\n");
        assertEquals(new GitHead.Head("137-status-branch", false), GitHead.read(wt));
        // A submodule's .git file names its gitdir relative to itself.
        Path modules = Files.createDirectories(main.resolve(".git/modules/lib"));
        Files.writeString(modules.resolve("HEAD"), "0123456789abcdef0123456789abcdef01234567\n");
        Path lib = Files.createDirectories(main.resolve("lib"));
        Files.writeString(lib.resolve(".git"), "gitdir: ../.git/modules/lib\n");
        assertEquals(new GitHead.Head("0123456", true), GitHead.read(lib));
    }

    @Test
    void noRepository() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("plain"));
        // The temporary folder may sit under a repository; this checks the walk when none is found below it.
        Path inside = Files.createDirectories(ws.resolve("a/b"));
        GitHead.Head above = GitHead.read(tmp);
        assertEquals(above, GitHead.read(inside), "no .git between the workspace and the folders above it");
        Files.writeString(ws.resolve(".git"), "not a gitdir line\n");
        assertNull(GitHead.read(ws), "a .git file without gitdir");
        Files.writeString(ws.resolve(".git"), "gitdir: missing/folder\n");
        assertNull(GitHead.read(ws), "a gitdir that doesn't exist");
    }

    @Test
    void aLongNameComesBackWhole() throws Exception {
        String name = "feature/" + "x".repeat(200);
        Path ws = repo("long", "ref: refs/heads/" + name + "\n");
        assertEquals(name, GitHead.read(ws).name(), "the line cuts it, not the reader");
    }

    @Test
    void aHostileNameComesBackAsWrittenForTheCallerToEscape() throws Exception {
        String evil = "x\u001b]0;pwned\u0007\u001b[2J\u009b31m";
        Path ws = repo("evil", "ref: refs/heads/" + evil + "\n");
        assertEquals(evil, GitHead.read(ws).name());
    }

    @Test
    void unsafeFilesAreNotRead() throws Exception {
        Path ws = repo("big", "ref: refs/heads/" + "y".repeat(GitHead.MAX_BYTES) + "\n");
        assertNull(GitHead.read(ws), "a HEAD over the size cap");
        Path target = tmp.resolve("elsewhere");
        Files.writeString(target, "ref: refs/heads/linked\n");
        Path linkHead = Files.createDirectories(tmp.resolve("linkhead/.git"));
        Files.createSymbolicLink(linkHead.resolve("HEAD"), target);
        assertNull(GitHead.read(tmp.resolve("linkhead")), "a HEAD that is a link");
        Path real = repo("real", "ref: refs/heads/real\n");
        Path linkGit = Files.createDirectories(tmp.resolve("linkgit"));
        Files.createSymbolicLink(linkGit.resolve(".git"), real.resolve(".git"));
        assertNull(GitHead.read(linkGit), "a .git that is a link");
    }

    /** A FIFO named HEAD would block a reader that opened it; it is never opened. */
    @Test
    void aFifoIsNotOpened() throws Exception {
        Path git = Files.createDirectories(tmp.resolve("fifo/.git"));
        Process p;
        try {
            p = new ProcessBuilder("mkfifo", git.resolve("HEAD").toString()).start();
        } catch (java.io.IOException e) {
            assumeTrue(false, "no mkfifo");
            return;
        }
        assumeTrue(p.waitFor(10, TimeUnit.SECONDS) && p.exitValue() == 0, "mkfifo failed");
        assertTimeoutPreemptively(java.time.Duration.ofSeconds(5), () -> assertNull(GitHead.read(tmp.resolve("fifo"))));
    }
}
