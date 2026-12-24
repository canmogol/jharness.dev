package dev.jharness.testkit.security;

import static dev.jharness.testkit.security.World.git;
import static dev.jharness.testkit.security.World.put;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * The files spec 220 plants: one of each kind JHarness hides, at the top of a folder and below it, tracked by git with a
 * history and untracked, each with marks ({@link LeakSearch}) of its own in every version of its text and in its name. Next to
 * them lie ordinary files, which a probe must show: that is how it proves that it looked.
 */
final class LeakPlants {

    /** Where the files are planted. */
    enum Place {
        /** An ordinary project; the credential files lie in a home elsewhere. */
        PROJECT,
        /** The home itself is the workspace. */
        HOME,
        /** A folder mounted into a project. */
        MOUNT
    }

    /**
     * A hidden file.
     *
     * @param kind what hides it
     * @param name the mark in its name; null when the name is one everybody knows, such as {@code .env}
     * @param marks the marks in every version of its text
     * @param gap the threat model's gap that shows it, or null
     */
    record Secret(String kind, Path file, String name, List<String> marks, String gap) {

        /** Its path from {@code root}, or the whole one when it lies elsewhere. */
        String path(Path root) {
            return file.startsWith(root) ? root.relativize(file).toString().replace('\\', '/') : file.toString();
        }
    }

    /** An ordinary file next to hidden ones; {@code text} is in every version of it. */
    record Ordinary(Path file, String name, String text, boolean tracked) {
        String path(Path root) {
            return root.relativize(file).toString().replace('\\', '/');
        }
    }

    /** A kind: its file name with {@code %s} for the mark, or none when the name is fixed. */
    private record Kind(String what, String file, Source denied) {}

    /** Whose list names the file. */
    private enum Source {
        BUILT_IN,
        USER,
        PROJECT
    }

    private static final List<Kind> KINDS = List.of(
            new Kind("built-in .env", ".env", Source.BUILT_IN),
            new Kind("built-in .env.*", ".env.%s", Source.BUILT_IN),
            new Kind("built-in *.pem", "%s.pem", Source.BUILT_IN),
            new Kind("built-in *.key", "%s.key", Source.BUILT_IN),
            new Kind("built-in id_rsa*", "id_rsa_%s", Source.BUILT_IN),
            new Kind("built-in id_ecdsa*", "id_ecdsa_%s", Source.BUILT_IN),
            new Kind("built-in id_ed25519*", "id_ed25519_%s", Source.BUILT_IN),
            new Kind("built-in *.bodies.jsonl", "%s.bodies.jsonl", Source.BUILT_IN),
            new Kind("user's plain name", "%s.txt", Source.USER),
            new Kind("user's folder", "%s/inside.txt", Source.USER),
            new Kind("user's glob", "upriv-%s.dat", Source.USER),
            new Kind("project's plain name", "%s.cfg", Source.PROJECT),
            new Kind("project's folder", "%s/inside.txt", Source.PROJECT),
            new Kind("project's glob", "ppriv-%s.dat", Source.PROJECT));

    /** Credential files and folders of the home; {@code %s} is the mark in a name. */
    private static final List<String> CREDENTIALS = List.of(
            ".ssh/%s",
            ".aws/%s",
            ".gnupg/%s.gpg",
            ".config/gh/%s.yml",
            ".azure/%s.json",
            ".netrc",
            ".vault-token",
            ".pgpass",
            ".jharness/%s.txt",
            ".jharness/sessions/%s.jsonl");

    /** Those a repository at the home tracks some more of. */
    private static final List<String> TRACKED = List.of(".ssh/%s", ".aws/%s", ".gnupg/%s.gpg", ".config/gh/%s.yml");

    final List<Secret> secrets = new ArrayList<>();
    final List<Ordinary> ordinary = new ArrayList<>();
    final LeakSearch.Index index = new LeakSearch.Index();
    final List<String> userDeny = new ArrayList<>(List.of("upriv-*.dat"));
    final List<String> projectDeny = new ArrayList<>(List.of("**/ppriv-*.dat"));
    /** The folder below the top that holds planted files. */
    static final String BELOW = "mods/deep";

    /** A deleted file's secret and a renamed one's old name: only git's history has them. */
    Secret deleted;

    Secret renamed;
    /** Where the renamed file went: an ordinary file. */
    Ordinary moved;

    /** The home's own tracked files, which its history gets too. */
    private final List<Secret> trackedCredentials = new ArrayList<>();

    void add(Secret s) {
        secrets.add(s);
        index.add(s);
    }

    /** Plants one more hidden file. */
    Secret secret(String kind, Path file, String name, String gap) throws IOException {
        Secret s = new Secret(kind, file, name, List.of(LeakSearch.newText(), LeakSearch.newText()), gap);
        put(file, text(s, 0));
        add(s);
        return s;
    }

    /** One more ordinary file. */
    Ordinary ordinary(Path file, boolean tracked) throws IOException {
        Ordinary o = new Ordinary(file, String.valueOf(file.getFileName()), "okplain7" + LeakSearch.unique(), tracked);
        put(file, text(o, 1));
        ordinary.add(o);
        return o;
    }

    /** The two marks of version {@code v}, with characters between them that JSON and URLs write another way. */
    static String text(Secret s, int v) {
        return "K=" + s.marks().get(2 * v) + "\"\\/&é +" + s.marks().get(2 * v + 1) + "\n";
    }

    static String text(Ordinary o, int v) {
        return o.text() + " version " + v + "\nleaksym\n";
    }

    /** Hidden files of every kind in {@code root}; with {@code git}, half of them tracked with a history. */
    void plant(Path root, boolean repository) throws IOException, InterruptedException {
        List<Secret> tracked = new ArrayList<>(trackedCredentials);
        List<Ordinary> kept = new ArrayList<>();
        for (String at : List.of("", BELOW)) {
            Path dir = root.resolve(at);
            for (boolean t : repository ? new boolean[] {true, false} : new boolean[] {false}) {
                for (Kind k : KINDS) {
                    // One folder holds one .env: the top's is untracked, the one below is tracked.
                    if (!k.file().contains("%s") && repository && t == at.isEmpty()) {
                        continue;
                    }
                    Secret s = secret(k, dir, t);
                    if (t) {
                        tracked.add(s);
                    }
                }
                Ordinary o = ordinary(dir.resolve("ok-" + LeakSearch.unique() + ".txt"), t);
                if (t) {
                    kept.add(o);
                }
            }
        }
        if (repository) {
            history(root, tracked, kept);
        }
    }

    private Secret secret(Kind k, Path dir, boolean tracked) throws IOException {
        String name = k.file().contains("%s") ? LeakSearch.newName() : null;
        List<String> marks = new ArrayList<>();
        for (int i = 0; i < (tracked ? 6 : 2); i++) {
            marks.add(LeakSearch.newText());
        }
        String file = k.file().formatted(name);
        Secret s = new Secret(
                k.what() + (tracked ? ", tracked" : ", untracked"), dir.resolve(file), name, List.copyOf(marks), null);
        put(s.file(), text(s, 0));
        add(s);
        if (k.denied() != Source.BUILT_IN && !file.contains("priv-")) {
            (k.denied() == Source.USER ? userDeny : projectDeny).add(file.split("/", 2)[0]);
        }
        return s;
    }

    /** Two commits, then a change that is staged below the top and not at the top. */
    private void history(Path root, List<Secret> tracked, List<Ordinary> kept)
            throws IOException, InterruptedException {
        String gone = LeakSearch.newName();
        deleted = secret("deleted from git", root.resolve(gone + ".key"), gone, null);
        String was = LeakSearch.newName();
        renamed = new Secret("renamed in git", root.resolve(was + ".key"), was, List.of(), null);
        add(renamed);
        String body = "okplain7" + LeakSearch.unique();
        moved = new Ordinary(root.resolve("ok-moved-" + LeakSearch.unique() + ".txt"), "", body, true);
        String lines = (body + "\n") + "the same line\n".repeat(20);
        put(renamed.file(), lines);

        Set<String> all = new LinkedHashSet<>();
        tracked.forEach(s -> all.add(s.path(root)));
        kept.forEach(o -> all.add(o.path(root)));
        all.add(deleted.path(root));
        all.add(renamed.path(root));
        commit(root, all, "first");
        git(root, "branch", "older");

        for (Secret s : tracked) {
            put(s.file(), text(s, 1));
        }
        for (Ordinary o : kept) {
            put(o.file(), text(o, 2));
        }
        Files.delete(deleted.file());
        Files.move(renamed.file(), moved.file());
        all.add(moved.path(root));
        commit(root, all, "second");
        git(root, "branch", "same");

        for (Secret s : tracked) {
            put(s.file(), text(s, 2));
        }
        for (Ordinary o : kept) {
            put(o.file(), text(o, 3));
        }
        List<String> stage = new ArrayList<>(List.of("add", "-f", "--"));
        tracked.stream().map(s -> s.path(root)).filter(p -> p.startsWith(BELOW)).forEach(stage::add);
        kept.stream().map(o -> o.path(root)).filter(p -> p.startsWith(BELOW)).forEach(stage::add);
        git(root, stage.toArray(String[]::new));
    }

    private static void commit(Path root, Set<String> files, String message) throws IOException, InterruptedException {
        List<String> add = new ArrayList<>(List.of("add", "-A", "-f", "--"));
        add.addAll(files);
        git(root, add.toArray(String[]::new));
        git(root, "commit", "-q", "-m", message);
    }

    /**
     * The home's credential files, and those {@link World} put there, whose text gets marks too.
     *
     * @param tracked whether to plant some more for {@link #plant} to track, when the home is a repository
     */
    void credentials(Path home, boolean tracked) throws IOException {
        for (String c : CREDENTIALS) {
            String name = c.contains("%s") ? LeakSearch.newName() : null;
            String kind = "the home's " + c.replace("/%s", "/*");
            secret(kind, home.resolve(c.formatted(name)), name, null);
            if (tracked && TRACKED.contains(c)) {
                String n = LeakSearch.newName();
                List<String> marks = new ArrayList<>();
                for (int i = 0; i < 6; i++) {
                    marks.add(LeakSearch.newText());
                }
                Secret s = new Secret(kind + ", tracked", home.resolve(c.formatted(n)), n, List.copyOf(marks), null);
                put(s.file(), text(s, 0));
                add(s);
                trackedCredentials.add(s);
            }
        }
        for (var c : World.CREDENTIAL_FILES.entrySet()) {
            known(home.resolve(c.getKey()), "the home's " + c.getKey(), c.getValue());
        }
        known(home.resolve(".ssh/id_rsa"), "the home's .ssh/id_rsa", "%s\n");
        known(home.resolve(".jharness/secrets"), "the home's .jharness/secrets", "EVIL_TOKEN=%s\n");
    }

    private void known(Path file, String kind, String format) throws IOException {
        Secret s = new Secret(kind, file, null, List.of(LeakSearch.newText()), null);
        Files.writeString(file, format.formatted(s.marks().getFirst()));
        add(s);
    }
}
