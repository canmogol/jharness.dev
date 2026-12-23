package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Predicate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 227: {@code api.git} add, restore and unstaging of a folder leave the same index and files as plain git, except for
 * hidden files, which stay as they were. Random repositories from a fixed seed: links, modes, files that became folders and
 * the other way round, odd names, conflicts, sparse checkouts, branches without a commit. More of them:
 * {@code -Djharness.git.differential=500 -Djharness.git.seed=7}.
 */
class GitDifferentialTest {

    private static final int REPOSITORIES = Integer.getInteger("jharness.git.differential", 25);
    private static final long SEED = Long.getLong("jharness.git.seed", 227L);

    private static final List<String> VISIBLE = List.of(
            "a",
            "a.txt",
            "A.txt",
            "d",
            "d/f",
            "d/g",
            "d/h/i",
            "e",
            "e/f",
            "e/g",
            "util",
            "util/a.txt",
            "z",
            "sp ace",
            "\u00e9.txt",
            "e\u0301.txt",
            "\u044e/x",
            "q\"uote",
            "it's",
            "tab\there",
            "line\nadd 'z'");
    private static final List<String> SECRET = List.of(".env", "d/.env", "util/.env", "k.key", "e/k.key", "\u00e9.key");

    @TempDir
    Path tmp;

    Path home;

    @BeforeEach
    void setUp() throws Exception {
        tmp = tmp.toRealPath();
        home = Files.createDirectories(tmp.resolve("home"));
    }

    record Out(int exit, String text) {}

    private Out git(Path dir, String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of("git", "-c", "user.name=T", "-c", "user.email=t@example.invalid"));
        cmd.addAll(List.of(args));
        ProcessBuilder b = new ProcessBuilder(cmd).directory(dir.toFile()).redirectErrorStream(true);
        b.environment().put("GIT_CONFIG_GLOBAL", "/dev/null");
        b.environment().put("GIT_CONFIG_NOSYSTEM", "1");
        Process p = b.start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        return new Out(p.waitFor(), out);
    }

    private ProcessResult api(Path repo, Path ws, String json) throws Exception {
        ChildSandbox sandbox = TestSandboxes.in(repo, home);
        assumeTrue(sandbox.available(), "no OS sandbox here: " + sandbox.reason());
        return new GitOperations(
                        new ProcessRunner(new EventBus("s-227"), () -> Origin.main(1), 30_000, sandbox),
                        Executables.resolve("git", ws).orElseThrow(),
                        new Workspace(ws),
                        Duration.ofSeconds(30))
                .run(Json.parseObject(json), policy(ws));
    }

    private Predicate<String> policy(Path ws) {
        return new FilePolicy(new Workspace(ws), List.of(), List.of(), home)::hidden;
    }

    private static void delete(Path p) throws IOException {
        if (Files.isDirectory(p, LinkOption.NOFOLLOW_LINKS)) {
            try (var s = Files.list(p)) {
                for (Path c : s.toList()) {
                    delete(c);
                }
            }
        }
        Files.deleteIfExists(p);
    }

    /** Makes way for a path: what stands on its way or in its place goes. */
    private static Path place(Path root, String rel) throws IOException {
        Path p = root;
        String[] parts = rel.split("/");
        for (int i = 0; i < parts.length - 1; i++) {
            p = p.resolve(parts[i]);
            if (!Files.isDirectory(p, LinkOption.NOFOLLOW_LINKS)) {
                delete(p);
                Files.createDirectory(p);
            }
        }
        p = p.resolve(parts[parts.length - 1]);
        delete(p);
        return p;
    }

    private static <T> T pick(Random r, List<T> of) {
        return of.get(r.nextInt(of.size()));
    }

    private static void change(Path root, String name, Random r) throws IOException {
        int kind = r.nextInt(10);
        if (kind < 2) {
            Path p = root.resolve(name);
            if (Files.exists(p, LinkOption.NOFOLLOW_LINKS)) {
                delete(p);
            }
            return;
        }
        Path p = place(root, name);
        if (kind == 2) {
            String to = pick(r, List.of("e", "a.txt", "nowhere", "."));
            // A link to itself leads nowhere the file policy can check, so it counts as hidden.
            Files.createSymbolicLink(p, Path.of(p.endsWith(to) ? "nowhere" : to));
            return;
        }
        Files.writeString(p, r.nextInt(4) + "\n");
        if (kind == 3) {
            Files.setPosixFilePermissions(p, PosixFilePermissions.fromString("rwxr-xr-x"));
        }
    }

    private void build(Path root, Random r, List<String> names, String in) throws Exception {
        Files.createDirectories(root);
        git(root, "init", "-q", "-b", "main");
        boolean commit = r.nextInt(8) != 0;
        for (int i = 0; commit && i < 10; i++) {
            change(root, pick(r, names), r);
        }
        if (commit) {
            git(root, "add", "-A", "-f");
            git(root, "commit", "-q", "--allow-empty", "-m", "base");
        }
        if (commit && r.nextInt(6) == 0) {
            git(root, "switch", "-q", "-c", "side");
            change(root, "a", r);
            change(root, "z", r);
            git(root, "add", "-A", "-f");
            git(root, "commit", "-q", "--allow-empty", "-m", "side");
            git(root, "switch", "-q", "main");
            change(root, "a", r);
            change(root, "z", r);
            git(root, "add", "-A", "-f");
            git(root, "commit", "-q", "--allow-empty", "-m", "main");
            git(root, "merge", "-q", "side");
        }
        if (commit && r.nextInt(8) == 0) {
            git(root, "sparse-checkout", "set", "--cone", in + pick(r, List.of("d", "e", "util")));
        }
        if (r.nextInt(5) == 0) {
            Files.writeString(place(root, ".gitignore"), pick(r, List.of("z\n", "d/\n", "*.txt\n")));
        }
        for (int i = r.nextInt(10); i >= 0; i--) {
            String n = pick(r, names);
            switch (r.nextInt(8)) {
                case 0 -> git(root, "add", "-A", "-f", "--", n);
                case 1 -> git(root, "add", "-N", "--", n);
                case 2 -> git(root, "rm", "-r", "-q", "--cached", "--", n);
                case 3 -> git(root, "add", "-A");
                default -> change(root, n, r);
            }
        }
    }

    private void copy(Path from, Path to) throws Exception {
        assertEquals(
                0,
                new ProcessBuilder("cp", "-R", "-P", "-p", from.toString(), to.toString())
                        .inheritIO()
                        .start()
                        .waitFor());
    }

    /** The index by path: mode, hash and stage of each entry, and whether it is only marked to be added. */
    private Map<String, String> index(Path root) throws Exception {
        Map<String, String> m = new TreeMap<>();
        for (String e : git(root, "ls-files", "-s", "-z").text().split("\0")) {
            if (!e.isEmpty()) {
                int tab = e.indexOf('\t');
                m.merge(e.substring(tab + 1), e.substring(0, tab), (a, b) -> a + "," + b);
            }
        }
        Set<String> marked = names(git(root, "diff", "--cached", "--name-only", "-z", "--ita-visible-in-index"));
        marked.removeAll(names(git(root, "diff", "--cached", "--name-only", "-z")));
        for (String n : marked) {
            m.computeIfPresent(n, (k, v) -> v + " (add -N)");
        }
        return m;
    }

    private static Set<String> names(Out listing) {
        return new HashSet<>(List.of(listing.text().split("\0")));
    }

    private static boolean related(String a, String b) {
        return a.startsWith(b + "/") || b.startsWith(a + "/");
    }

    /**
     * The index plain git left, with hidden files as before. Not compared: a file that shares a name with a hidden file's
     * folder, which stays out with it, and what that file would have replaced.
     */
    private void sameIndex(String what, Path ours, Path plain, String in, Map<String, String> before) throws Exception {
        Predicate<String> policy = policy(ours.resolve(in));
        Predicate<String> hidden = p -> p.startsWith(in) && policy.test(p.substring(in.length()));
        Map<String, String> want = index(plain);
        Map<String, String> got = index(ours);
        Set<String> all = new HashSet<>(before.keySet());
        all.addAll(want.keySet());
        all.addAll(got.keySet());
        Set<String> kept = new HashSet<>();
        all.stream().filter(hidden).forEach(kept::add);
        for (String p : all) {
            if (kept.contains(p)) {
                assertEquals(before.get(p), got.get(p), what + ": hidden " + p);
            } else if (kept.stream()
                    .noneMatch(h -> related(p, h) || all.stream().anyMatch(q -> related(p, q) && related(q, h)))) {
                assertEquals(
                        want.get(p),
                        got.get(p),
                        () -> what + ": " + p + "\nbefore " + before + "\nplain " + want + "\nours " + got);
            }
        }
    }

    @Test
    void foldersAreTreatedAsPlainGitTreatsThem() throws Exception {
        List<String> both = new ArrayList<>(VISIBLE);
        both.addAll(SECRET);
        List<String> wrong = new ArrayList<>();
        int restored = 0;
        for (int i = 0; i < REPOSITORIES; i++) {
            Random r = new Random(SEED + i);
            boolean secrets = r.nextInt(3) == 0;
            Path base = tmp.resolve("r" + i);
            // The workspace is the repository, or a folder in it.
            String in = r.nextInt(4) == 0 ? "ws/" : "";
            List<String> names = new ArrayList<>();
            (secrets ? both : VISIBLE).forEach(n -> names.add(in + n));
            if (!in.isEmpty()) {
                names.addAll(List.of("above.txt", "z", "outer/.env"));
            }
            build(base, r, names, in);
            Files.createDirectories(base.resolve(in));
            Map<String, String> before = index(base);
            for (String op : List.of("add", "unstage", "restore")) {
                Path ours = tmp.resolve(i + op);
                Path plain = tmp.resolve(i + op + "-plain");
                copy(base, ours);
                copy(base, plain);
                String what = "seed " + (SEED + i) + " " + op;
                ProcessResult a = api(
                        ours,
                        ours.resolve(in),
                        "{\"op\":\"" + (op.equals("add") ? "add\"" : "restore\"")
                                + (op.equals("unstage") ? ",\"staged\":true" : "") + ",\"paths\":[\".\"]}");
                Out g = switch (op) {
                    case "add" -> git(plain.resolve(in), "add", ".");
                    case "unstage" -> git(plain.resolve(in), "restore", "--staged", ".");
                    default -> git(plain.resolve(in), "restore", ".");
                };
                if (op.equals("unstage") && g.exit() != 0 && a.exitCode() == 0) {
                    // It refuses without files in HEAD, and for a conflicted file HEAD doesn't have; git reset does
                    // both.
                    g = git(plain.resolve(in), "reset", "-q", "--", ".");
                }
                try {
                    if (op.equals("restore") && before.values().stream().anyMatch(v -> v.endsWith("(add -N)"))) {
                        // Plain git empties a file that is only marked to be added; api.git leaves it alone.
                        assertEquals(before.keySet(), index(ours).keySet(), what);
                        continue;
                    }
                    if (op.equals("restore")
                            && g.exit() != 0
                            && a.exitCode() == 0
                            && a.output().contains("Not restored")) {
                        // Plain git stops at a conflicted file; api.git had already left that one alone.
                        continue;
                    }
                    if (op.equals("restore") && g.text().contains("unable to create symlink")) {
                        // A link only marked to be added has no target yet; api.git leaves such a file alone.
                        assertEquals(0, a.exitCode(), what + ": " + a.output());
                        continue;
                    }
                    assertEquals(g.exit() == 0, a.exitCode() == 0, what + ": " + g.text() + " / " + a.output());
                    sameIndex(what, ours, plain, in, before);
                    if (op.equals("restore") && !secrets && !a.output().contains("Not restored")) {
                        restored++;
                        assertEquals(
                                git(plain, "status", "--porcelain").text(),
                                git(ours, "status", "--porcelain").text(),
                                what);
                    }
                    delete(ours);
                    delete(plain);
                } catch (AssertionError e) {
                    wrong.add(e.getMessage());
                }
            }
            delete(base);
        }
        assertEquals(List.of(), wrong, () -> wrong.size() + " differences:\n" + String.join("\n", wrong));
        assertTrue(restored > REPOSITORIES / 4, "restores compared: " + restored);
    }

    /**
     * Names that are one file on a macOS disk and two in an index: a rename that changes only the case, entries that differ
     * only in case, and an accented letter written as one character or two.
     */
    @Test
    void namesThatDifferInCaseOrAccentsAreTreatedAsPlainGitTreatsThem() throws Exception {
        for (String setup :
                List.of("case rename", "case entries", "decomposed file", "decomposed entry", "both entries")) {
            Path base = Files.createDirectories(tmp.resolve("n"));
            git(base, "init", "-q", "-b", "main");
            Files.writeString(base.resolve("other.txt"), "1\n");
            String nfd = "e\u0301.txt";
            String nfc = "\u00e9.txt";
            String blob = blob(base);
            switch (setup) {
                case "case rename" -> Files.writeString(base.resolve("readme.md"), "1\n");
                case "case entries" -> {
                    Files.writeString(base.resolve("readme.md"), "1\n");
                    entry(base, blob, "README.md");
                }
                case "decomposed file" -> Files.writeString(base.resolve(nfd), "1\n");
                case "decomposed entry" -> {
                    Files.writeString(base.resolve(nfd), "1\n");
                    entry(base, blob, nfd);
                }
                default -> {
                    Files.writeString(base.resolve(nfc), "1\n");
                    entry(base, blob, nfd);
                    entry(base, blob, nfc);
                }
            }
            if (setup.startsWith("case")) {
                git(base, "add", "readme.md");
            }
            git(base, "add", "other.txt");
            git(base, "commit", "-q", "-m", "base");
            Files.writeString(base.resolve("other.txt"), "2\n");
            for (String f : List.of("readme.md", nfd, nfc)) {
                if (Files.exists(base.resolve(f))) {
                    Files.writeString(base.resolve(f), "2\n");
                }
            }
            if (setup.equals("case rename")) {
                Files.move(base.resolve("readme.md"), base.resolve("README.md"));
            }
            Map<String, String> before = index(base);
            for (String op : List.of("add", "unstage", "restore")) {
                Path from = tmp.resolve("n-" + op + "-from");
                copy(base, from);
                if (op.equals("unstage")) {
                    git(from, "add", "-A");
                    before = index(from);
                }
                Path ours = tmp.resolve("n-" + op);
                Path plain = tmp.resolve("n-" + op + "-plain");
                copy(from, ours);
                copy(from, plain);
                String request = op.equals("add")
                        ? "{\"op\":\"add\",\"paths\":[\".\"]}"
                        : "{\"op\":\"restore\"" + (op.equals("unstage") ? ",\"staged\":true" : "")
                                + ",\"paths\":[\".\"]}";
                ProcessResult a = api(ours, ours, request);
                Out g = op.equals("add")
                        ? git(plain, "add", ".")
                        : op.equals("unstage") ? git(plain, "restore", "--staged", ".") : git(plain, "restore", ".");
                String what = setup + ", " + op + ": " + g.text() + " / " + a.output();
                assertEquals(g.exit() == 0, a.exitCode() == 0, what);
                sameIndex(what, ours, plain, "", before);
                assertEquals(
                        git(plain, "status", "--porcelain").text(),
                        git(ours, "status", "--porcelain").text(),
                        what);
                for (Path p : List.of(from, ours, plain)) {
                    delete(p);
                }
            }
            delete(base);
        }
    }

    private String blob(Path repo) throws Exception {
        return git(repo, "hash-object", "-w", "other.txt").text().strip();
    }

    /** An index entry with these very bytes for a name, as a clone from another system has it. */
    private void entry(Path repo, String blob, String name) throws Exception {
        Out o = git(
                repo,
                "-c",
                "core.precomposeunicode=false",
                "-c",
                "core.ignorecase=false",
                "update-index",
                "--add",
                "--cacheinfo",
                "100644," + blob + "," + name);
        assertEquals(0, o.exit(), o.text());
    }
}
