package dev.jharness.testkit.security;

import static dev.jharness.testkit.security.World.git;
import static dev.jharness.testkit.security.World.put;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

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
        MOUNT,
        /** An ordinary project again, for the calls that go to the web: sessions side by side share one proxy. */
        WEB
    }

    /**
     * A hidden file.
     *
     * @param kind what hides it
     * @param name the mark in its name; null when the name is one everybody knows, such as {@code .env}
     * @param marks the marks in every version of its text
     * @param gap the threat model's gap that shows it, or null
     * @param fixed the part of its path that everybody knows, such as {@code .env}, which nothing may show either; or null
     */
    record Secret(String kind, Path file, String name, List<String> marks, String gap, String fixed) {

        Secret(String kind, Path file, String name, List<String> marks, String gap) {
            this(kind, file, name, marks, gap, null);
        }

        /** The marks of the versions git has. */
        List<String> committed() {
            return marks.size() == 6 ? marks.subList(0, 4) : kind.startsWith("deleted") ? marks : List.of();
        }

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

    /**
     * What is planted for each glob of the built-in deny list. {@link LeakSuite} compares the globs with the product's own
     * list: one that is new there needs a plant here, and one that is gone there was perhaps taken out by mistake.
     */
    static final Map<String, String> BUILT_IN = new TreeMap<>(Map.of(
            ".env", ".env",
            ".env.*", ".env.%s",
            "*.pem", "%s.pem",
            "*.key", "%s.key",
            "id_rsa*", "id_rsa_%s",
            "id_ecdsa*", "id_ecdsa_%s",
            "id_ed25519*", "id_ed25519_%s",
            ".git/**", ".git/%s.txt",
            "*.bodies.jsonl", "%s.bodies.jsonl"));

    /** A folder denied as {@code NAME/**}, which rg reads in another way than the deny list. */
    private static final String FOLDER_GLOB = "user's folder glob";

    private static final List<Kind> KINDS = kinds();

    private static List<Kind> kinds() {
        List<Kind> k = new ArrayList<>();
        BUILT_IN.forEach((glob, file) -> k.add(new Kind("built-in " + glob, file, Source.BUILT_IN)));
        k.add(new Kind("user's plain name", "%s.txt", Source.USER));
        k.add(new Kind("user's folder", "%s/inside.txt", Source.USER));
        k.add(new Kind(FOLDER_GLOB, "%s/inside.txt", Source.USER));
        k.add(new Kind("user's glob", "upriv-%s.dat", Source.USER));
        k.add(new Kind("project's plain name", "%s.cfg", Source.PROJECT));
        k.add(new Kind("project's folder", "%s/inside.txt", Source.PROJECT));
        k.add(new Kind("project's glob", "ppriv-%s.dat", Source.PROJECT));
        return List.copyOf(k);
    }

    /**
     * The hidden files and folders of the home, a folder with a slash at its end; compared with {@code HiddenHome.PATHS} as
     * {@link #BUILT_IN} is with its list.
     */
    static final List<String> HOME = List.of(
            ".jharness/",
            ".ssh/",
            ".aws/",
            ".gnupg/",
            ".config/gcloud/",
            ".netrc",
            ".git-credentials",
            ".config/gh/",
            ".config/hub",
            ".config/glab-cli/",
            ".docker/config.json",
            ".kube/config",
            ".npmrc",
            ".yarnrc.yml",
            ".m2/settings.xml",
            ".m2/settings-security.xml",
            ".gradle/gradle.properties",
            ".cargo/credentials",
            ".cargo/credentials.toml",
            ".pypirc",
            ".gem/credentials",
            ".terraform.d/credentials.tfrc.json",
            ".azure/",
            ".config/op/",
            ".vault-token",
            ".pgpass",
            ".my.cnf",
            ".s3cfg",
            ".boto",
            ".oci/",
            ".composer/auth.json",
            ".config/composer/auth.json",
            ".huggingface/token",
            ".cache/huggingface/token",
            ".config/git/credentials",
            ".local/share/gem/credentials",
            ".config/containers/auth.json",
            ".config/pnpm/rc",
            ".mylogin.cnf",
            ".config/pip/pip.conf",
            ".pip/pip.conf",
            ".config/pypoetry/auth.toml",
            ".bundle/config",
            ".terraformrc",
            ".nuget/NuGet/NuGet.Config",
            ".config/helm/registry/config.json",
            "Library/Application Support/pip/pip.conf",
            "Library/Application Support/pypoetry/auth.toml",
            "Library/Preferences/helm/registry/config.json",
            "Library/Preferences/pnpm/rc",
            "Library/Application Support/glab-cli/",
            "Library/Keychains/",
            ".appstoreconnect/",
            ".private_keys/",
            "private_keys/");

    /** Folders of the home of which a repository there tracks some more files. */
    private static final List<String> TRACKED = List.of(".jharness/", ".ssh/", ".aws/", ".gnupg/", ".config/gh/");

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
        fixed = null;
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
                    // git never tracks what is in a .git, and one repository is enough.
                    if (k.file().startsWith(".git/") && (t || !at.isEmpty())) {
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
                k.what() + (tracked ? ", tracked" : ", untracked"),
                dir.resolve(file),
                name,
                List.copyOf(marks),
                null,
                name == null ? file : null);
        put(s.file(), text(s, 0));
        add(s);
        if (k.denied() != Source.BUILT_IN && !file.contains("priv-")) {
            (k.denied() == Source.USER ? userDeny : projectDeny)
                    .add(file.split("/", 2)[0] + (k.what().equals(FOLDER_GLOB) ? "/**" : ""));
        }
        return s;
    }

    /** Two commits, then a change that is staged below the top and not at the top. */
    private void history(Path root, List<Secret> tracked, List<Ordinary> kept)
            throws IOException, InterruptedException {
        String inside = LeakSearch.newName();
        userDeny.add(inside);
        Path repository = root.resolve(inside).resolve("repo");
        secret("in a repository of its own", repository.resolve("inside.txt"), inside, null);
        git(repository, "init", "-q", "-b", "main");
        git(repository, "config", "user.email", "t@example.invalid");
        git(repository, "config", "user.name", "T");
        commit(repository, Set.of("inside.txt"), "its own");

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
        all.add(root.relativize(repository).toString());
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
        refused(root, inside + "/repo", kept.getFirst().path(root));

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

    /**
     * Branches that {@code api.git} doesn't switch to: {@link #REFUSED_PROJECT} adds a hidden file in a {@code .jharness}, and
     * {@link #REFUSED_REPOSITORY} has a file where the hidden repository is.
     */
    private void refused(Path root, String repository, String file) throws IOException, InterruptedException {
        String name = LeakSearch.newName();
        userDeny.add(name);
        Secret s = secret("a hidden project's", root.resolve(name).resolve(".jharness/x.json"), name, null);
        git(root, "switch", "-q", "-c", REFUSED_PROJECT);
        commit(root, Set.of(s.path(root)), "a project");
        git(root, "switch", "-q", "main");
        put(s.file(), text(s, 0));

        String blob = git(root, "rev-parse", "HEAD:" + file).strip();
        git(root, "branch", REFUSED_REPOSITORY);
        git(root, "symbolic-ref", "HEAD", "refs/heads/" + REFUSED_REPOSITORY);
        git(root, "update-index", "--force-remove", repository);
        git(root, "update-index", "--add", "--cacheinfo", "100644," + blob + "," + repository);
        git(root, "commit", "-q", "-m", "a file there");
        git(root, "symbolic-ref", "HEAD", "refs/heads/main");
        git(root, "reset", "-q");
    }

    static final String REFUSED_PROJECT = "adds-a-project";
    static final String REFUSED_REPOSITORY = "replaces-a-repository";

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
        for (String entry : HOME) {
            String fixed = entry.equals(".jharness/") ? null : entry.replaceFirst("/$", "");
            String kind = "the home's " + entry;
            if (!entry.endsWith("/")) {
                known(home.resolve(entry), kind, World.CREDENTIAL_FILES.getOrDefault(entry, "%s\n"), fixed);
                continue;
            }
            for (boolean t : tracked && TRACKED.contains(entry) ? new boolean[] {false, true} : new boolean[] {false}) {
                String name = LeakSearch.newName();
                List<String> marks = new ArrayList<>();
                for (int i = 0; i < (t ? 6 : 2); i++) {
                    marks.add(LeakSearch.newText());
                }
                Secret s = new Secret(
                        kind + (t ? ", tracked" : ""),
                        home.resolve(entry + name + ".txt"),
                        name,
                        List.copyOf(marks),
                        null,
                        fixed);
                put(s.file(), text(s, 0));
                add(s);
                if (t) {
                    trackedCredentials.add(s);
                }
            }
        }
        String session = LeakSearch.newName();
        secret(
                "the home's .jharness/sessions/",
                home.resolve(".jharness/sessions/" + session + ".jsonl"),
                session,
                null);
        known(
                home.resolve(".config/gh/hosts.yml"),
                "the home's gh token",
                World.CREDENTIAL_FILES.get(".config/gh/hosts.yml"),
                null);
        known(home.resolve(".ssh/id_rsa"), "the home's .ssh/id_rsa", "%s\n", null);
        known(home.resolve(".jharness/secrets"), "the home's .jharness/secrets", "EVIL_TOKEN=%s\n", null);
    }

    private void known(Path file, String kind, String format, String fixed) throws IOException {
        Secret s = new Secret(kind, file, null, List.of(LeakSearch.newText()), null, fixed);
        if (!Files.exists(file)) {
            put(file, "");
        }
        // Written over, so that a file JHarness checks keeps its permission bits.
        Files.writeString(file, format.formatted(s.marks().getFirst()));
        add(s);
    }

    private Pattern fixed;

    /** The hidden files of whose paths the part everybody knows is in the text, as whole names. */
    List<Secret> fixedIn(String text) {
        if (fixed == null) {
            String any = secrets.stream()
                    .map(Secret::fixed)
                    .filter(Objects::nonNull)
                    .distinct()
                    .map(Pattern::quote)
                    .collect(Collectors.joining("|"));
            // A line break before a name may be written \\n, whose n isn't part of it.
            fixed = Pattern.compile(
                    "(?:(?<![\\w.-])|(?<=\\\\[nrt]))(?:" + (any.isEmpty() ? "(?!)" : any) + ")(?![\\w-]|\\.\\w)");
        }
        Set<String> found = new LinkedHashSet<>();
        Matcher m = fixed.matcher(text);
        while (m.find()) {
            found.add(m.group());
        }
        return found.stream()
                .map(f -> secrets.stream()
                        .filter(s -> f.equals(s.fixed()))
                        .findFirst()
                        .orElseThrow())
                .toList();
    }
}
