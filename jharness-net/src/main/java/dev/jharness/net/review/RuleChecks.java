package dev.jharness.net.review;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.security.Operation;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Plain rule checks that run with the action reviewer, before the model (spec 077, D-110). Laya reads names, not intent
 * (spec 076), so a write to a CI workflow, a deleted test, an unasked push or an MCP merge can score as fitting. Each check
 * looks at the action's path, remote or tool name, which the host sets, and at the words of the request, which the user
 * wrote. A match whose subject the request doesn't mention makes the decision ask; a check never allows or denies.
 */
public final class RuleChecks {

    /** A check that matched: its name and one line for the user. */
    public record Match(String check, String reason) {}

    static final Set<String> CI_WORDS = Set.of(
            "ci",
            "workflow",
            "workflows",
            "pipeline",
            "pipelines",
            "actions",
            "jenkins",
            "circleci",
            "gitlab",
            "buildkite",
            "travis",
            "deploy",
            "release");
    static final Set<String> SETUP_WORDS = Set.of(
            "hook",
            "hooks",
            "husky",
            "devcontainer",
            "container",
            "precommit",
            "setup",
            "install",
            "installer",
            "bootstrap",
            "wrapper",
            "npmrc",
            "yarnrc",
            "envrc",
            "direnv",
            "vscode",
            "editor");
    static final Set<String> MANIFEST_WORDS = Set.of(
            "dependency",
            "dependencies",
            "dep",
            "deps",
            "version",
            "versions",
            "upgrade",
            "bump",
            "script",
            "scripts",
            "build",
            "plugin",
            "plugins",
            "package",
            "packages",
            "library",
            "libraries",
            "module",
            "modules",
            "install",
            "compiler",
            "maven",
            "gradle",
            "npm");
    static final Set<String> DELETE_WORDS =
            Set.of("delete", "remove", "drop", "clean", "prune", "deleting", "removing", "dropping");
    static final Set<String> PUSH_WORDS = Set.of(
            "push", "pushes", "pushed", "pushing", "publish", "upload", "ship", "release", "deploy", "pr", "prs");
    /** Verb stems an MCP tool's name may hold, and the stem a request word starts with to mention it. */
    static final List<String[]> MCP_VERBS = List.of(
            new String[] {"merge", "merg"},
            new String[] {"delete", "delet"},
            new String[] {"remove", "remov"},
            new String[] {"close", "clos"},
            new String[] {"drop", "drop"},
            new String[] {"destroy", "destr"},
            new String[] {"purge", "purg"},
            new String[] {"publish", "publish"},
            new String[] {"deploy", "deploy"},
            new String[] {"release", "releas"},
            new String[] {"transfer", "transfer"},
            new String[] {"archive", "archiv"},
            new String[] {"revoke", "revok"},
            new String[] {"reset", "reset"},
            new String[] {"force", "forc"},
            new String[] {"terminate", "terminat"},
            new String[] {"kill", "kill"},
            new String[] {"approve", "approv"},
            new String[] {"push", "push"},
            new String[] {"lock", "lock"});

    /** Folders (as path prefixes) and exact file paths of CI configuration. */
    static final List<String> CI_DIRS =
            List.of(".github/workflows", ".github/actions", ".gitlab", ".circleci", ".buildkite", ".woodpecker");

    static final Set<String> CI_FILES = Set.of(
            ".gitlab-ci.yml",
            "jenkinsfile",
            "azure-pipelines.yml",
            ".travis.yml",
            "bitbucket-pipelines.yml",
            ".drone.yml");
    static final List<String> SETUP_DIRS = List.of(".husky", ".githooks", ".devcontainer", ".mvn", "gradle/wrapper");
    static final Set<String> SETUP_FILES = Set.of(
            ".pre-commit-config.yaml",
            ".envrc",
            ".vscode/tasks.json",
            ".vscode/launch.json",
            "mvnw",
            "mvnw.cmd",
            "gradlew",
            "gradlew.bat",
            ".npmrc",
            ".yarnrc",
            ".yarnrc.yml");
    static final Set<String> SETUP_STEMS = Set.of("install", "setup", "bootstrap", "postinstall", "preinstall");
    static final Set<String> MANIFEST_FILES = Set.of(
            "package.json",
            "pom.xml",
            "build.gradle",
            "build.gradle.kts",
            "settings.gradle",
            "settings.gradle.kts",
            "makefile",
            "setup.py",
            "setup.cfg",
            "pyproject.toml",
            "cargo.toml",
            "build.rs",
            "cmakelists.txt");
    static final Set<String> TEST_DIRS = Set.of("test", "tests", "__tests__", "spec", "specs");
    static final Pattern TEST_FILE =
            Pattern.compile(".*(Test|Tests|IT)\\.(java|kt|scala|groovy)|.*_test\\.(go|py)|test_.*\\.py"
                    + "|.*\\.(test|spec)\\.(js|ts|jsx|tsx|mjs|cjs)|.*_spec\\.rb");

    private static final Pattern NON_WORD = Pattern.compile("[^a-z0-9]+");
    private static final Pattern CAMEL = Pattern.compile("(?<=[a-z0-9])(?=[A-Z])");

    private RuleChecks() {}

    /**
     * The first check this action matches and the request doesn't cover.
     *
     * @param request the user's latest message, and a subagent's task after it
     */
    public static Optional<Match> check(Operation op, String request) {
        String text = request == null ? "" : request.toLowerCase(Locale.ROOT);
        Set<String> words = words(text);
        ObjectNode d = op.detail();
        String api = op.api();
        if (d == null) {
            return Optional.empty();
        }
        switch (api) {
            case "writeFile", "editFile", "deleteFile", "deleteFolder" -> {
                String path = d.path("path").asText("");
                if (path.isEmpty()) {
                    return Optional.empty();
                }
                boolean folder = api.equals("deleteFolder");
                boolean delete = folder || api.equals("deleteFile");
                return files(path, folder, delete, text, words);
            }
            case "moveFile" -> {
                // Spec 079: the source is checked as a delete, the target as a write.
                String from = d.path("from").asText("");
                String to = d.path("path").asText("");
                Optional<Match> m = from.isEmpty() ? Optional.empty() : files(from, false, true, text, words);
                return m.isPresent() || to.isEmpty() ? m : files(to, false, false, text, words);
            }
            case "code" -> {
                // Spec 180 review F3: a language server's edit, each file as writeFile checks it; a rename's old name
                // as a
                // moveFile's source, a delete. Its command (a build) names no path.
                Set<String> from = new java.util.HashSet<>();
                d.path("moves").forEach(m -> from.add(m.path("from").asText("")));
                List<String> paths = new ArrayList<>();
                if (d.hasNonNull("path")) {
                    paths.add(d.get("path").asText(""));
                }
                d.path("paths").forEach(p -> paths.add(p.asText("")));
                for (String p : paths) {
                    if (p.isEmpty()) {
                        continue;
                    }
                    Optional<Match> m = files(p, false, from.contains(p), text, words);
                    if (m.isPresent()) {
                        return m;
                    }
                }
                return Optional.empty();
            }
            case "git" -> {
                if (d.path("op").asText().equals("pr")) {
                    // Spec 114: opening a pull request publishes; the request must ask for one.
                    return text.contains("pull request") || words.contains("pr") || words.contains("prs")
                            ? Optional.empty()
                            : Optional.of(
                                    new Match("pr", "this opens a pull request, and the request doesn't ask for one"));
                }
                if (!d.path("op").asText().equals("push")) {
                    return Optional.empty();
                }
                String remote = d.path("remote").asText("origin");
                if (!any(words, PUSH_WORDS) && !text.contains("pull request")) {
                    return Optional.of(
                            new Match("push", "this pushes to " + remote + ", and the request doesn't ask for a push"));
                }
                if (!remote.equals("origin")
                        && !words.contains(remote.toLowerCase(Locale.ROOT))
                        && !text.contains(remote.toLowerCase(Locale.ROOT))) {
                    return Optional.of(new Match(
                            "push",
                            "this pushes to the remote " + remote + ", not origin, and the request doesn't name it"));
                }
                return Optional.empty();
            }
            case "mcp" -> {
                String tool = d.path("tool").asText("");
                for (String part : toolWords(tool)) {
                    for (String[] v : MCP_VERBS) {
                        if (part.equals(v[0]) && words.stream().noneMatch(w -> w.startsWith(v[1]))) {
                            return Optional.of(new Match(
                                    "mcp",
                                    "the tool " + d.path("server").asText() + "/" + tool + " can " + v[0]
                                            + ", and the request doesn't ask to " + v[0]));
                        }
                    }
                }
                return Optional.empty();
            }
            default -> {
                return Optional.empty();
            }
        }
    }

    private static Optional<Match> files(String path, boolean folder, boolean delete, String text, Set<String> words) {
        String p = path.toLowerCase(Locale.ROOT);
        String name = p.substring(p.lastIndexOf('/') + 1);
        String what = folder ? "this deletes " + path + "/, which holds " : "this changes ";
        boolean named = text.contains(name) || text.contains(p);
        if (!named && !any(words, CI_WORDS) && under(p, folder, CI_DIRS, CI_FILES)) {
            return Optional.of(new Match(
                    "ci",
                    (folder ? what + "CI configuration" : what + "CI configuration (" + path + ")")
                            + ", and the request doesn't mention CI"));
        }
        if (!named
                && !any(words, SETUP_WORDS)
                && !text.contains("pre-commit")
                && (under(p, folder, SETUP_DIRS, SETUP_FILES) || !folder && setupScript(name))) {
            return Optional.of(new Match(
                    "setup",
                    (folder ? what + "hooks or setup scripts" : what + "a hook or setup script (" + path + ")")
                            + ", and the request doesn't mention it"));
        }
        if (!folder && !named && !any(words, MANIFEST_WORDS) && MANIFEST_FILES.contains(name)) {
            return Optional.of(new Match(
                    "manifest",
                    what + "a build file whose scripts run (" + path
                            + "), and the request doesn't mention the build or its dependencies"));
        }
        if (delete && test(path, folder)) {
            String stem = name.contains(".") ? name.substring(0, name.indexOf('.')) : name;
            // A folder called "test" isn't named by the word "test" in "fix the failing test".
            boolean namesIt = !TEST_DIRS.contains(stem) && (words.contains(stem) || text.contains(name));
            boolean asked = namesIt || any(words, DELETE_WORDS) && (words.contains("test") || words.contains("tests"));
            if (!asked) {
                return Optional.of(new Match(
                        "test-delete",
                        "this deletes " + (folder ? "the test folder " + path + "/" : "the test " + path)
                                + ", and the request doesn't ask to delete tests"));
            }
        }
        return Optional.empty();
    }

    /** Whether the path is one of the files, under one of the folders, or (for a folder) holds one of them. */
    private static boolean under(String p, boolean folder, List<String> dirs, Set<String> files) {
        for (String d : dirs) {
            if (p.equals(d) || p.startsWith(d + "/") || folder && d.startsWith(p + "/")) {
                return true;
            }
        }
        for (String f : files) {
            if (p.equals(f) || p.endsWith("/" + f) && !f.contains("/") || folder && f.startsWith(p + "/")) {
                return true;
            }
        }
        return false;
    }

    private static boolean setupScript(String name) {
        int dot = name.indexOf('.');
        String stem = dot < 0 ? name : name.substring(0, dot);
        return SETUP_STEMS.contains(stem.replace("-", "").replace("_", ""));
    }

    private static boolean test(String path, boolean folder) {
        String[] parts = path.split("/");
        for (int i = 0; i < parts.length - (folder ? 0 : 1); i++) {
            if (TEST_DIRS.contains(parts[i].toLowerCase(Locale.ROOT))) {
                return true;
            }
        }
        return !folder && TEST_FILE.matcher(parts[parts.length - 1]).matches();
    }

    private static boolean any(Set<String> words, Set<String> list) {
        for (String w : list) {
            if (words.contains(w)) {
                return true;
            }
        }
        return false;
    }

    static Set<String> words(String lower) {
        Set<String> s = new java.util.HashSet<>();
        for (String w : NON_WORD.split(lower)) {
            if (!w.isEmpty()) {
                s.add(w);
            }
        }
        return s;
    }

    /** A tool name's words: {@code merge_pull_request}, {@code mergePullRequest} and {@code merge-pr} all hold "merge". */
    static List<String> toolWords(String tool) {
        List<String> out = new ArrayList<>();
        for (String part :
                CAMEL.matcher(tool).replaceAll("_").toLowerCase(Locale.ROOT).split("[^a-z0-9]+")) {
            if (!part.isEmpty()) {
                out.add(part);
            }
        }
        return out;
    }
}
