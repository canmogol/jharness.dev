package dev.jharness.process;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.GitCredentials;
import dev.jharness.events.Json;
import dev.jharness.events.RealPath;
import dev.jharness.net.forge.BitbucketDataCenterForge;
import dev.jharness.net.forge.Forge;
import dev.jharness.net.forge.ForgeClient;
import dev.jharness.net.forge.ForgeRepo;
import dev.jharness.net.forge.Forges;
import dev.jharness.net.forge.GitHubForge;
import dev.jharness.net.forge.GitRemote;
import dev.jharness.net.forge.Proposal;
import dev.jharness.security.Operation;
import dev.jharness.security.Spelling;
import dev.jharness.security.Workspace;
import java.net.URI;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;

/**
 * Typed git operations (D-008, D-039, D-055). Requests are JSON objects such as
 * {@code {"op":"diff","staged":true,"paths":["src"]}}; free-form arguments are never accepted.
 * {@code fetch}, {@code pull}, {@code push} and {@code clone} reach HTTPS remotes through the egress
 * proxy only (spec 017); the rest never touch the network.
 */
public final class GitOperations {

    /**
     * Spec 177 (D-213): git sees the deny-listed workspace files that every other child has hidden. It runs no repository
     * program (the prefix below), and hiding a tracked {@code .env.example} would show it as changed and commit it empty.
     */
    static final ChildSandbox.Grants LOCAL = ChildSandbox.Grants.NONE.withReads(ChildSandbox.Reads.DENIED_FILES);

    /**
     * Settings that change what git prints, each set to git's own default: colors and columns that would stick to a name,
     * text nobody asked for (a verbose commit prints a diff), prefixes, orders and shapes. What the agent gets, and what
     * {@link GitOutputFilter} reads, then doesn't depend on the user's or the repository's configuration. A setting that
     * chooses what is listed, such as status.showUntrackedFiles, stays the user's.
     */
    private static final List<String> PRINTED = List.of(
            "color.ui=false",
            "color.status=false",
            "color.diff=false",
            "color.branch=false",
            "color.advice=false",
            "color.push=false",
            "color.remote=false",
            "color.transport=false",
            "column.ui=never",
            "column.status=never",
            "commit.verbose=0",
            "status.displayCommentPrefix=false",
            "status.submoduleSummary=false",
            "status.showStash=false",
            "status.short=false",
            "status.branch=false",
            "status.relativePaths=true",
            "status.renames=true",
            "status.aheadBehind=true",
            "core.quotePath=true",
            "core.abbrev=auto",
            "diff.noprefix=false",
            "diff.mnemonicPrefix=false",
            "diff.srcPrefix=a/",
            "diff.dstPrefix=b/",
            "diff.relative=false",
            "diff.orderFile=/dev/null",
            "diff.renames=true",
            "diff.context=3",
            "diff.interHunkContext=0",
            "diff.colorMoved=no",
            "diff.statGraphWidth=0",
            "diff.statNameWidth=0",
            "diff.algorithm=default",
            "diff.indentHeuristic=true",
            "diff.suppressBlankEmpty=false",
            "diff.submodule=short",
            "log.date=default",
            "log.decorate=false",
            "log.abbrevCommit=false",
            "log.showRoot=true",
            "log.follow=false",
            "log.diffMerges=separate",
            "i18n.logOutputEncoding=UTF-8",
            "fetch.output=full");

    /**
     * Prefix on every call: no hooks, no fsmonitor, no transports, no pager, no signing or signature
     * checks (they run {@code gpg.program}), no submodule recursion, no background maintenance,
     * literal pathspecs (spec 015).
     */
    static final List<String> HARDENING = concat(
            PRINTED.stream().flatMap(c -> java.util.stream.Stream.of("-c", c)).toList(),
            List.of(
                    "-c",
                    "core.hooksPath=/dev/null",
                    "-c",
                    "core.fsmonitor=false",
                    "-c",
                    "protocol.allow=never",
                    "-c",
                    "protocol.ext.allow=never",
                    "-c",
                    "core.pager=cat",
                    "-c",
                    "credential.helper=",
                    "-c",
                    "commit.gpgSign=false",
                    "-c",
                    "tag.gpgSign=false",
                    "-c",
                    "log.showSignature=false",
                    // Spec 193: a fast-forward merge (pull, switch with update) that verifies signatures runs
                    // gpg.program; so would a signed push that the server asks for.
                    "-c",
                    "merge.verifySignatures=false",
                    "-c",
                    "push.gpgSign=false",
                    // A repository can still ask for a signature check (branch.<name>.mergeOptions, a format
                    // with %G, branch.sort=signature); an empty program name makes git run nothing for it.
                    "-c",
                    "gpg.program=",
                    "-c",
                    "gpg.ssh.program=",
                    "-c",
                    "gpg.x509.program=",
                    "-c",
                    "submodule.recurse=false",
                    "-c",
                    "gc.auto=0",
                    "-c",
                    "maintenance.auto=false",
                    "--no-pager",
                    "--literal-pathspecs"));

    /**
     * Spec 216: the prefix without {@code --literal-pathspecs}, for a call that leaves hidden paths out with
     * {@code :(exclude)} pathspecs; every path of the request then gets {@code :(literal)} ({@link GitOutputFilter}).
     */
    static final List<String> HARDENING_MAGIC =
            HARDENING.stream().filter(a -> !a.equals("--literal-pathspecs")).toList();

    private static final List<String> STATUS =
            List.of("status", "--porcelain=v1", "--branch", "--ignore-submodules=all");

    /** Spec 216: ops whose output can name or show files, which the file policy filters ({@link #run(ObjectNode, Predicate)}). */
    static final Set<String> FILTERED = Set.of("status", "diff", "show");

    /**
     * Spec 216: a stat as wide as any name, so git never shortens one to {@code .../tail}, which no
     * deny glob would match (without a terminal git fits a stat into 80 columns).
     */
    static final String STAT = "--stat=4096,4096";

    static final Map<String, String> ENV = Map.of(
            "GIT_CONFIG_NOSYSTEM", "1",
            "GIT_TERMINAL_PROMPT", "0",
            "GIT_OPTIONAL_LOCKS", "0");

    /**
     * Spec 227: git overwrites an ignored file without a word when the commit it moves to tracks one of that name; with this
     * it refuses, as it does for any other file that isn't committed.
     */
    static final String KEEP_IGNORED = "--no-overwrite-ignore";

    private static final Map<String, Set<String>> FIELDS = Map.ofEntries(
            Map.entry("status", Set.of("paths")),
            Map.entry("diff", Set.of("staged", "stat", "rev", "paths")),
            Map.entry("log", Set.of("max", "oneline", "rev", "paths")),
            Map.entry("show", Set.of("rev", "stat")),
            Map.entry("branch", Set.<String>of()),
            Map.entry("add", Set.of("paths")),
            Map.entry("commit", Set.of("message")),
            Map.entry("restore", Set.of("staged", "paths")),
            Map.entry("fetch", Set.of("remote", "ref", "prune")),
            Map.entry("pull", Set.of("remote", "ref")),
            Map.entry("push", Set.of("remote", "ref", "setUpstream")),
            Map.entry("clone", Set.of("url", "dir")),
            Map.entry("switch", Set.of("branch", "create", "update")),
            Map.entry("pr", Set.of("title", "body", "base", "head", "draft", "remote")),
            Map.entry("prList", Set.of("remote", "max")),
            Map.entry("prView", Set.of("remote", "number")));

    /** Spec 200: ops that read a pull request through the host's API, not git. */
    static final Set<String> PULL_READS = Set.of("prList", "prView");
    /** Spec 200: {@code prList}'s default {@code max}. */
    static final int LIST_DEFAULT = 20;

    private static final Set<String> WRITES =
            Set.of("add", "commit", "restore", "pull", "push", "clone", "switch", "pr");

    /** Spec 114: the host whose {@code git.credentials} token opens pull requests, and the API it is sent to. */
    public static final String GITHUB = "github.com";

    static final int TITLE_MAX = 256;
    static final int BODY_MAX = 65_536;

    /** Operations that reach a remote (spec 017). */
    static final Set<String> NETWORK_OPS = Set.of("fetch", "pull", "push", "clone");

    /**
     * Added for network operations (AC-03): HTTPS is the only transport, redirects are off (a token
     * must not follow one to another host), and no cookie file is read.
     */
    static final List<String> NETWORK = List.of(
            "-c", "protocol.https.allow=always",
            "-c", "protocol.http.allow=never",
            "-c", "protocol.file.allow=never",
            "-c", "protocol.git.allow=never",
            "-c", "protocol.ssh.allow=never",
            "-c", "protocol.ext.allow=never",
            "-c", "http.followRedirects=false",
            "-c", "http.cookieFile=");

    /**
     * Repository config keys that make git run a program, ask for secrets or change transports (AC-04). Spec 193: fetch
     * negotiation runs {@code core.alternateRefsCommand} for each alternate object store, which the repository can list
     * itself; {@code core.gitProxy} and a remote's {@code vcs} helper start programs too. Keys from an included file show
     * with the scope of the file that includes it, so {@code --show-scope} finds them as well.
     */
    static final String RISKY_KEYS =
            "^(filter|credential|protocol)\\.|^core\\.(askpass|sshcommand|alternaterefscommand|gitproxy)$"
                    + "|^http\\..*cookiefile$|^remote\\..*\\.(uploadpack|receivepack|vcs)$";

    private static final String REMOTE = "[A-Za-z0-9][A-Za-z0-9._-]{0,99}";
    /** Branch or tag names for fetch, pull and push: no refspecs, no '+', no ':'. */
    private static final String REF = "[A-Za-z0-9_][A-Za-z0-9_./-]{0,199}";

    private static final String DIR = "[A-Za-z0-9_][A-Za-z0-9._-]{0,99}";

    /** Revisions: names, hashes and the usual suffixes; never starting with '-'. */
    private static final String REV = "[A-Za-z0-9_][A-Za-z0-9_./~^@{}:-]{0,199}";

    private final ProcessRunner runner;
    private final Executable git;
    private final Workspace workspace;
    private final Duration timeout;
    private final Duration max;
    private final boolean offline;
    private final Map<String, String> tokens;
    /** Spec 134: the parsed {@code git.credentials} keys, each with its token. */
    private final Map<GitCredentials.Key, String> byKey;
    /** Spec 134: each key's secret name, for messages; never a token. */
    private final Map<String, String> secretNames;

    private final List<Map.Entry<String, String>> extraConfig;
    /** Spec 172: which pull request adapter serves a remote's host. */
    private final Forges forges;
    /** Whether two paths are one file or folder on this disk. */
    private final java.util.function.BiPredicate<Path, Path> samePlace;

    public GitOperations(ProcessRunner runner, Executable git, Workspace workspace, Duration timeout) {
        this(runner, git, workspace, timeout, Duration.ofMinutes(10));
    }

    /** @param max the most {@code timeoutMs} may ask for (D-028) */
    public GitOperations(ProcessRunner runner, Executable git, Workspace workspace, Duration timeout, Duration max) {
        this(runner, git, workspace, timeout, max, false, Map.of());
    }

    /**
     * @param offline refuse network operations at once (D-033, D-055)
     * @param tokens key ({@code HOST}, {@code HOST/OWNER} or {@code HOST/OWNER/REPO}) to token, from the user's {@code git.credentials} (AC-06)
     */
    public GitOperations(
            ProcessRunner runner,
            Executable git,
            Workspace workspace,
            Duration timeout,
            Duration max,
            boolean offline,
            Map<String, String> tokens) {
        this(runner, git, workspace, timeout, max, offline, tokens, List.of());
    }

    /**
     * @param extraConfig more {@code GIT_CONFIG_*} entries for network operations. Only tests and the
     *     smoke binary pass any (a CA file for their local HTTPS server); sessions never do
     */
    public GitOperations(
            ProcessRunner runner,
            Executable git,
            Workspace workspace,
            Duration timeout,
            Duration max,
            boolean offline,
            Map<String, String> tokens,
            List<Map.Entry<String, String>> extraConfig) {
        this(runner, git, workspace, timeout, max, offline, tokens, extraConfig, Map.of());
    }

    /**
     * @param tokens {@code git.credentials} key ({@code HOST}, {@code HOST/OWNER} or {@code HOST/OWNER/REPO}, spec 134) to token
     * @param secretNames each key's secret name, named in messages that say how to fix a missing or refused token
     */
    public GitOperations(
            ProcessRunner runner,
            Executable git,
            Workspace workspace,
            Duration timeout,
            Duration max,
            boolean offline,
            Map<String, String> tokens,
            List<Map.Entry<String, String>> extraConfig,
            Map<String, String> secretNames) {
        this(runner, git, workspace, timeout, max, offline, tokens, extraConfig, secretNames, Forges.builtIn());
    }

    /** @param forges spec 172: the built-in git hosts and the user's {@code git.hosts}, for pull requests */
    public GitOperations(
            ProcessRunner runner,
            Executable git,
            Workspace workspace,
            Duration timeout,
            Duration max,
            boolean offline,
            Map<String, String> tokens,
            List<Map.Entry<String, String>> extraConfig,
            Map<String, String> secretNames,
            Forges forges) {
        this.forges = forges;
        this.offline = offline;
        this.tokens = Map.copyOf(tokens);
        Map<GitCredentials.Key, String> keys = new java.util.LinkedHashMap<>();
        tokens.forEach((k, v) -> keys.put(GitCredentials.Key.parse(k), v));
        this.byKey = Map.copyOf(keys);
        Map<String, String> names = new java.util.HashMap<>();
        secretNames.forEach((k, v) -> names.put(GitCredentials.Key.parse(k).text(), v));
        this.secretNames = Map.copyOf(names);
        this.extraConfig = List.copyOf(extraConfig);
        if (!git.name().equals("git")) {
            throw new IllegalArgumentException("not git: " + git);
        }
        this.runner = runner;
        this.git = git;
        this.workspace = workspace;
        this.timeout = timeout;
        this.max = max;
        this.samePlace = OtherSpellings::samePlace;
    }

    /** The most time each lookup gets that says what a stopped call left: the user waits for the turn to end. */
    private static final Duration AFTER_A_STOP = Duration.ofSeconds(2);

    /** The same, whose own lookups have only the time they may take after a stop. */
    private GitOperations inAHurry() {
        Duration t = checkTime().compareTo(AFTER_A_STOP) < 0 ? checkTime() : AFTER_A_STOP;
        return new GitOperations(this, samePlace, t);
    }

    private GitOperations(GitOperations o, java.util.function.BiPredicate<Path, Path> samePlace) {
        this(o, samePlace, o.timeout);
    }

    private GitOperations(GitOperations o, java.util.function.BiPredicate<Path, Path> samePlace, Duration timeout) {
        this.runner = o.runner;
        this.git = o.git;
        this.workspace = o.workspace;
        this.timeout = timeout;
        this.max = o.max;
        this.offline = o.offline;
        this.tokens = o.tokens;
        this.byKey = o.byKey;
        this.secretNames = o.secretNames;
        this.extraConfig = o.extraConfig;
        this.forges = o.forges;
        this.samePlace = samePlace;
    }

    /** The same, on a disk that takes other names for one: for tests on a disk that tells them apart. */
    GitOperations withSamePlace(java.util.function.BiPredicate<Path, Path> same) {
        return new GitOperations(this, same);
    }

    public static Set<String> operations() {
        return FIELDS.keySet();
    }

    /** The permission kind of a request, checked before {@link #run}. */
    public static Operation.Kind kind(ObjectNode req) {
        return WRITES.contains(op(req)) ? Operation.Kind.GIT_WRITE : Operation.Kind.GIT_READ;
    }

    static String op(ObjectNode req) {
        JsonNode op = req.get("op");
        if (op == null || !op.isTextual() || !FIELDS.containsKey(op.asText())) {
            throw new OperationException(
                    "git op must be one of " + String.join(", ", new java.util.TreeSet<>(FIELDS.keySet())));
        }
        return op.asText();
    }

    /** The argv after the hardening prefix, validated. Exposed for tests. */
    List<String> args(ObjectNode req) {
        String op = op(req);
        for (Iterator<String> it = req.fieldNames(); it.hasNext(); ) {
            String f = it.next();
            if (!f.equals("op")
                    && !f.equals(CallTimeout.FIELD)
                    && !FIELDS.get(op).contains(f)) {
                List<String> takes = new ArrayList<>(new java.util.TreeSet<>(FIELDS.get(op)));
                takes.add(CallTimeout.FIELD);
                throw new OperationException(
                        "git " + op + " does not take \"" + f + "\" (takes: " + String.join(", ", takes) + ")");
            }
        }
        List<String> a = new ArrayList<>();
        switch (op) {
            case "status" -> {
                a.addAll(STATUS);
                paths(a, req, false);
            }
            case "diff" -> {
                // Spec 216: --submodule=short, so a user's diff.submodule=diff can't print a submodule's
                // own files.
                a.addAll(List.of(
                        "diff",
                        "--no-color",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--ignore-submodules=all",
                        "--submodule=short"));
                if (bool(req, "staged")) {
                    a.add("--staged");
                }
                if (bool(req, "stat")) {
                    a.add(STAT);
                }
                rev(a, req, false);
                paths(a, req, false);
            }
            case "log" -> {
                int max = req.has("max") ? req.get("max").asInt(-1) : 20;
                if (max < 1 || max > 1000) {
                    throw new OperationException("git log max must be 1 to 1000");
                }
                a.addAll(List.of("log", "--no-color", "--no-ext-diff", "--no-textconv", "-n", Integer.toString(max)));
                // A built-in format, so the repository's format.pretty can't ask for signatures.
                a.addAll(
                        bool(req, "oneline")
                                ? List.of("--format=oneline", "--abbrev-commit")
                                : List.of("--format=medium"));
                rev(a, req, false);
                paths(a, req, false);
            }
            case "show" -> {
                // Spec 216: no submodule's inner diff, whatever diff.submodule says.
                a.addAll(List.of(
                        "show",
                        "--no-color",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--ignore-submodules=all",
                        "--submodule=short",
                        // A merge's combined diff, whatever log.diffMerges says.
                        "--diff-merges=dense-combined",
                        "--format=medium"));
                if (bool(req, "stat")) {
                    a.add(STAT);
                }
                rev(a, req, true);
            }
            // for-each-ref reads no branch.sort or format from config, on any git; the format has no
            // signature
            // atom. A detached HEAD is a separate call (branchList).
            case "branch" -> a.addAll(BRANCH_LIST);
            case "add" -> {
                a.add("add");
                paths(a, req, true);
            }
            case "commit" -> {
                JsonNode m = req.get("message");
                if (m == null || !m.isTextual() || m.asText().isBlank()) {
                    throw new OperationException("git commit needs a non-empty \"message\"");
                }
                if (m.asText().indexOf('\0') >= 0) {
                    throw new OperationException("commit message contains a NUL character");
                }
                // One argv element: the message can never be read as an option.
                a.addAll(List.of("commit", "--no-verify", "--message=" + m.asText()));
            }
            case "restore" -> {
                a.add("restore");
                boolean staged = bool(req, "staged");
                if (staged) {
                    a.add("--staged");
                }
                paths(a, req, true);
            }
            case "fetch" -> {
                a.addAll(List.of("fetch", "--no-recurse-submodules"));
                if (bool(req, "prune")) {
                    a.add("--prune");
                }
                a.add(remote(req));
                ref(a, req);
            }
            case "pull" -> {
                a.addAll(List.of(
                        "pull",
                        "--ff-only",
                        "--no-verify-signatures",
                        "--no-rebase",
                        "--no-recurse-submodules",
                        "--no-edit",
                        remote(req)));
                ref(a, req);
            }
            case "push" -> {
                a.addAll(List.of("push", "--no-verify"));
                if (bool(req, "setUpstream")) {
                    a.add("--set-upstream");
                }
                a.add(remote(req));
                ref(a, req);
            }
            case "clone" -> {
                URI u = cloneUrl(req);
                a.addAll(List.of("clone", "--no-recurse-submodules", "--", u.toString(), cloneDir(req, u)));
            }
            case "switch" -> {
                // Spec 114: git switch has no "--" before a branch name; branch() refuses a leading '-'.
                a.add("switch");
                a.add(KEEP_IGNORED);
                boolean create = bool(req, "create");
                boolean update = bool(req, "update");
                if (create && update) {
                    throw new OperationException(
                            "\"update\" fast-forwards an existing branch to its upstream; it can't be used with \"create\"");
                }
                if (create) {
                    a.add("-c");
                }
                a.add(branch(req, "branch", true));
            }
            case "pr" -> {
                // Spec 114: runs through GitHub, not git; the fields are checked here.
                text(req, "title", TITLE_MAX, true);
                text(req, "body", BODY_MAX, false);
                branch(req, "base", true);
                branch(req, "head", false);
                bool(req, "draft");
                remote(req);
            }
            case "prList" -> {
                listMax(req);
                remote(req);
            }
            case "prView" -> {
                number(req);
                remote(req);
            }
            default -> throw new AssertionError(op);
        }
        return a;
    }

    /** Spec 200: {@code prList}'s {@code max}, a whole number from 1 to 50 (default 20). */
    static int listMax(ObjectNode req) {
        JsonNode m = req.get("max");
        if (m == null) {
            return LIST_DEFAULT;
        }
        if (!m.isIntegralNumber() || !m.canConvertToInt() || m.asInt() < 1 || m.asInt() > ForgeClient.MAX_LIST) {
            throw new OperationException("git prList max must be a whole number from 1 to " + ForgeClient.MAX_LIST);
        }
        return m.asInt();
    }

    /** Spec 200: {@code prView}'s {@code number}, a whole number from 1. */
    static int number(ObjectNode req) {
        JsonNode n = req.get("number");
        if (n == null) {
            throw new OperationException("git prView needs \"number\", the pull request's number such as 12");
        }
        if (!n.isIntegralNumber() || !n.canConvertToInt() || n.asInt() < 1) {
            throw new OperationException("git prView number must be a whole number from 1");
        }
        return n.asInt();
    }

    /** Spec 200: the repository a {@code prList} or {@code prView} reads, and its op's {@code max} or {@code number}. */
    public record PullTarget(String op, Forge forge, ForgeRepo where, int max, int number) {

        /** The repository as the summary names it: with its host unless the host is built in. */
        public String shown() {
            return forge.builtInHosts().contains(where.host())
                    ? where.fullName()
                    : where.host() + "/" + where.fullName();
        }
    }

    /**
     * Spec 200: checks a {@code prList} or {@code prView} request and finds its repository from the remote's push URL, as
     * {@link #pullRequest} does. No token is needed: without one the read goes without it.
     */
    public PullTarget pullTarget(ObjectNode req, Predicate<String> hidden) {
        return telling(hidden, () -> pullTarget0(req));
    }

    private PullTarget pullTarget0(ObjectNode req) {
        String op = op(req);
        if (!PULL_READS.contains(op)) {
            throw new IllegalArgumentException("not a pull request read");
        }
        args(req);
        refuseOffline(op);
        Duration t = CallTimeout.of(req, timeout, max);
        String remote = remote(req);
        String raw = pullRequestUrl(remote, t);
        Forges.Found found;
        try {
            found = forges.find(GitRemote.parse(raw));
        } catch (IllegalArgumentException e) {
            throw new RemoteAt(remote, raw, e.getMessage());
        }
        return new PullTarget(
                op,
                found.forge(),
                found.repo(),
                op.equals("prList") ? listMax(req) : 0,
                op.equals("prView") ? number(req) : 0);
    }

    /** Spec 200: whether the op reads pull requests through the host's API. */
    public static boolean pullRead(ObjectNode req) {
        return PULL_READS.contains(op(req));
    }

    /** Spec 114: a branch name such as {@code docs-move} or {@code feature/x}; never an option or a refspec. */
    static String branch(ObjectNode req, String field, boolean required) {
        JsonNode r = req.get(field);
        if (r == null) {
            if (required) {
                throw new OperationException("git " + op(req) + " needs \"" + field + "\", a branch name such as main");
            }
            return null;
        }
        String v = r.isTextual() ? r.asText() : "";
        if (!v.matches(REF)
                || v.contains("..")
                || v.endsWith("/")
                || v.endsWith(".")
                || v.endsWith(".lock")
                || v.contains("//")
                || v.contains("@{")) {
            throw new OperationException("\"" + field + "\" must be a branch name such as main or feature/x");
        }
        return v;
    }

    private static String text(ObjectNode req, String field, int max, boolean required) {
        JsonNode t = req.get(field);
        if (t == null) {
            if (required) {
                throw new OperationException("git " + op(req) + " needs a non-empty \"" + field + "\"");
            }
            return null;
        }
        if (!t.isTextual()
                || required && t.asText().isBlank()
                || t.asText().length() > max
                || t.asText().indexOf('\0') >= 0) {
            throw new OperationException("\"" + field + "\" must be text of at most " + max + " characters");
        }
        return t.asText();
    }

    /**
     * Spec 114: a pull request to open, checked, with the repository from the remote's push URL. Spec 172: {@code forge} is
     * the adapter for the remote's host and {@code where} the repository on it; {@code owner} is everything before the
     * repository's name (a GitLab group and its subgroups).
     */
    public record PullRequest(
            String owner,
            String repo,
            String title,
            String body,
            String base,
            String head,
            boolean draft,
            Forge forge,
            ForgeRepo where) {

        /** A pull request on github.com. */
        public PullRequest(
                String owner, String repo, String title, String body, String base, String head, boolean draft) {
            this(
                    owner,
                    repo,
                    title,
                    body,
                    base,
                    head,
                    draft,
                    GitHubForge.INSTANCE,
                    new ForgeRepo(GITHUB, List.of(owner, repo)));
        }

        public String repository() {
            return owner + "/" + repo;
        }

        /** The checked request, for the adapter. */
        public Proposal proposal() {
            return new Proposal(title, body, base, head, draft);
        }

        /** The repository as the approval prompt names it: with its host unless the host is built in. */
        public String shown() {
            return forge.builtInHosts().contains(where.host()) ? repository() : where.host() + "/" + repository();
        }
    }

    /**
     * Spec 114: checks a {@code pr} request and finds its repository and head branch. Spec 172: the remote's push URL is
     * https, ssh or scp-like, on a host {@link Forges} knows; the head defaults to the current branch.
     */
    public PullRequest pullRequest(ObjectNode req, Predicate<String> hidden) {
        return telling(hidden, () -> pullRequest0(req));
    }

    private PullRequest pullRequest0(ObjectNode req) {
        if (!op(req).equals("pr")) {
            throw new IllegalArgumentException("not a pr request");
        }
        args(req);
        refuseOffline("pr");
        Duration t = CallTimeout.of(req, timeout, max);
        String remote = remote(req);
        String raw = pullRequestUrl(remote, t);
        Forges.Found found;
        try {
            found = forges.find(GitRemote.parse(raw));
        } catch (IllegalArgumentException e) {
            throw new RemoteAt(remote, raw, e.getMessage());
        }
        Forge forge = found.forge();
        ForgeRepo where = found.repo();
        if (bool(req, "draft") && !forge.drafts()) {
            throw new OperationException(forge.noDrafts());
        }
        // Spec 134: the token for this repository (HOST/OWNER/REPO, then HOST/OWNER, then HOST); none means a message
        // that says how.
        // Spec 172: always the git host's key, whatever host the adapter's API is on.
        GitCredentials.Target target = where.target();
        if (GitCredentials.best(byKey, target) == null) {
            throw new OperationException(setup(
                    "opening a " + forge.noun() + " on " + where.fullName() + " needs a " + forge.product() + " token",
                    target,
                    forge.tokenNeeds(),
                    true));
        }
        String head = branch(req, "head", false);
        if (head == null) {
            ProcessResult r = local(concat(HARDENING, List.of("rev-parse", "--abbrev-ref", "HEAD")), t, env());
            head = inTime(r, "looking up the current branch").full().strip();
            if (r.exitCode() != 0 || head.equals("HEAD") || !head.matches(REF)) {
                throw new OperationException(
                        "no current branch to open a pull request from; pass \"head\" or switch to a branch");
            }
        }
        String base = branch(req, "base", true);
        if (head.equals(base)) {
            throw new OperationException(
                    "\"head\" and \"base\" are both " + base + "; push the work to another branch first");
        }
        return new PullRequest(
                where.namespace(),
                where.name(),
                text(req, "title", TITLE_MAX, true),
                text(req, "body", BODY_MAX, false),
                base,
                head,
                bool(req, "draft"),
                forge,
                where);
    }

    /**
     * Spec 172: the push URL a pull request's repository comes from. An https remote is checked as for push; an ssh or
     * scp-like one is read too, as no git runs over it here: only the host and path are used.
     */
    private String pullRequestUrl(String remote, Duration t) {
        List<String> argv = new ArrayList<>(HARDENING);
        argv.addAll(List.of("remote", "get-url", "--push", remote));
        ProcessResult r = inTime(local(argv, t, env()), "looking up the remote \"" + remote + "\"");
        if (r.exitCode() != 0) {
            throw new GitSaid("no remote named \"" + remote + "\" (", r, ")");
        }
        String url = r.full().strip();
        return url.regionMatches(true, 0, "https://", 0, 8) ? remoteUrl(remote, true, t) : url;
    }

    /** The time a request may take: its {@code timeoutMs}, within the limit, or the default. */
    public Duration timeout(ObjectNode req) {
        return CallTimeout.of(req, timeout, max);
    }

    /**
     * Spec 114: switching to a branch whose {@code .jharness/} differs from the current commit's would change project
     * configuration, which the agent can't change (D-041); the user switches then.
     */
    private void refuseConfigChange(
            String rev, String doing, String verb, Map<String, String> env, Predicate<String> hidden) {
        String no = refusal(rev, doing, verb, env, hidden);
        if (no != null) {
            throw new OperationException(no);
        }
    }

    /**
     * Why the agent can't move the workspace to {@code rev}: it changes project configuration, or puts something in the
     * place of a repository nested in this one or of what that holds, or of what this disk takes for the same name. Null when
     * it may; a check that gets no answer throws.
     */
    private String refusal(String rev, String doing, String verb, Map<String, String> env, Predicate<String> hidden) {
        String changed = configChange(rev, env, hidden);
        if (changed != null) {
            return configMessage(doing, changed, verb);
        }
        String nested = replacedRepository(rev, env);
        if (nested != null) {
            boolean hides = hidesFromTop(nested, topFolder(env), hidden);
            return doing + " would put files in the place of "
                    + (hides ? "a folder " + GitWorkFiles.HIDDEN : nested + "/")
                    + ", a repository of its own, or of what it holds, which git may delete"
                    + " and /undo can't bring back; ask the user to " + verb;
        }
        OtherSpellings.Lost lost = lostToAnotherSpelling(rev, env);
        if (lost == null) {
            return null;
        }
        Path top = topFolder(env);
        String named = shownFromTop(lost.entry(), top, hidden);
        return doing + " would put " + shownFromTop(lost.by(), top, hidden) + " in the place of "
                + shownFromTop(lost.place(), top, hidden) + ", which is the same name on this disk, and "
                + (lost.project()
                        ? "delete " + named + ", JHarness project configuration, which the agent can't change"
                        : "lose the uncommitted changes in " + named)
                + "; ask the user to " + verb;
    }

    /** A path from the repository's top as a message may name it. */
    private String shownFromTop(String path, Path top, Predicate<String> hidden) {
        return hidesFromTop(path, top, hidden) ? HIDDEN_FILE : path;
    }

    private static final String HIDDEN_FILE = "a file " + GitWorkFiles.HIDDEN;

    private boolean hidesFromTop(String path, Path top, Predicate<String> hidden) {
        if (hidden == null) {
            return false;
        }
        Path p;
        try {
            p = RealPath.orAbsolute(top).resolve(path);
        } catch (java.io.UncheckedIOException e) {
            p = top.resolve(path);
        }
        return hidden.test(p.startsWith(workspace.root()) ? workspace.relative(p) : p.toString());
    }

    /**
     * What git would lose on a disk that takes two spellings for one name, because {@code rev} adds the other: a
     * {@code .jharness} or uncommitted changes. git compares what it replaces with the index by its own rules, and goes on
     * where a folder's files are only known there under the other name. Null when nothing is lost.
     */
    private OtherSpellings.Lost lostToAnotherSpelling(String rev, Map<String, String> env) {
        OtherSpellings names = new OtherSpellings();
        eachName(env, names::added, addedBy(rev));
        if (names.isEmpty()) {
            return null;
        }
        eachName(env, names::entry, "ls-files", "-v", "-z", "--full-name", "--", ":/");
        if (!names.meets()) {
            return null;
        }
        List<String> changed = new ArrayList<>(filterOverrides(repoFilters(local(FILTER_QUERY, checkTime(), env))));
        changed.addAll(List.of(
                "diff",
                "--name-only",
                "-z",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "--ignore-submodules=all",
                headOrEmpty(env),
                "--"));
        eachName(env, names::changed, changed.toArray(String[]::new));
        if (names.tooMany()) {
            throw new OperationException("too many files (over " + OtherSpellings.MAX
                    + ") would meet another spelling of their name to check that none is lost; ask the user to do it");
        }
        if (names.nothingAtRisk()) {
            return null;
        }
        eachName(env, names::replacing, addedBy(rev));
        return names.lost(topFolder(env), samePlace);
    }

    /** Lists the names that {@code rev} has and the index doesn't, or has as something else, from the repository's top. */
    private static String[] addedBy(String rev) {
        return new String[] {
            "diff",
            "--cached",
            "-R",
            "--name-only",
            "-z",
            "--diff-filter=AT",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=none",
            rev,
            "--"
        };
    }

    /**
     * The time each of JHarness's own checks may take. Not the call's {@code timeoutMs}: the agent chooses that one, and a
     * check it could cut short would say nothing.
     */
    private Duration checkTime() {
        return timeout.compareTo(max) > 0 ? max : timeout;
    }

    /** The result of a check, which counts only when git finished it: anything else refuses the call. */
    private static ProcessResult answered(ProcessResult r) {
        if (r.timedOut() || r.exitCode() != 0) {
            throw r.timedOut() ? unchecked("git ran out of time") : new GitSaid(UNCHECKED, r, "");
        }
        return r;
    }

    private static ProcessRunner.Separate answered(ProcessRunner.Separate r) {
        if (r.timedOut() || r.exitCode() != 0) {
            throw r.timedOut()
                    ? unchecked("git ran out of time")
                    : new GitSaid(UNCHECKED, r.exitCode(), r.stderr(), false, "");
        }
        return r;
    }

    private static final String UNCHECKED =
            "JHarness couldn't check that .jharness/ stays as it is, so it didn't go on: ";

    /** @param why in JHarness's own words; git's go through {@link GitSaid} */
    private static OperationException unchecked(String why) {
        return new OperationException(UNCHECKED + why);
    }

    /**
     * A refusal that repeats git's words, which may name any file. They aren't in its message until {@link #telling} has
     * taken those out that name a hidden one, so a refusal that doesn't pass there is without them.
     */
    private static final class GitSaid extends OperationException {
        private static final long serialVersionUID = 1L;

        private final String before;
        private final int exitCode;
        private final String words;
        private final boolean cutStart;
        private final String after;

        /** @param cutStart whether the words start inside a line */
        GitSaid(String before, int exitCode, String words, boolean cutStart, String after) {
            super(before + ended(exitCode) + after);
            this.before = before;
            this.exitCode = exitCode;
            this.words = words;
            this.cutStart = cutStart;
            this.after = after;
        }

        GitSaid(String before, ProcessResult r, String after) {
            this(before, r.exitCode(), r.output(), r.truncated(), after);
        }

        private static String ended(int exitCode) {
            return "git ended with exit code " + exitCode;
        }

        GitSaid and(String more) {
            return new GitSaid(before, exitCode, words, cutStart, after + more);
        }

        OperationException shown(GitOutputFilter filter) {
            String said = filter.message(words, cutStart).strip();
            String git = said.isEmpty()
                    ? ended(exitCode)
                    : GitOutputFilter.saysNothing(said) ? ended(exitCode) + ": " + said : said;
            return new OperationException(before + git + after);
        }
    }

    /**
     * A refusal because of a remote's address, which can be a folder of the user's. It isn't in its message until
     * {@link #telling} has found that it names no hidden one.
     */
    private static final class RemoteAt extends OperationException {
        private static final long serialVersionUID = 1L;

        private final String before;
        private final String url;
        private final String after;

        RemoteAt(String remote, String url, String after) {
            super("remote \"" + remote + "\" can't be used here; " + after);
            this.before = "remote \"" + remote + "\" is ";
            this.url = url;
            this.after = "; " + after;
        }

        OperationException shown(GitOutputFilter filter) {
            boolean hides = !ON_A_HOST.matcher(url).find() && filter.names(url);
            return new OperationException(
                    before + (hides ? "an address that names " + HIDDEN_FILE : withoutUserInfo(url)) + after);
        }
    }

    /** An address on another machine, as git tells one from a folder's: with a scheme, or {@code [user@]host:path}. */
    private static final java.util.regex.Pattern ON_A_HOST =
            java.util.regex.Pattern.compile("^(?:(?:https?|ssh|git|ftps?|git\\+ssh|ssh\\+git)://|[^/:]+:(?!:|//))");

    /**
     * Every public call that asks git something goes through here, so that no refusal names a hidden file. Without
     * {@code hidden} the refusal stays without git's words and the address: who forgets the policy shows less, not more.
     */
    private <T> T telling(Predicate<String> hidden, java.util.function.Supplier<T> call) {
        try {
            return call.get();
        } catch (GitSaid e) {
            if (hidden == null) {
                throw e;
            }
            throw e.shown(filterFor("check", hidden, checkTime(), env(), List.of()));
        } catch (RemoteAt e) {
            if (hidden == null) {
                throw e;
            }
            throw e.shown(filterFor("check", hidden, checkTime(), env(), List.of()));
        }
    }

    /** Whether git answered a {@code --quiet} question with no: exit code 1 without a word. */
    private static boolean saidNo(ProcessResult r) {
        return !r.timedOut() && r.exitCode() == 1 && r.output().isBlank();
    }

    private static String configMessage(String doing, String changed, String verb) {
        return doing + " would change .jharness/ (" + changed
                + "), JHarness project configuration, which the agent can't change; ask the user to " + verb;
    }

    /**
     * What a diff is asked for to find changes to a {@code .jharness/}, at any depth and in any spelling
     * ({@link #projectFile} then picks them): every name that starts with a dot, or with a character outside ASCII, as one
     * HFS+ ignores may come first.
     */
    private static final List<String> PROJECT_CANDIDATES = List.of(".*", "[^ -~]*", "*/.*", "*/[^ -~]*");

    /**
     * The first path of a {@code -z} list that lies in a {@code .jharness/}, at any depth and in any spelling, or null when
     * none does; {@link #HIDDEN_FILE} for a hidden one. A line break ends a name too, as git's warnings come in the same
     * output.
     */
    private static String projectFile(String names, Predicate<String> hidden) {
        for (String entry : names.split("\0")) {
            for (String n : entry.split("\n")) {
                if (Spelling.inAnyProjectFolder(n)) {
                    return hidden != null && hidesNameIn(entry, hidden) ? HIDDEN_FILE : n;
                }
            }
        }
        return null;
    }

    /** Whether the name that ends this entry is hidden; it may start behind any line break, where a warning ends. */
    private static boolean hidesNameIn(String entry, Predicate<String> hidden) {
        int at = 0;
        do {
            if (hidden.test(entry.substring(at))) {
                return true;
            }
            at = entry.indexOf('\n', at) + 1;
        } while (at > 0);
        return false;
    }

    /** The first file under a {@code .jharness/} that differs between HEAD and {@code rev}, or null when none does. */
    private String configChange(String rev, Map<String, String> env, Predicate<String> hidden) {
        return firstProjectFile(projectDiff(List.of("--ignore-submodules=none", headOrEmpty(env), rev), env), hidden);
    }

    /**
     * The current commit, or without one the empty tree, whose name depends on the repository's hash: everything compared
     * with it is new.
     */
    private String headOrEmpty(Map<String, String> env) {
        String head = commitOf("HEAD", env);
        return head != null
                ? head
                : answered(query(checkTime(), env, "hash-object", "-t", "tree", "/dev/null"))
                        .full()
                        .strip();
    }

    /** The changed names among {@link #PROJECT_CANDIDATES}, relative to the workspace, a rename as both its names. */
    private ProcessResult projectDiff(List<String> between, Map<String, String> env) {
        List<String> all = new ArrayList<>(
                List.of("diff", "--name-only", "-z", "--relative", "--no-renames", "--no-ext-diff", "--no-textconv"));
        all.addAll(between);
        all.add("--");
        all.addAll(PROJECT_CANDIDATES);
        // Patterns, so without --literal-pathspecs; they are fixed, and nothing of the request is among the paths.
        return answered(local(concat(HARDENING_MAGIC, all), checkTime(), env));
    }

    /**
     * A repository nested in this one whose place, or a place in it, {@code rev} has a file or link for; null when there is
     * none. Without a recorded one that has files, what {@code rev} adds isn't asked for.
     */
    private String replacedRepository(String rev, Map<String, String> env) {
        NestedRepositories nested = new NestedRepositories();
        // ":/" is the whole repository, as a switch changes all of it when the workspace is a folder of it.
        eachName(env, nested::entry, "ls-files", "-s", "-z", "--full-name", "--", ":/");
        if (nested.tooMany()) {
            throw new OperationException("the repository records too many others (over " + NestedRepositories.MAX
                    + ") to check that none is replaced; ask the user to do it");
        }
        if (nested.isEmpty()) {
            return null;
        }
        nested.keepThoseWithFiles(topFolder(env));
        if (nested.isEmpty()) {
            return null;
        }
        eachName(env, nested::added, addedBy(rev));
        return nested.replaced();
    }

    private Path topFolder(Map<String, String> env) {
        ProcessRunner.Separate r = answered(
                gitFor("rev-parse", checkTime(), env, List.of()).run(true, List.of("rev-parse", "--show-toplevel")));
        String top = GitOutputFilter.utf8(r.stdout());
        if (r.stdoutCut() || top == null || !top.startsWith("/") || !top.endsWith("\n")) {
            throw unchecked("it can't tell the repository's folder");
        }
        try {
            return Path.of(top.substring(0, top.length() - 1));
        } catch (java.nio.file.InvalidPathException e) {
            throw unchecked("it can't tell the repository's folder");
        }
    }

    /** Gives {@code each} every name of a git listing for a check, of any length; one not read to its end refuses the call. */
    private void eachName(Map<String, String> env, java.util.function.Consumer<byte[]> each, String... args) {
        NestedRepositories.Tokens names = new NestedRepositories.Tokens(each);
        ProcessRunner.Separate r = answered(runner.runStreamed(
                git,
                concat(HARDENING_MAGIC, List.of(args)),
                workspace.root(),
                checkTime(),
                env,
                LOCAL,
                names,
                ProcessRunner.Ending.ASK_FIRST));
        if (r.stdoutCut() || !names.whole()) {
            throw unchecked("git's list of names ended too early");
        }
    }

    private static OperationException tooManyToCheck() {
        return new OperationException(
                "too many changed files to check that .jharness/ stays as it is; ask the user to do it");
    }

    /** {@link #projectFile} of a git answer; one too long to have been kept whole is refused rather than half checked. */
    private static String firstProjectFile(ProcessResult r, Predicate<String> hidden) {
        String f = projectFile(r.full(), hidden);
        if (f == null && r.fullTruncated()) {
            throw tooManyToCheck();
        }
        return f;
    }

    /** Spec 136: a branch, its upstream and the commits between them; {@code from} and {@code to} are full hashes. */
    record FastForward(String branch, String upstream, String from, String to, int commits) {
        boolean moves() {
            return !from.equals(to);
        }

        String upstreamName() {
            return upstream.substring("refs/remotes/".length());
        }

        String counted() {
            return commits + (commits == 1 ? " commit" : " commits");
        }
    }

    /** A git that JHarness asked something, and that ran out of time before it answered. */
    static final class OutOfTime extends OperationException {
        private static final long serialVersionUID = 1L;

        OutOfTime(long ms, String doing) {
            super("git ran out of time (" + ms + " ms) while " + doing + ", so JHarness didn't go on");
        }
    }

    /** An answer that came, whatever it is; one that didn't come stops the call and is never read as a no. */
    private static ProcessResult inTime(ProcessResult r, String doing) {
        if (r.timedOut()) {
            throw new OutOfTime(r.durationMs(), doing);
        }
        return r;
    }

    private static final String LOOKING_AT_HEAD = "looking up HEAD";
    private static final String SETTINGS = "looking up the repository's settings";

    /** Runs git with no network. */
    private ProcessResult local(List<String> argv, Duration t, Map<String, String> env) {
        return runner.run(git, argv, workspace.root(), t, env, LOCAL, List.of(), ProcessRunner.Ending.ASK_FIRST);
    }

    /** Runs a read-only git query; the result is checked by the caller. */
    private ProcessResult query(Duration t, Map<String, String> env, String... args) {
        return local(concat(HARDENING, List.of(args)), t, env);
    }

    /** The commit a full ref name points at, or null when git says there is no such ref; any other answer throws. */
    private String commitOf(String ref, Map<String, String> env) {
        ProcessResult r = query(checkTime(), env, "rev-parse", "--verify", "--quiet", ref + "^{commit}");
        if (saidNo(r)) {
            return null;
        }
        String h = answered(r).full().strip();
        if (!h.matches("[0-9a-f]{40,64}")) {
            throw new GitSaid(UNCHECKED, 0, h, false, "");
        }
        return h;
    }

    /**
     * Spec 136: what {@code switch} with {@code update} would move, from local refs only (no fetch): null when there is
     * no local branch (git then makes it from the remote branch, as a plain switch does). Refuses a branch with no
     * remote upstream, an upstream not fetched, and a branch that isn't an ancestor of its upstream.
     */
    FastForward fastForward(String branch, Map<String, String> env) {
        String local = "refs/heads/" + branch;
        String from = commitOf(local, env);
        if (from == null) {
            return null;
        }
        String upstream = answered(query(checkTime(), env, "for-each-ref", "--format=%(upstream)", local))
                .full()
                .strip();
        if (upstream.isEmpty() || upstream.contains("\n")) {
            throw new OperationException(branch
                    + " has no upstream branch, so \"update\" has nothing to fast-forward to; switch without update,"
                    + " or push it with setUpstream first");
        }
        if (!upstream.startsWith("refs/remotes/")) {
            throw new OperationException(branch + "'s upstream is " + upstream
                    + ", not a remote branch; \"update\" fast-forwards to remote branches only");
        }
        String name = upstream.substring("refs/remotes/".length());
        String to = commitOf(upstream, env);
        if (to == null) {
            throw new OperationException(
                    branch + "'s upstream " + name + " isn't here yet; fetch it first (api.git({op: \"fetch\"}))");
        }
        if (from.equals(to)) {
            return new FastForward(branch, upstream, from, to, 0);
        }
        int ahead = count(to + ".." + from, env);
        if (ahead != 0) {
            throw new OperationException(
                    branch + " has " + ahead + (ahead == 1 ? " commit" : " commits") + " that " + name
                            + " doesn't have;"
                            + " \"update\" only fast-forwards, so it moved nothing. Switch without update, then merge or pull, or ask the user");
        }
        return new FastForward(branch, upstream, from, to, count(from + ".." + to, env));
    }

    private int count(String range, Map<String, String> env) {
        ProcessResult r = inTime(query(checkTime(), env, "rev-list", "--count", range), "counting commits");
        try {
            if (r.exitCode() == 0) {
                return Integer.parseInt(r.full().strip());
            }
        } catch (NumberFormatException e) {
            // reported below
        }
        throw new GitSaid("git rev-list failed (exit " + r.exitCode() + "): ", r, "");
    }

    /** The remotes that have a branch of this name here. */
    private List<String> remotesWith(String branch, Map<String, String> env) {
        List<String> found = new ArrayList<>();
        for (String line : answered(query(checkTime(), env, "remote")).full().split("\n")) {
            String remote = line.strip();
            if (!remote.isEmpty() && commitOf("refs/remotes/" + remote + "/" + branch, env) != null) {
                found.add(remote);
            }
        }
        return found;
    }

    /** The one to make the local branch from when several remotes have it: {@code checkout.defaultRemote}, as for git. */
    private String defaultRemote(String branch, List<String> remotes, Map<String, String> env) {
        ProcessResult r = query(checkTime(), env, "config", "--get", "checkout.defaultRemote");
        String remote = saidNo(r) ? "" : answered(r).full().strip();
        if (!remotes.contains(remote)) {
            throw new OperationException("'" + branch + "' matched multiple (" + remotes.size()
                    + ") remote tracking branches (" + String.join(", ", remotes)
                    + ") and checkout.defaultRemote names none of them; ask the user which one to make it from");
        }
        return remote;
    }

    /**
     * Spec 136: a plain switch is refused when the commit it would check out changes {@code .jharness/}. When the
     * branch is only behind an upstream whose {@code .jharness/} matches HEAD's, the error says so and suggests update.
     * Without a local branch it is made from the remote one that was checked: git never searches for one itself, as its
     * search follows the remotes' own settings and could find another.
     */
    private ProcessResult plainSwitch(
            String branch, Duration t, Map<String, String> env, Predicate<String> hidden, GitClosing closing) {
        String target = commitOf("refs/heads/" + branch, env);
        String from = null;
        if (target == null) {
            List<String> remotes = remotesWith(branch, env);
            if (!remotes.isEmpty()) {
                from = "refs/remotes/"
                        + (remotes.size() == 1 ? remotes.getFirst() : defaultRemote(branch, remotes, env)) + "/"
                        + branch;
                target = commitOf(from, env);
                if (target == null) {
                    throw unchecked(from + " is gone");
                }
            }
        }
        String no = target == null ? null : refusal(target, "switching to " + branch, "switch", env, hidden);
        if (no != null) {
            throw new OperationException(no + updateHint(branch, env));
        }
        closing.switchesTo(branch, false);
        return changeFiles(
                from == null
                        ? List.of("switch", KEEP_IGNORED, "--no-guess", branch)
                        : List.of("switch", KEEP_IGNORED, "-c", branch, "--track", from),
                t,
                env,
                closing);
    }

    private String updateHint(String branch, Map<String, String> env) {
        try {
            FastForward ff = fastForward(branch, env);
            if (ff != null && ff.moves() && refusal(ff.to(), "", "", env, null) == null) {
                return ". " + branch + " is " + ff.counted() + " behind " + ff.upstreamName()
                        + ", whose .jharness/ matches the current one:"
                        + " switch with update: true to fast-forward it and switch";
            }
        } catch (OperationException e) {
            // No upstream, or diverged: no hint.
        }
        return "";
    }

    /**
     * Spec 136: {@code switch} with {@code update}. Every check runs before anything changes: the fast-forward, the
     * {@code .jharness/} check against the final commit, and other worktrees. The branch ref then moves with the old
     * value checked (never forced); if git then refuses the switch (local changes), it moves back. Not when HEAD turns out
     * to be on it, or can't be read: a branch that moves under HEAD shows the upstream's change as one the user staged.
     */
    private ProcessResult switchUpdate(
            String branch, Duration t, Map<String, String> env, Predicate<String> hidden, GitClosing closing) {
        FastForward ff = fastForward(branch, env);
        if (ff == null || !ff.moves()) {
            return plainSwitch(branch, t, env, hidden, closing);
        }
        refuseConfigChange(ff.to(), "switching to " + branch + " at " + ff.upstreamName(), "switch", env, hidden);
        String local = "refs/heads/" + branch;
        boolean current = local.equals(headRef(env));
        if (!current) {
            ProcessResult w = answered(query(checkTime(), env, "worktree", "list", "--porcelain"));
            if (w.full().lines().anyMatch(l -> l.equals("branch " + local))) {
                throw new OperationException(
                        branch + " is checked out in another worktree; \"update\" won't move it there. Ask the user");
            }
        }
        String moved = "Fast-forwarded " + branch + " from " + ff.from().substring(0, 12) + " to "
                + ff.to().substring(0, 12) + " (" + ff.counted() + ", " + ff.upstreamName() + ").\n";
        if (current) {
            closing.movesTo(ff.to());
            ProcessResult m = changeFiles(
                    List.of(
                            "merge",
                            "--ff-only",
                            KEEP_IGNORED,
                            "--no-stat",
                            "--no-verify-signatures",
                            "--no-edit",
                            ff.to()),
                    t,
                    env,
                    closing);
            if (m.exitCode() == 0) {
                return prefixed(m, moved);
            }
            if (m.timedOut() || closing.inDoubt(m)) {
                closing.add(standing(ff, env));
            }
            return m;
        }
        closing.standsAs(() -> inAHurry().standing(ff, env));
        ProcessResult u = query(
                checkTime(),
                env,
                "update-ref",
                "-m",
                "jharness: switch --update to " + ff.upstreamName(),
                local,
                ff.to(),
                ff.from());
        if (u.timedOut() || GitClosing.killed(u)) {
            // It may have moved the branch all the same.
            throw new OperationException("git " + (u.timedOut() ? "ran out of time" : "was stopped") + " while moving "
                    + branch + ", so there was no switch. " + goesBack(ff, env, closing));
        }
        if (u.exitCode() != 0) {
            throw new GitSaid(branch + " changed while it was being fast-forwarded; nothing was switched (", u, ")");
        }
        closing.switchesTo(branch, true);
        ProcessResult s;
        try {
            s = changeFiles(List.of("switch", KEEP_IGNORED, "--no-guess", branch), t, env, closing);
        } catch (ProcessRunner.StillRunning e) {
            // What HEAD says now may change yet, so the branch stays.
            throw new OperationException(e.getMessage() + ". " + branch + " was moved to " + GitClosing.brief(ff.to())
                    + " for the switch; it was at " + GitClosing.brief(ff.from()) + ".");
        } catch (OperationException | java.io.UncheckedIOException | IllegalArgumentException e) {
            // git didn't start: a lookup without an answer, no process to be had, too many arguments. An interrupt is
            // an IllegalStateException and passes, as no more git may run then.
            String then = ". " + goesBack(ff, env, closing);
            throw e instanceof GitSaid said ? said.and(then) : new OperationException(e.getMessage() + then);
        }
        if (s.exitCode() == 0) {
            return prefixed(s, moved);
        }
        String stands = goesBack(ff, env, closing);
        // Another failure may come once files are changed, such as with HEAD locked.
        boolean refused = !s.timedOut()
                && !closing.inDoubt(s)
                && closing.head().known()
                && !closing.head().on(branch);
        closing.add(refused ? stands.substring(0, stands.length() - 1) + "; nothing was switched." : stands);
        return s;
    }

    /**
     * Moves the branch an update moved back to where it was, once git has ended, and only when HEAD is known to be
     * elsewhere; then says where the branch is.
     */
    private String goesBack(FastForward ff, Map<String, String> env, GitClosing closing) {
        if (closing.head().known() && !closing.head().on(ff.branch())) {
            try {
                query(
                        checkTime(),
                        env,
                        "update-ref",
                        "-m",
                        "jharness: switch --update failed",
                        "refs/heads/" + ff.branch(),
                        ff.from(),
                        ff.to());
            } catch (ProcessRunner.StillRunning e) {
                return "Whether " + ff.branch() + " went back to " + GitClosing.brief(ff.from()) + " isn't known.";
            } catch (java.io.UncheckedIOException e) {
                // Where the branch is now says it.
            }
        }
        return standing(ff, env);
    }

    /** Where the branch of an update is, as git has it now. */
    private String standing(FastForward ff, Map<String, String> env) {
        String from = GitClosing.brief(ff.from());
        String now;
        try {
            now = commitOf("refs/heads/" + ff.branch(), env);
        } catch (OperationException | java.io.UncheckedIOException | Interrupted e) {
            return "Where " + ff.branch() + " is couldn't be read; it was at " + from + ".";
        }
        if (ff.from().equals(now)) {
            return ff.branch() + " was left at " + from + ".";
        }
        return ff.branch() + " is now "
                + (now == null ? "gone" : "at " + GitClosing.brief(now))
                + (ff.to().equals(now) ? " (" + ff.upstreamName() + ")" : "") + "; it was at " + from + ".";
    }

    /** Where HEAD is, without a refusal when git can't say. */
    private GitClosing.Head headNow(Map<String, String> env) {
        try {
            return new GitClosing.Head(true, headRef(env), commitOf("HEAD", env));
        } catch (OperationException | java.io.UncheckedIOException e) {
            return GitClosing.Head.UNKNOWN;
        }
    }

    /** How a call that ran out of time or failed is told what it left. */
    private GitClosing closing(ObjectNode req, Predicate<String> hidden) {
        return new GitClosing(
                op(req),
                CallTimeout.of(req, timeout, max),
                repository(),
                p -> hidden != null && GitOutputFilter.names(p, workspace.root(), hidden));
    }

    /** What the repository says; what isn't answered after a stop isn't known. */
    private GitClosing.Repository repositoryAfterAStop() {
        GitClosing.Repository r = inAHurry().repository();
        return new GitClosing.Repository() {
            @Override
            public GitClosing.Head head() {
                try {
                    return r.head();
                } catch (Interrupted e) {
                    return GitClosing.Head.UNKNOWN;
                }
            }

            @Override
            public java.util.Optional<Path> lock() {
                try {
                    return r.lock();
                } catch (Interrupted e) {
                    return java.util.Optional.empty();
                }
            }

            @Override
            public GitClosing.Clone clone(Path folder) {
                try {
                    return r.clone(folder);
                } catch (Interrupted e) {
                    return GitClosing.Clone.UNKNOWN;
                }
            }
        };
    }

    private GitClosing.Repository repository() {
        return new GitClosing.Repository() {
            @Override
            public GitClosing.Head head() {
                return headNow(env());
            }

            /** git says where: a linked worktree has its index elsewhere. */
            @Override
            public java.util.Optional<Path> lock() {
                try {
                    ProcessResult r = query(checkTime(), env(), "rev-parse", "--git-path", "index.lock");
                    String at = r.full().strip();
                    if (r.exitCode() != 0 || at.isEmpty()) {
                        return java.util.Optional.empty();
                    }
                    Path lock = Path.of(at);
                    return java.nio.file.Files.exists(workspace.root().resolve(lock), NOFOLLOW_LINKS)
                            ? java.util.Optional.of(lock)
                            : java.util.Optional.empty();
                } catch (OperationException | java.io.UncheckedIOException | java.nio.file.InvalidPathException e) {
                    return java.util.Optional.empty();
                }
            }

            @Override
            public GitClosing.Clone clone(Path folder) {
                try {
                    return cloneIn(folder);
                } catch (OperationException | java.io.UncheckedIOException e) {
                    return GitClosing.Clone.UNKNOWN;
                }
            }
        };
    }

    /**
     * How far a clone has got. Only commits and the index are compared, never files, so none of the clone's filters is asked
     * for, and the prefix turns its other programs off as everywhere.
     */
    private GitClosing.Clone cloneIn(Path folder) {
        if (!java.nio.file.Files.isDirectory(folder, NOFOLLOW_LINKS)
                || !java.nio.file.Files.isDirectory(folder.resolve(".git"), NOFOLLOW_LINKS)) {
            return GitClosing.Clone.UNFINISHED;
        }
        ProcessResult head = inClone(folder, "rev-parse", "--verify", "--quiet", "HEAD^{commit}");
        if (saidNo(head)) {
            return GitClosing.Clone.NO_COMMIT;
        }
        if (head.timedOut() || head.exitCode() != 0) {
            return GitClosing.Clone.UNKNOWN;
        }
        ProcessResult index = inClone(
                folder, "diff-index", "--cached", "--quiet", "--no-ext-diff", "--ignore-submodules=all", "HEAD", "--");
        if (saidNo(index)) {
            return GitClosing.Clone.NO_FILES;
        }
        return !index.timedOut() && index.exitCode() == 0 ? GitClosing.Clone.COMPLETE : GitClosing.Clone.UNKNOWN;
    }

    /** A query in a clone. Its folder is named, so that git never takes the workspace's repository around it instead. */
    private ProcessResult inClone(Path folder, String... args) {
        List<String> argv = new ArrayList<>(HARDENING);
        argv.addAll(List.of("--git-dir=.git", "--work-tree=."));
        argv.addAll(List.of(args));
        return runner.run(git, argv, folder, checkTime(), ENV, LOCAL, List.of(), ProcessRunner.Ending.ASK_FIRST);
    }

    private static ProcessResult prefixed(ProcessResult r, String line) {
        return new ProcessResult(
                r.exitCode(),
                line + r.output(),
                r.truncated(),
                line + r.full(),
                r.fullTruncated(),
                r.timedOut(),
                r.durationMs());
    }

    private static ProcessResult suffixed(ProcessResult r, String lines) {
        return new ProcessResult(
                r.exitCode(),
                onNewLine(r.output(), lines),
                r.truncated(),
                onNewLine(r.full(), lines),
                r.fullTruncated(),
                r.timedOut(),
                r.durationMs(),
                r.unlisted());
    }

    private static String onNewLine(String text, String lines) {
        return text + (lines.isEmpty() || text.isEmpty() || text.endsWith("\n") ? "" : "\n") + lines;
    }

    /**
     * The time a step gets that changes files in the working tree: a switch, a merge or a restore. Cut short it leaves them
     * half changed, so a call that asks for less than the default gets the default here (D-264).
     */
    private Duration stepTime(Duration t) {
        return t.compareTo(checkTime()) < 0 ? checkTime() : t;
    }

    /** Runs such a step. The lookup before it has the call's own time: nothing is changed yet. */
    private ProcessResult changeFiles(List<String> args, Duration t, Map<String, String> env, GitClosing closing) {
        closing.gets(stepTime(t));
        return runLocal(args, t, stepTime(t), env, closing);
    }

    /** A local git write with the repository's filter drivers turned off. */
    private ProcessResult runLocal(List<String> args, Duration t, Map<String, String> env, GitClosing closing) {
        return runLocal(args, t, t, env, closing);
    }

    private ProcessResult runLocal(
            List<String> args, Duration lookup, Duration t, Map<String, String> env, GitClosing closing) {
        List<String> argv = new ArrayList<>(HARDENING);
        argv.addAll(filterOverrides(repoFilters(local(FILTER_QUERY, lookup, env))));
        argv.addAll(args);
        closing.begins();
        return local(argv, t, env);
    }

    /**
     * Spec 114: restoring a folder that holds {@code .jharness/} (the workspace, say) would undo the user's changes to
     * project configuration; then the agent names the files to restore, or the user restores.
     */
    private void refuseConfigRestore(List<String> paths, Map<String, String> env, Predicate<String> hidden) {
        boolean covers = paths.stream().anyMatch(p -> p.isEmpty() || p.equals(".") || Spelling.inAnyProjectFolder(p));
        if (!covers) {
            return;
        }
        ProcessResult repo = query(checkTime(), env, "rev-parse", "--git-dir");
        if (!repo.timedOut() && repo.exitCode() == 128 && repo.output().contains("not a git repository")) {
            return; // nothing to restore from: the restore gives git's own message
        }
        answered(repo);
        String changed = firstProjectFile(projectDiff(List.of(), env), hidden);
        if (changed != null) {
            throw new OperationException(
                    "restoring " + String.join(" ", paths) + " would change .jharness/ (" + changed
                            + "), JHarness project configuration, which the agent can't change; name the files to restore, or ask the user");
        }
    }

    /**
     * Spec 114: pull is a fetch, a check that the fetched commit leaves {@code .jharness/} as it is, then a fast-forward
     * merge; a pull that would change project configuration is the user's.
     */
    private ProcessResult pull(ObjectNode req, Predicate<String> hidden, GitClosing closing) {
        Duration t = CallTimeout.of(req, timeout, max);
        List<String> fetch = new ArrayList<>(List.of("fetch", "--no-recurse-submodules", remote(req)));
        ref(fetch, req);
        ProcessResult f = runNetwork("pull", fetch, t, closing, closing::fetches);
        if (f.exitCode() != 0) {
            return f;
        }
        Map<String, String> env = env();
        String to = fetchedToMerge(env);
        refuseConfigChange(to, "pulling from " + remote(req), "pull", env, hidden);
        String branch = emptyBranch(env);
        closing.movesTo(to);
        if (branch != null) {
            // On a branch without a commit git's merge writes over ignored files whatever it is told; switch doesn't.
            // And -c refuses when the branch got a commit meanwhile.
            return changeFiles(List.of("switch", KEEP_IGNORED, "--no-track", "-c", branch, to), t, env, closing);
        }
        // The commit that was checked, not FETCH_HEAD, which can name several.
        return changeFiles(
                List.of("merge", "--ff-only", KEEP_IGNORED, "--no-stat", "--no-verify-signatures", "--no-edit", to),
                t,
                env,
                closing);
    }

    /**
     * The one commit the last fetch marked to merge, as git's merge reads it. A fetch without a ref brings every branch and
     * marks those the current branch names as its upstream: none, or more than one, is refused.
     */
    private String fetchedToMerge(Map<String, String> env) {
        Set<String> merge = new java.util.TreeSet<>();
        ProcessResult at = answered(query(checkTime(), env, "rev-parse", "--git-path", "FETCH_HEAD"));
        try {
            java.nio.file.Path f = workspace.root().resolve(at.full().strip());
            if (java.nio.file.Files.isRegularFile(f, NOFOLLOW_LINKS) && java.nio.file.Files.size(f) <= MAX_FETCH_HEAD) {
                // "HASH<TAB>not-for-merge<TAB>branch 'x' of URL", the middle part empty for the one to merge.
                try (var in = new java.io.BufferedReader(new java.io.InputStreamReader(
                        java.nio.file.Files.newInputStream(f, NOFOLLOW_LINKS),
                        java.nio.charset.StandardCharsets.ISO_8859_1))) {
                    for (String line = in.readLine(); line != null; line = in.readLine()) {
                        String[] parts = line.split("\t", 3);
                        if (parts.length == 3 && parts[1].isEmpty() && parts[0].matches("[0-9a-f]{40,64}")) {
                            merge.add(parts[0]);
                        }
                    }
                }
            }
        } catch (java.io.IOException | java.nio.file.InvalidPathException e) {
            merge.clear();
        }
        String to = merge.size() == 1 ? commitOf(merge.iterator().next(), env) : null;
        if (to == null) {
            throw new OperationException("git can't tell which one branch to pull into this one (it has no upstream, or"
                    + " several), so nothing was changed; name the branch to pull in \"ref\"");
        }
        return to;
    }

    /** One line for each branch of the remote; a repository can have tens of thousands. */
    private static final long MAX_FETCH_HEAD = 64L << 20;

    /** The current branch when it has no commit yet, else null. */
    private String emptyBranch(Map<String, String> env) {
        String ref = commitOf("HEAD", env) == null ? headRef(env) : null;
        return ref != null && ref.startsWith("refs/heads/") ? ref.substring("refs/heads/".length()) : null;
    }

    /** The full name of the current branch, or null when git says that HEAD is a commit of its own. */
    private String headRef(Map<String, String> env) {
        ProcessResult r = query(checkTime(), env, "symbolic-ref", "--quiet", "HEAD");
        return saidNo(r) ? null : answered(r).full().strip();
    }

    /**
     * Spec 114, 134: the token for this pull request's repository ({@code github.com/OWNER/REPO}, then
     * {@code github.com/OWNER}, then {@code github.com}), for the pull request API only; null without one.
     */
    public String githubToken(PullRequest p) {
        return token(p);
    }

    /** Spec 134: which secret and key gave this pull request's token, for GitHub's 401 and 403 messages; never the token. */
    public String githubTokenSource(PullRequest p) {
        return tokenSource(p);
    }

    /**
     * Spec 172: the token for this pull request's repository, by its git host's keys ({@code HOST/OWNER/REPO}, then
     * {@code HOST/OWNER}, then {@code HOST}), for its adapter's API only; null without one.
     */
    public String token(PullRequest p) {
        return token(p.where());
    }

    /** Spec 200: the token for a repository by its git host's keys, for its adapter's API only; null without one. */
    public String token(ForgeRepo where) {
        Map.Entry<GitCredentials.Key, String> e = GitCredentials.best(byKey, where.target());
        return e == null ? null : e.getValue();
    }

    /** Spec 200: which secret and key gave a repository's token, for messages; never the token. */
    public String tokenSource(ForgeRepo where) {
        Map.Entry<GitCredentials.Key, String> e = GitCredentials.best(byKey, where.target());
        return e == null ? "no token" : source(e.getKey());
    }

    /** Spec 172: which secret and key gave this pull request's token, for the 401 and 403 messages; never the token. */
    public String tokenSource(PullRequest p) {
        Map.Entry<GitCredentials.Key, String> e =
                GitCredentials.best(byKey, p.where().target());
        return e == null ? "no token" : source(e.getKey());
    }

    /** "the token in GITHUB_TOKEN (git.credentials key "github.com/acme")". */
    private String source(GitCredentials.Key k) {
        String name = secretNames.get(k.text());
        return "the token in " + (name == null ? "the secret" : name) + " (git.credentials key \"" + k.text() + "\")";
    }

    /** The secret name to suggest for a host: GITHUB_TOKEN for github.com, GITLAB_TOKEN for gitlab.com. */
    public static String suggestedSecret(String host) {
        String first = host.contains(".") ? host.substring(0, host.indexOf('.')) : host.replaceAll(":.*", "");
        return first.toUpperCase(java.util.Locale.ROOT).replaceAll("[^A-Z0-9]", "_") + "_TOKEN";
    }

    /**
     * Spec 134: what the user does to map a token, with the exact keys for this target, where the secret goes, the token's
     * permissions and the restart.
     */
    static String setup(String what, GitCredentials.Target t, String permissions) {
        return setup(what, t, "A fine-grained GitHub token needs " + permissions + " on the repository.", true);
    }

    /** Spec 172: as above; {@code needs} is the whole sentence on what the token needs. */
    static String setup(String what, GitCredentials.Target t, String needs, boolean sentence) {
        List<String> keys = t.keys();
        String secret = suggestedSecret(t.host());
        StringBuilder b = new StringBuilder(what)
                .append(", and none is mapped for ")
                .append(t.text())
                .append(". The user (not the agent) sets one up: 1. add \"git\": {\"credentials\": {\"")
                .append(keys.getFirst())
                .append("\": \"")
                .append(secret)
                .append("\"}} to ~/.jharness/settings.json");
        if (keys.size() > 1) {
            b.append(" (or the key ")
                    .append(keys.subList(1, keys.size()).stream()
                            .map(k -> "\"" + k + "\"")
                            .reduce((x, y) -> x + " or " + y)
                            .orElse(""))
                    .append(
                            keys.size() == 3
                                    ? ", for the owner's repositories or every repository on the host"
                                    : ", for every repository on the host")
                    .append(")");
        }
        b.append("; 2. put ")
                .append(secret)
                .append("=<the token> in ~/.jharness/secrets (mode 0600) or in the environment; 3. restart JHarness,"
                        + " which reads settings and secrets only at start. ")
                .append(needs);
        return b.toString();
    }

    private static final java.util.regex.Pattern UNMAPPED = java.util.regex.Pattern.compile(
            "^opening a (pull request|merge request) on \\S+ needs a ([A-Za-z][A-Za-z ]{0,40}?) token, and none is mapped for (\\S+?)\\. ");

    /** Spec 134: the target a GitHub pull request's "no token" message names ({@code github.com/OWNER/REPO}), or null for any other message. */
    public static String unmappedGithubTarget(String message) {
        Unmapped u = unmapped(message);
        return u != null && u.product().equals("GitHub") ? u.target() : null;
    }

    /** Spec 172: a pull request's "no token" message: what it is called, the product and the target. */
    public record Unmapped(String noun, String product, String target) {}

    /** Spec 172: the parts of a pull request's "no token" message, or null for any other message. */
    public static Unmapped unmapped(String message) {
        java.util.regex.Matcher m = UNMAPPED.matcher(message == null ? "" : message);
        return m.find() ? new Unmapped(m.group(1), m.group(2), m.group(3)) : null;
    }

    /** Spec 134: a git failure that looks like a missing or refused token: the message for the agent and a short one for the user. */
    public record CredentialHint(
            String op, String target, String key, String secret, boolean refused, String message, String notice) {}

    /** git's words when the server wants credentials it didn't get, or refused the ones it got. */
    static final java.util.regex.Pattern AUTH_FAILED = java.util.regex.Pattern.compile(
            "could not read (Username|Password)|Authentication failed|returned error: 40[13]|Permission to \\S+ denied"
                    + "|Invalid username or (password|token)|Repository not found|terminal prompts disabled",
            java.util.regex.Pattern.CASE_INSENSITIVE);

    /**
     * Spec 134: for a failed fetch, pull, push or clone whose output says the server wanted credentials or refused them,
     * what the user does about it; null for anything else. Names keys and secret names only, never a token.
     */
    public CredentialHint credentialHint(ObjectNode req, ProcessResult r) {
        String op = op(req);
        if (!NETWORK_OPS.contains(op)
                || r.exitCode() == 0
                || r.timedOut()
                || !AUTH_FAILED.matcher(r.full()).find()) {
            return null;
        }
        GitCredentials.Target t;
        try {
            String url = op.equals("clone")
                    ? cloneUrl(req).toString()
                    : remoteUrl(remote(req), op.equals("push"), CallTimeout.of(req, timeout, max));
            t = gitTarget(url);
        } catch (RuntimeException e) {
            return null;
        }
        String permissions = op.equals("push") ? "Contents: read and write" : "Contents: read";
        // Spec 173: a host with another product's adapter says what that product's token needs.
        Forge forge = forges.forHost(t.host());
        String needs = forge == null || forge.kind().equals("github") ? null : forge.tokenNeeds();
        Map.Entry<GitCredentials.Key, String> chosen = GitCredentials.best(byKey, t);
        if (chosen == null) {
            String secret = suggestedSecret(t.host());
            return new CredentialHint(
                    op,
                    t.text(),
                    null,
                    null,
                    false,
                    needs == null
                            ? setup(
                                    "git " + op + " to " + t.text() + " needs a token",
                                    t,
                                    permissions + " (and Pull requests: read and write to open pull requests)")
                            : setup(
                                    "git " + op + " to " + t.text() + " needs a " + forge.product() + " token",
                                    t,
                                    needs,
                                    true),
                    "git " + op + " to " + t.text() + " needs a token: add \"git\": {\"credentials\": {\""
                            + t.keys().getFirst() + "\": \"" + secret + "\"}} to ~/.jharness/settings.json, put "
                            + secret + " in ~/.jharness/secrets (0600) or the environment, and restart JHarness");
        }
        String key = chosen.getKey().text();
        String name = secretNames.get(key);
        String in = name == null ? "the secret" : name;
        return new CredentialHint(
                op,
                t.text(),
                key,
                name,
                true,
                "git " + op + " to " + t.text() + " was refused with " + source(chosen.getKey())
                        + ": it may have expired or been revoked,"
                        + " or not cover this repository. "
                        + (needs == null
                                ? "A fine-grained GitHub token needs " + permissions + " on the repository."
                                : needs)
                        + " The user (not the agent)"
                        + " puts a new token in " + in
                        + " in ~/.jharness/secrets (mode 0600) or the environment, or maps a key for " + t.text()
                        + " in ~/.jharness/settings.json, then restarts JHarness, which reads settings and secrets only at start.",
                "git " + op + " to " + t.text() + " was refused with the token in " + in + " (key \"" + key
                        + "\"): check it hasn't expired and has " + (needs == null ? permissions : forge.permissions())
                        + "; after changing it, restart JHarness");
    }

    /** The remote name, {@code origin} by default (AC-01). */
    static String remote(ObjectNode req) {
        JsonNode r = req.get("remote");
        if (r == null) {
            return "origin";
        }
        if (!r.isTextual() || !r.asText().matches(REMOTE)) {
            throw new OperationException("\"remote\" must be a remote name such as origin");
        }
        return r.asText();
    }

    private static void ref(List<String> a, ObjectNode req) {
        JsonNode r = req.get("ref");
        if (r == null) {
            return;
        }
        String v = r.isTextual() ? r.asText() : "";
        if (!v.matches(REF) || v.contains("..") || v.endsWith("/") || v.endsWith(".lock") || v.contains("//")) {
            throw new OperationException("\"ref\" must be a branch or tag name such as main (no refspecs, '+' or ':')");
        }
        a.add(v);
    }

    /** An absolute {@code https://} URL with a host and no user info (AC-01). */
    static URI cloneUrl(ObjectNode req) {
        JsonNode u = req.get("url");
        if (u == null || !u.isTextual() || u.asText().length() > 2048) {
            throw new OperationException("git clone needs a \"url\" (an https:// URL, at most 2,048 characters)");
        }
        URI uri;
        try {
            uri = new URI(u.asText());
        } catch (java.net.URISyntaxException e) {
            throw new OperationException("\"url\" is not a valid URL: " + e.getReason());
        }
        if (!"https".equalsIgnoreCase(uri.getScheme())
                || uri.getHost() == null
                || uri.getRawPath() == null
                || uri.getRawPath().isEmpty()) {
            throw new OperationException(
                    "\"url\" must be an https:// URL with a host and a path (ssh and http remotes aren't allowed)");
        }
        if (uri.getRawUserInfo() != null) {
            throw new OperationException(
                    "\"url\" must not contain a user name or password; map a token in git.credentials instead");
        }
        if (uri.getRawQuery() != null || uri.getRawFragment() != null) {
            throw new OperationException("\"url\" must not have a query or fragment");
        }
        return uri.normalize();
    }

    /** The new folder for a clone: {@code dir}, or the URL's last segment without {@code .git} (AC-01). */
    String cloneDir(ObjectNode req, URI u) {
        String dir;
        JsonNode d = req.get("dir");
        if (d != null) {
            if (!d.isTextual()) {
                throw new OperationException("\"dir\" must be a workspace path");
            }
            dir = d.asText();
        } else {
            String path = u.getPath().replaceAll("/+$", "");
            dir = path.substring(path.lastIndexOf('/') + 1).replaceAll("\\.git$", "");
            if (!dir.matches(DIR) || dir.equals("..")) {
                throw new OperationException("cannot name a folder after " + u + "; pass \"dir\"");
            }
        }
        Path target = workspace.resolve(dir);
        if (target.equals(workspace.root())) {
            throw new OperationException("\"dir\" must be a new folder inside the workspace, not the workspace itself");
        }
        if (java.nio.file.Files.exists(target, NOFOLLOW_LINKS)) {
            throw new OperationException("\"" + dir + "\" already exists; clone into a new folder");
        }
        String rel = workspace.relative(target);
        if (rel.startsWith("-")) {
            throw new OperationException("\"dir\" must not start with '-'");
        }
        return rel;
    }

    /** The workspace-relative folder a {@code clone} request will create, checked (AC-01). */
    public String cloneTarget(ObjectNode req) {
        return cloneDir(req, cloneUrl(req));
    }

    /**
     * One line for the approval prompt (AC-07): the remote's URL for fetch, pull and push, e.g.
     * {@code git push origin main → https://github.com/a/b.git}, which also checks it is HTTPS.
     * Spec 227: add, restore and commit also say what they act on: the paths or the message,
     * how many files, the names of the files a restore changes, and how many files {@code hidden} hides.
     */
    public String summary(ObjectNode req, Predicate<String> hidden, Undo undo) {
        return telling(hidden, () -> summary0(req, hidden, undo));
    }

    private String summary0(ObjectNode req, Predicate<String> hidden, Undo undo) {
        String op = op(req);
        List<String> a = args(req);
        return switch (op) {
            case "add", "restore" ->
                "git " + op + (bool(req, "staged") ? " --staged " : " ") + GitWorkFiles.arguments(pathsOf(a))
                        + acts(req, a, hidden, undo);
            case "commit" ->
                "git commit \"" + GitWorkFiles.clean(req.get("message").asText().strip(), MESSAGE_SHOWN) + "\""
                        + acts(req, a, hidden, undo);
            case "fetch", "pull", "push" -> {
                refuseOffline(op);
                String remote = remote(req);
                String ref = req.hasNonNull("ref") ? " " + req.get("ref").asText() : "";
                yield "git " + op + " " + remote + ref + " → "
                        + remoteUrl(remote, op.equals("push"), CallTimeout.of(req, timeout, max));
            }
            case "clone" -> {
                refuseOffline(op);
                yield "git clone " + a.get(a.size() - 2) + " into " + a.get(a.size() - 1);
            }
            case "switch" -> {
                String b = a.get(a.size() - 1);
                FastForward ff = bool(req, "update") ? fastForward(b, env()) : null;
                yield "git switch " + (bool(req, "create") ? "-c " : "") + b
                        + (ff == null
                                ? ""
                                : ff.moves()
                                        ? " (fast-forward to " + ff.upstreamName() + ": " + ff.counted() + ")"
                                        : " (already at " + ff.upstreamName() + ")");
            }
            case "pr" -> {
                PullRequest p = pullRequest0(req);
                yield p.forge().product() + " " + p.forge().noun() + " on " + p.shown() + ": " + p.head() + " → "
                        + p.base() + (p.draft() ? " (draft)" : "") + ": " + p.title();
            }
            case "prList" -> {
                PullTarget p = pullTarget0(req);
                yield "list open " + p.forge().product() + " " + p.forge().noun() + "s on " + p.shown() + " (up to "
                        + p.max() + ")";
            }
            case "prView" -> {
                PullTarget p = pullTarget0(req);
                yield "view " + p.forge().product() + " " + p.forge().noun() + " "
                        + p.forge().reference(p.number()) + " on " + p.shown();
            }
            default -> "git " + op;
        };
    }

    /** Spec 227: the most characters of a commit message a question shows. */
    static final int MESSAGE_SHOWN = 200;

    /** The paths of an argument list {@link #args} built. */
    private static List<String> pathsOf(List<String> args) {
        return args.subList(args.indexOf("--") + 1, args.size());
    }

    /** Spec 227: what an add, restore or commit acts on, in brackets; empty when git can't list it (the run then says why). */
    private String acts(ObjectNode req, List<String> a, Predicate<String> hidden, Undo undo) {
        // What the user is asked doesn't get shorter with the call's own timeoutMs.
        Duration t = checkTime();
        Map<String, String> env = env();
        try {
            if (op(req).equals("commit")) {
                GitOutputFilter f = filterFor("commit", shown(hidden), t, env, List.of());
                int[] n = f.count(GitOutputFilter.STAGED);
                return n == null || n[0] == 0
                        ? ""
                        : " (" + GitWorkFiles.count(n[0], "file")
                                + (n[1] == 0 ? "" : ", " + n[1] + " of them " + GitWorkFiles.HIDDEN)
                                + ")";
            }
            GitWorkFiles w = workFiles(op(req), hidden, t, env);
            boolean staged = bool(req, "staged");
            boolean discards = op(req).equals("restore") && !staged;
            GitWorkFiles.Selection s = op(req).equals("add")
                    ? w.toAdd(pathsOf(a)).files()
                    : staged ? w.toUnstage(pathsOf(a)) : toRestore(w, pathsOf(a), undo);
            if (s == null) {
                return "";
            }
            int n = s.files().size();
            StringBuilder b = new StringBuilder(" (");
            if (discards) {
                b.append(
                        n == 0
                                ? "no changes to discard"
                                : "discards the changes in " + GitWorkFiles.count(n, "file") + ": "
                                        + GitWorkFiles.names(s.files()));
            } else {
                b.append(GitWorkFiles.count(n, "file"));
            }
            int h = s.hidden().size();
            if (h > 0) {
                b.append("; ").append(h).append(h == 1 ? " hidden file is left out" : " hidden files are left out");
            }
            int c = s.changed().size();
            if (c > 0) {
                b.append("; ")
                        .append(GitWorkFiles.count(c, "file"))
                        .append(" also changed by someone else in this turn ")
                        .append(c == 1 ? "is left as it is" : "are left as they are");
            }
            if (!s.tooBig().isEmpty()) {
                b.append("; /undo can't bring back ")
                        .append(GitWorkFiles.names(s.tooBig()))
                        .append(": over ")
                        .append(undo.maxBytes() >> 20)
                        .append(" MB");
            }
            return b.append(')').toString();
        } catch (GitWorkFiles.Unlisted e) {
            return "";
        }
    }

    private static Predicate<String> shown(Predicate<String> hidden) {
        return hidden == null ? p -> false : hidden;
    }

    private GitWorkFiles workFiles(String op, Predicate<String> hidden, Duration t, Map<String, String> env) {
        List<String> filters = filterOverrides(repoFilters(local(FILTER_QUERY, t, env)));
        return new GitWorkFiles(gitFor(op, t, env, filters), shown(hidden), workspace.root(), runner.outputChars());
    }

    /** Spec 227: how {@code /undo} saves the files a restore is about to change. */
    public interface Undo {

        /** The most files one call saves. */
        int maxFiles();

        /** The largest file it saves. */
        long maxBytes();

        /**
         * Whether the agent changed this file earlier in the turn and it no longer holds what the agent left: {@code /undo}
         * keeps one copy for each turn, so whoever's text it holds now would be lost.
         */
        boolean changedSince(String file);

        /**
         * Saves these workspace-relative files; called once, right before git changes them. What it throws stops the call, an
         * {@link Interrupted} too; then it keeps nothing of what it saved.
         */
        void save(List<String> files);

        /**
         * Notes what git left of the saved files, however it ended; called once after {@link #save}. After an interrupt it
         * returns without reading them.
         *
         * @return how many changed, or -1 when that isn't known
         */
        default int settle() {
            return -1;
        }
    }

    private static GitWorkFiles.Selection toRestore(GitWorkFiles w, List<String> paths, Undo undo) {
        GitWorkFiles.Selection s = w.toRestore(
                paths,
                undo == null ? Integer.MAX_VALUE : undo.maxFiles(),
                undo == null ? Long.MAX_VALUE : undo.maxBytes(),
                f -> {
                    // It may read the file.
                    Interrupted.check("git restore");
                    return undo != null && undo.changedSince(f);
                });
        // Hidden files aren't among them.
        for (String f : s.files()) {
            if (Spelling.inAnyProjectFolder(f)) {
                throw new OperationException(configMessage("restoring " + String.join(" ", paths), f, "restore it"));
            }
        }
        return s;
    }

    /**
     * Spec 227: stages the files an add covers, except hidden ones, each by its own name with {@code update-index}, which
     * takes files only: a folder that appears at a checked name is an error, never walked. {@code git add --dry-run} runs
     * first for git's own answers about paths it doesn't know or ignores.
     */
    private ProcessResult stage(
            List<String> paths, Predicate<String> hidden, Duration t, Map<String, String> env, GitClosing closing) {
        closing.locksIndex();
        GitWorkFiles.Add add = workFiles("add", hidden, t, env).toAdd(paths);
        if (add.refused() != null) {
            return add.refused();
        }
        GitWorkFiles.Selection s = add.files();
        List<String> here = new ArrayList<>(s.files());
        here.removeAll(new java.util.HashSet<>(s.gone()));
        // What leaves the index goes first, by name alone: its folder may be a file or a link by now.
        return changed(
                s,
                List.of(
                        new Step(List.of("update-index", "--force-remove", "--"), s.gone()),
                        new Step(List.of("update-index", "--add", "--remove", "--replace", "--"), here)),
                new ProcessResult(add.exitCode(), add.warnings(), false, add.warnings(), false, false, 0),
                "staged",
                "stage",
                hidden,
                t,
                env,
                closing);
    }

    /**
     * Spec 227: restores or unstages the files the request covers, except hidden ones, each by its own name. Before files on
     * disk change, {@code undo} saves them.
     */
    private ProcessResult restore(
            List<String> paths,
            boolean staged,
            Predicate<String> hidden,
            Undo undo,
            Duration t,
            Map<String, String> env,
            GitClosing closing) {
        GitWorkFiles w = workFiles("restore", hidden, t, env);
        List<String> known = new ArrayList<>(List.of("ls-files", "--error-unmatch"));
        if (staged
                && inTime(query(t, env, "rev-parse", "--verify", "--quiet", "HEAD"), LOOKING_AT_HEAD)
                                .exitCode()
                        == 0) {
            // A file whose deletion is staged is known too.
            known.add("--with-tree=HEAD");
        }
        known.add("--");
        ProcessResult refused = w.check(GitWorkFiles.with(known, paths), "Nothing was restored.\n")
                .refused();
        if (refused != null) {
            return refused;
        }
        if (staged) {
            // git reset of paths is restore --staged without its check that each path is still there, which fails where
            // a
            // file and a folder of one name take each other's place. It moves no branch and touches no file on disk.
            GitWorkFiles.Selection u = w.toUnstage(paths);
            return changed(
                    u,
                    List.of(new Step(List.of("reset", "-q", "--"), u.files())),
                    DONE,
                    "unstaged",
                    "unstage",
                    hidden,
                    t,
                    env,
                    closing);
        }
        GitWorkFiles.Selection s = toRestore(w, paths, undo);
        List<String> kept = new ArrayList<>(s.files());
        kept.removeAll(s.links());
        boolean saved = undo != null && !kept.isEmpty();
        if (saved) {
            undo.save(kept);
        }
        ProcessResult r;
        try {
            r = changed(
                    s,
                    List.of(new Step(List.of("restore", "--"), s.files())),
                    DONE,
                    "restored",
                    "restore",
                    hidden,
                    t,
                    env,
                    closing);
        } catch (RuntimeException e) {
            if (saved) {
                try {
                    settled(undo, kept, s, closing);
                } catch (RuntimeException x) {
                    // Why the restore ended counts, above all that the user stopped it.
                    e.addSuppressed(x);
                }
            }
            throw e;
        }
        if (saved) {
            settled(undo, kept, s, closing);
        }
        return s.tooBig().isEmpty()
                ? r
                : suffixed(
                        r,
                        "/undo can't bring back " + GitWorkFiles.names(s.tooBig()) + ": over " + (undo.maxBytes() >> 20)
                                + " MB, so it wasn't saved.\n");
    }

    private static void settled(Undo undo, List<String> kept, GitWorkFiles.Selection s, GitClosing closing) {
        closing.restored(
                undo.settle(), kept.size(), s.links().size() + s.tooBig().size());
    }

    /** The words of a step that has run, checked before JHarness's own lines come after them. */
    private ProcessResult checked(Predicate<String> hidden, ProcessResult r, Duration t, Map<String, String> env) {
        return hidden == null || r.output().isBlank()
                ? r
                : filterFor("check", hidden, left(t, System.nanoTime()), env, List.of())
                        .withoutHiddenNames(r);
    }

    private static final ProcessResult DONE = new ProcessResult(0, "", false, "", false, false, 0);

    /**
     * On macOS git composes accented letters in its arguments, so a name it listed as an index has it, decomposed, would
     * mean another entry. These names are git's own and go back as they are.
     */
    private static final List<String> NAMES_AS_LISTED = List.of("-c", "core.precomposeunicode=false");

    /** A git command and the files it gets. */
    private record Step(List<String> command, List<String> files) {}

    /** Runs the steps after {@code first}, whose exit code stands when they succeed, then says what was left out. */
    private ProcessResult changed(
            GitWorkFiles.Selection s,
            List<Step> steps,
            ProcessResult first,
            String done,
            String user,
            Predicate<String> hidden,
            Duration t,
            Map<String, String> env,
            GitClosing closing) {
        ProcessResult all = first;
        int before = 0;
        boolean onDisk = done.equals("restored");
        Duration step = onDisk ? stepTime(t) : t;
        // All commands that change files on disk share one time, however many the files need.
        long deadline = 0;
        for (Step command : steps) {
            for (List<String> group : GitWorkFiles.groups(command.files())) {
                List<String> args = new ArrayList<>(NAMES_AS_LISTED);
                args.addAll(command.command());
                args.addAll(group);
                closing.changesFiles(done);
                ProcessResult r;
                try {
                    if (!onDisk) {
                        r = runLocal(args, t, env, closing);
                    } else if (before == 0) {
                        deadline = System.nanoTime() + step.toNanos();
                        r = changeFiles(args, t, env, closing);
                    } else {
                        // Files are changed already, so the lookup has this time too.
                        long left = deadline - System.nanoTime();
                        if (left <= 0) {
                            throw new OutOfTime(step.toMillis(), "changing files");
                        }
                        r = runLocal(args, Duration.ofNanos(left), env, closing);
                    }
                } catch (OutOfTime e) {
                    if (before == 0) {
                        throw e;
                    }
                    // The groups before this one are done.
                    r = new ProcessResult(-1, "", false, "", false, true, 0);
                }
                all = prefixed(checked(hidden, r, t, env), all.full());
                if (r.exitCode() != 0) {
                    return before == 0 || r.timedOut() || GitClosing.killed(r)
                            ? all
                            : suffixed(
                                    all, "The first " + GitWorkFiles.count(before, "file") + " were " + done + ".\n");
                }
                before += group.size();
                closing.did(group.size());
            }
        }
        if (first.exitCode() != 0) {
            all = suffixed(
                    new ProcessResult(
                            first.exitCode(),
                            all.output(),
                            all.truncated(),
                            all.full(),
                            all.fullTruncated(),
                            all.timedOut(),
                            all.durationMs()),
                    before == 0
                            ? "Nothing was " + done + ".\n"
                            : "The other " + GitWorkFiles.count(before, "file") + (before == 1 ? " was " : " were ")
                                    + done + ".\n");
        }
        return suffixed(all, GitWorkFiles.leftOut(s, done, user));
    }

    /** Spec 227: a commit takes what is staged, the user's own hidden files too, and then says how many of those it holds. */
    private ProcessResult commit(
            List<String> args, Predicate<String> hidden, Duration t, Map<String, String> env, GitClosing closing) {
        // Only what HEAD was before tells whether a commit that ran out of time was made.
        closing.commitsOn(headBefore(env));
        long t0 = System.nanoTime();
        ProcessResult r = runLocal(args, t, env, closing);
        if (hidden == null) {
            return r;
        }
        boolean made = r.exitCode() == 0 || (r.timedOut() || GitClosing.killed(r)) && closing.committed();
        ProcessResult said = checked(hidden, r, t, env);
        if (!made && r.exitCode() != 1) {
            return said;
        }
        if (!made) {
            GitOutputFilter f =
                    filterFor("commit", hidden, t, env, filterOverrides(repoFilters(local(FILTER_QUERY, t, env))));
            int[] staged = f.count(GitOutputFilter.STAGED);
            if (staged == null || staged[0] > 0) {
                return said;
            }
            // git then prints a status for people to read; the agent gets the one that is read entry by entry.
            ProcessResult status = f.status(STATUS);
            String text = "Nothing is staged, so nothing was committed.\n" + status.full();
            return new ProcessResult(
                    r.exitCode(),
                    "Nothing is staged, so nothing was committed.\n" + status.output(),
                    status.truncated(),
                    text,
                    status.fullTruncated(),
                    false,
                    r.durationMs());
        }
        int[] n;
        try {
            n = filterFor("commit", hidden, left(t, t0), env, List.of()).count(GitOutputFilter.COMMITTED);
        } catch (OperationException e) {
            n = null; // out of time, but the commit is made
        }
        if (n == null) {
            return suffixed(
                    said,
                    "This commit's files couldn't all be listed, so it may hold files " + GitWorkFiles.HIDDEN
                            + ". Tell the user before anything is pushed.\n");
        }
        return n[1] == 0
                ? said
                : suffixed(
                        said,
                        GitWorkFiles.count(n[1], "file") + " in this commit " + (n[1] == 1 ? "is " : "are ")
                                + GitWorkFiles.HIDDEN + " (the deny list, or a credential file): already staged, not by"
                                + " api.git, which can't. Tell the user before anything is pushed.\n");
    }

    /** HEAD before a commit; unknown when git fails for its own reasons, which the commit then gives. */
    private GitClosing.Head headBefore(Map<String, String> env) {
        ProcessResult r =
                inTime(query(checkTime(), env, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"), LOOKING_AT_HEAD);
        return r.exitCode() == 0
                ? new GitClosing.Head(true, null, r.full().strip())
                : saidNo(r) ? new GitClosing.Head(true, null, null) : GitClosing.Head.UNKNOWN;
    }

    private void refuseOffline(String op) {
        if (offline) {
            throw new OperationException("offline mode: git " + op + " needs the network");
        }
    }

    /** The remote's URL as git will use it (after {@code insteadOf}); it must be HTTPS (AC-03). */
    String remoteUrl(String remote, boolean push, Duration t) {
        List<String> argv = new ArrayList<>(HARDENING);
        argv.addAll(push ? List.of("remote", "get-url", "--push", remote) : List.of("remote", "get-url", remote));
        ProcessResult r = inTime(local(argv, t, env()), "looking up the remote \"" + remote + "\"");
        if (r.exitCode() != 0) {
            throw new GitSaid("no remote named \"" + remote + "\" (", r, ")");
        }
        String url = r.full().strip();
        if (!url.regionMatches(true, 0, "https://", 0, 8)) {
            throw new RemoteAt(remote, url, "git network operations use https:// remotes only");
        }
        // Spec 134: a user name or password in the URL is a credential JHarness neither knows nor redacts; tokens come
        // from git.credentials.
        int at = url.indexOf('@');
        int slash = url.indexOf('/', 8);
        if (at >= 0 && (slash < 0 || at < slash)) {
            throw new OperationException("remote \"" + remote
                    + "\"'s URL has a user name or password in it; JHarness sends only tokens mapped in"
                    + " git.credentials. The user removes it with git remote set-url " + remote + " "
                    + withoutUserInfo(url));
        }
        return url;
    }

    /** A URL fit to show: any {@code user:password@} before the host is dropped. */
    static String withoutUserInfo(String url) {
        int scheme = url.indexOf("://");
        int start = scheme < 0 ? 0 : scheme + 3;
        int slash = url.indexOf('/', start);
        int at = url.lastIndexOf('@', slash < 0 ? url.length() : slash);
        return at >= start ? url.substring(0, start) + url.substring(at + 1) : url;
    }

    /** The remote's URL parsed; one Java can't parse is refused rather than guessed at. */
    private static URI uri(String remote, String url) {
        try {
            return new URI(url);
        } catch (java.net.URISyntaxException e) {
            throw new OperationException((remote == null ? "the remote" : "remote \"" + remote + "\"")
                    + "'s URL isn't a valid URL (" + e.getReason() + ")");
        }
    }

    /** Repo-scope keys from {@link #RISKY_QUERY} other than filters, which are overridden instead (AC-04). */
    static List<String> riskyRepoKeys(ProcessResult r) {
        inTime(r, SETTINGS);
        if (r.exitCode() == 1 && r.full().isBlank()) {
            return List.of();
        }
        if (r.exitCode() != 0) {
            throw new GitSaid("git config failed (exit " + r.exitCode() + "): ", r, "");
        }
        List<String> keys = new ArrayList<>();
        for (String line : r.full().split("\n")) {
            int tab = line.indexOf('\t');
            if (tab >= 0
                    && REPO_SCOPES.contains(line.substring(0, tab))
                    && !line.substring(tab + 1).startsWith("filter.")) {
                keys.add(line.substring(tab + 1).strip());
            }
        }
        return keys;
    }

    static final List<String> RISKY_QUERY =
            concat(HARDENING, List.of("config", "--show-scope", "--name-only", "--get-regexp", RISKY_KEYS));

    /**
     * {@code GIT_CONFIG_*} entries for a network operation (AC-05, AC-06): the proxy with its
     * credentials, Basic proxy auth, and at most one {@code extraHeader}: the most specific key's token, scoped to the remote's URL (spec 134).
     */
    List<Map.Entry<String, String>> networkConfig(ChildSandbox.ProxyRoute route, String url) {
        List<Map.Entry<String, String>> c = new ArrayList<>();
        c.add(Map.entry(
                "http.proxy", "http://" + route.user() + ":" + route.password() + "@127.0.0.1:" + route.port()));
        c.add(Map.entry("http.proxyAuthMethod", "basic"));
        // Spec 134: one token at most, the most specific key's for this URL, and git sends it only to this URL and
        // below it.
        String token = tokenFor(url);
        if (token != null) {
            // Spec 173: the header the URL's git host takes (Basic x-access-token, Bitbucket Cloud's x-token-auth, Data
            // Center's Bearer).
            Forge f = forges.forHost(gitTarget(url).host());
            c.add(Map.entry(
                    "http." + url + ".extraHeader",
                    "Authorization: " + (f == null ? "Basic " + basic(token) : f.gitAuthorization(token))));
        }
        c.addAll(extraConfig);
        return c;
    }

    /** Spec 134: the token of the most specific key that covers the URL, or null. */
    String tokenFor(String url) {
        Map.Entry<GitCredentials.Key, String> e = GitCredentials.best(byKey, gitTarget(url));
        return e == null ? null : e.getValue();
    }

    /**
     * Spec 134: the {@code git.credentials} target of an https URL. Spec 173: on a host with an adapter, the repository that
     * adapter finds in the URL, so Bitbucket Data Center's {@code https://HOST/scm/PROJECT/REPO.git} is {@code HOST/PROJECT/REPO}
     * for git as for its pull requests; anything the adapter doesn't take falls back to the URL's own path.
     */
    GitCredentials.Target gitTarget(String url) {
        URI u = uri(null, url);
        GitCredentials.Target t = GitCredentials.Target.of(u);
        Forge f = forges.forHost(t.host());
        // Spec 134: a path that isn't plain names matches host keys only. The adapter reads only a plain one, and on
        // Data Center one whose only other part is a leading ~USER owner.
        if (f != null && (t.owner() != null || f == BitbucketDataCenterForge.INSTANCE && personalPlain(u))) {
            try {
                return f.repository(GitRemote.parse(url)).target();
            } catch (IllegalArgumentException e) {
                return t;
            }
        }
        return t;
    }

    /** Whether a Data Center URL reads as plain names once its {@code /scm/~USER} owner loses its {@code ~}. */
    private static boolean personalPlain(URI u) {
        String path = u.getRawPath();
        if (path == null || !path.startsWith("/scm/~")) {
            return false;
        }
        URI without = u.resolve("/scm/" + path.substring("/scm/~".length()));
        return GitCredentials.Target.of(without).owner() != null;
    }

    static String basic(String token) {
        return java.util.Base64.getEncoder()
                .encodeToString(("x-access-token:" + token).getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    /** @param begins called right before git goes to the remote */
    private ProcessResult runNetwork(String op, List<String> args, Duration t, GitClosing closing, Runnable begins) {
        refuseOffline(op);
        ChildSandbox.ProxyRoute route = runner.sandbox().route();
        if (route == null) {
            throw new OperationException("git " + op + " needs the egress proxy, and this session has none");
        }
        Map<String, String> env = new java.util.HashMap<>(op.equals("clone") ? ENV : env());
        List<String> argv = new ArrayList<>(HARDENING);
        argv.addAll(NETWORK);
        String url;
        if (!op.equals("clone")) {
            List<String> risky = riskyRepoKeys(local(RISKY_QUERY, t, env()));
            if (!risky.isEmpty()) {
                throw new OperationException("the repository's own config sets " + String.join(", ", risky)
                        + ", which git network operations don't allow; remove it from .git/config");
            }
            url = remoteUrl(remoteArg(args), op.equals("push"), t);
            argv.addAll(filterOverrides(repoFilters(local(FILTER_QUERY, t, env()))));
        } else {
            url = args.get(args.indexOf("--") + 1);
        }
        closing.goesTo(url);
        argv.addAll(args);
        env.put("GIT_ASKPASS", "");
        List<Map.Entry<String, String>> config = networkConfig(route, url);
        env.put("GIT_CONFIG_COUNT", Integer.toString(config.size()));
        for (int i = 0; i < config.size(); i++) {
            env.put("GIT_CONFIG_KEY_" + i, config.get(i).getKey());
            env.put("GIT_CONFIG_VALUE_" + i, config.get(i).getValue());
        }
        List<String> secrets = new ArrayList<>();
        tokens.values().forEach(tok -> {
            secrets.add(tok);
            secrets.add(basic(tok));
        });
        // Seatbelt now and then refuses the first connect to the proxy port with EPERM (about 3% of
        // runs on macOS 14). Nothing reached the proxy then, so the run is safe to repeat.
        String refused = "Failed to connect to 127.0.0.1 port " + route.port() + " ";
        Map<String, String> fixed = Map.copyOf(env);
        begins.run();
        return runner.retryingProxyRefusals(
                git.name(),
                t,
                r -> r.full().contains(refused) || ProcessRunner.proxyRefused(r.full(), route.port()),
                left -> runner.run(
                        git,
                        argv,
                        workspace.root(),
                        left,
                        fixed,
                        new ChildSandbox.Grants(List.of(), true).withReads(ChildSandbox.Reads.DENIED_FILES),
                        secrets,
                        ProcessRunner.Ending.ASK_FIRST));
    }

    static final int PROXY_CONNECT_ATTEMPTS = ProcessRunner.PROXY_ATTEMPTS;

    /** The remote name in fetch, pull or push argv: the first argument that isn't an option, after the op. */
    private static String remoteArg(List<String> args) {
        return args.stream().skip(1).filter(x -> !x.startsWith("-")).findFirst().orElse("origin");
    }

    /**
     * The local branches by name, one a line: {@code * } before the current one, {@code + } before one checked out in
     * another worktree, two spaces before the rest, as {@code git branch --list} marks them.
     */
    static final List<String> BRANCH_LIST = List.of(
            "for-each-ref",
            "--format=%(if)%(HEAD)%(then)* %(else)%(if)%(worktreepath)%(then)+ %(else)  %(end)%(end)%(refname:lstrip=2)",
            "--sort=refname",
            "refs/heads/");

    /**
     * The branch list without {@code git branch}, which would sort by the repository's {@code branch.sort}
     * (a signature check among them). A detached HEAD gets a first line {@code * (HEAD detached at <short sha>)} from two
     * typed queries; git itself may name a ref there ("detached at/from <name>", "(no branch, rebasing X)").
     */
    private ProcessResult branchList(List<String> args, Duration t, Map<String, String> env) {
        ProcessResult r = query(t, env, args.toArray(String[]::new));
        if (r.exitCode() != 0
                || inTime(query(t, env, "symbolic-ref", "-q", "HEAD"), LOOKING_AT_HEAD)
                                .exitCode()
                        != 1) {
            return r;
        }
        ProcessResult h = inTime(query(t, env, "rev-parse", "--short", "HEAD"), LOOKING_AT_HEAD);
        String sha = h.full().strip();
        if (h.exitCode() != 0 || !sha.matches("[0-9a-f]{4,64}")) {
            return r;
        }
        return prefixed(r, "* (HEAD detached at " + sha + ")\n");
    }

    public ProcessResult run(ObjectNode req) {
        return run(req, null);
    }

    /**
     * Spec 216 (D-250): as {@link #run(ObjectNode)}, with {@code status}, {@code diff} and {@code show} leaving out every path
     * {@code hidden} hides (the file policy's {@code hidden}: a workspace-relative path, or an absolute one outside the
     * workspace); null leaves the output as git wrote it.
     */
    public ProcessResult run(ObjectNode req, Predicate<String> hidden) {
        return run(req, hidden, null);
    }

    /** Spec 227: as {@link #run(ObjectNode, Predicate)}; {@code undo} (or null) saves the files a restore changes. */
    public ProcessResult run(ObjectNode req, Predicate<String> hidden, Undo undo) {
        return run(req, hidden, undo, l -> {});
    }

    /**
     * What a call left behind that its result doesn't reach the agent with, or that {@code /undo} can't bring back.
     *
     * @param stopped whether the user stopped the call
     * @param files whether it may have changed files on disk that {@code /undo} has no copy of
     * @param user for a stopped call, what there is to say of it, in words for the user; may be empty
     * @param agent the same for the agent
     * @param signIn how the user fixes a sign-in that the remote refused, told by git's own words; null for another end
     */
    public record Left(String op, boolean stopped, boolean files, String user, String agent, CredentialHint signIn) {

        Left(String op, boolean stopped, boolean files, String user, String agent) {
            this(op, stopped, files, user, agent, null);
        }

        private Left with(CredentialHint hint) {
            return new Left(op, stopped, files, user, agent, hint);
        }
    }

    /**
     * As {@link #run(ObjectNode, Predicate, Undo)}.
     *
     * @param left gets what the call left, once, however it ends: before {@link Interrupted} is thrown for one that the user
     *     stopped, by when git has ended
     */
    public ProcessResult run(
            ObjectNode req, Predicate<String> hidden, Undo undo, java.util.function.Consumer<Left> left) {
        GitClosing closing = closing(req, hidden);
        boolean told = false;
        try {
            ProcessResult[] own = new ProcessResult[1];
            ProcessResult r = run(req, hidden, undo, closing, own);
            told = true;
            left.accept(closing.ended(own[0]).with(credentialHint(req, own[0])));
            return r;
        } catch (Interrupted e) {
            // Its lookups are the only git that still runs, and they change nothing.
            boolean interrupted = Thread.interrupted();
            try {
                told = true;
                left.accept(closing.stopped(repositoryAfterAStop()));
            } finally {
                if (interrupted) {
                    Thread.currentThread().interrupt();
                }
            }
            throw e;
        } finally {
            if (!told) {
                left.accept(closing.failed());
            }
        }
    }

    /** @param git gets git's own result, with nothing replaced */
    private ProcessResult run(
            ObjectNode req, Predicate<String> hidden, Undo undo, GitClosing closing, ProcessResult[] git) {
        long t0 = System.nanoTime();
        ProcessResult own = telling(hidden, () -> run0(req, hidden, undo, closing));
        git[0] = own;
        ProcessResult r = own;
        boolean lists = LISTING.contains(op(req));
        if (hidden != null && (lists || NAMING.contains(op(req)))) {
            GitOutputFilter f = filterFor(op(req), hidden, left(closing.time(), t0), env(), List.of())
                    .remote(closing.address(), closing.cloneFolder(), closing.remotesWords())
                    .asked(refsOf(req));
            r = lists && own.exitCode() == 0 ? f.withoutHiddenMessages(r) : f.withoutHiddenNames(r);
        }
        // Last, as a call without time left has none to check these lines, which name no file.
        return suffixed(r, closing.lines(own));
    }

    /** The branches and tags that a request to a remote or to switch names. */
    private static List<String> refsOf(ObjectNode req) {
        return java.util.stream.Stream.of("ref", "branch")
                .map(f -> req.path(f).asText())
                .filter(v -> !v.isEmpty())
                .toList();
    }

    /** What is left of a call's time for checking its output: a second at least, so that a call that used it all can say why. */
    private static Duration left(Duration t, long t0) {
        Duration left = t.minusNanos(System.nanoTime() - t0);
        Duration least = Duration.ofSeconds(1);
        return left.compareTo(least) < 0 ? least : left;
    }

    /**
     * Ops whose output is git's words, and a server's, as they are, with no file text. The output of the others is checked
     * where it is made, as JHarness's own lines follow it.
     */
    static final Set<String> NAMING = Set.of("switch", "pull", "fetch", "push", "clone");

    /** Ops that list commits or branches, so only a message of git's among them can name a file. */
    private static final Set<String> LISTING = Set.of("log", "branch");

    private ProcessResult run0(ObjectNode req, Predicate<String> hidden, Undo undo, GitClosing closing) {
        if (op(req).equals("pr")) {
            throw new OperationException("git pr opens a pull request through GitHub, not git");
        }
        if (PULL_READS.contains(op(req))) {
            throw new OperationException("git " + op(req) + " reads pull requests through the host's API, not git");
        }
        List<String> args = args(req);
        if (op(req).equals("pull")) {
            return pull(req, hidden, closing);
        }
        if (NETWORK_OPS.contains(op(req))) {
            if (op(req).equals("clone")) {
                closing.clones(workspace.root().resolve(args.getLast()), args.getLast());
            }
            return runNetwork(op(req), args, CallTimeout.of(req, timeout, max), closing, closing::begins);
        }
        Duration t = CallTimeout.of(req, timeout, max);
        Map<String, String> env = env();
        if (op(req).equals("restore") && !bool(req, "staged")) {
            refuseConfigRestore(pathsOf(args), env, hidden);
        }
        if (op(req).equals("add")) {
            return stage(pathsOf(args), hidden, t, env, closing);
        }
        if (op(req).equals("restore")) {
            return restore(pathsOf(args), bool(req, "staged"), hidden, undo, t, env, closing);
        }
        if (op(req).equals("commit")) {
            return commit(args, hidden, t, env, closing);
        }
        if (op(req).equals("branch")) {
            return branchList(args, t, env);
        }
        if (op(req).equals("switch") && bool(req, "update")) {
            return switchUpdate(args.get(args.size() - 1), t, env, hidden, closing);
        }
        if (op(req).equals("switch") && !bool(req, "create")) {
            return plainSwitch(args.get(args.size() - 1), t, env, hidden, closing);
        }
        if (op(req).equals("switch")) {
            closing.makesBranch(args.getLast());
            return changeFiles(args, t, env, closing);
        }
        if (hidden != null && FILTERED.contains(op(req))) {
            return filtered(req, args, hidden, t, env);
        }
        return runLocal(args, t, env, closing);
    }

    /**
     * Spec 216: a status, diff or show through {@link GitOutputFilter}, every git run of it with the repository's filter
     * drivers off and {@code diff.relative} off (paths from the top, as the exclusions name them), all within the call's
     * time.
     */
    private ProcessResult filtered(
            ObjectNode req, List<String> args, Predicate<String> hidden, Duration t, Map<String, String> env) {
        List<String> filters = filterOverrides(repoFilters(local(FILTER_QUERY, t, env)));
        String op = op(req);
        GitOutputFilter f = filterFor(op, hidden, t, env, filters);
        String rev = req.hasNonNull("rev") ? req.get("rev").asText() : null;
        return switch (op) {
            case "status" -> f.status(args);
            case "diff" -> f.diff(args, rev);
            default -> f.show(args, rev);
        };
    }

    /** Spec 216: a filter whose git runs share the call's time {@code t}, with these filter-driver overrides. */
    private GitOutputFilter filterFor(
            String op, Predicate<String> hidden, Duration t, Map<String, String> env, List<String> filters) {
        return new GitOutputFilter(gitFor(op, t, env, filters), hidden, workspace.root(), runner.outputChars());
    }

    private GitOutputFilter.Git gitFor(String op, Duration t, Map<String, String> env, List<String> filters) {
        long deadline = System.nanoTime() + t.toNanos();
        return new GitOutputFilter.Git() {
            @Override
            public ProcessRunner.Separate run(boolean literal, List<String> a) {
                long left = deadline - System.nanoTime();
                if (left <= 0) {
                    throw new OperationException("git " + op + " ran out of time (" + t.toMillis() + " ms)");
                }
                List<String> argv = new ArrayList<>(literal ? HARDENING : HARDENING_MAGIC);
                argv.addAll(filters);
                argv.addAll(a);
                return runner.runSeparate(
                        git,
                        argv,
                        workspace.root(),
                        Duration.ofNanos(left),
                        env,
                        LOCAL,
                        ProcessRunner.Ending.ASK_FIRST);
            }

            @Override
            public long deadline() {
                return deadline;
            }
        };
    }

    /** Lists every {@code filter.*} key with the scope it comes from. Exit 1 means none. */
    static final List<String> FILTER_QUERY =
            concat(HARDENING, List.of("config", "--show-scope", "--name-only", "--get-regexp", "^filter\\."));

    /** Scopes that come from the repository rather than the user (D-052). */
    private static final Set<String> REPO_SCOPES = Set.of("local", "worktree");

    /**
     * The filter drivers the repository's own config defines, from {@link #FILTER_QUERY} output
     * ({@code local<TAB>filter.<driver>.<key>} lines). Driver names may contain dots.
     */
    static Set<String> repoFilters(ProcessResult r) {
        inTime(r, SETTINGS);
        if (r.exitCode() == 1 && r.full().isBlank()) {
            return Set.of();
        }
        if (r.exitCode() != 0) {
            throw new GitSaid("git config failed (exit " + r.exitCode() + "): ", r, "");
        }
        Set<String> drivers = new java.util.TreeSet<>();
        for (String line : r.full().split("\n")) {
            int tab = line.indexOf('\t');
            if (tab < 0 || !REPO_SCOPES.contains(line.substring(0, tab))) {
                continue;
            }
            String key = line.substring(tab + 1).strip();
            int last = key.lastIndexOf('.');
            if (key.startsWith("filter.") && last > "filter.".length()) {
                drivers.add(key.substring("filter.".length(), last));
            }
        }
        return drivers;
    }

    /** Empty {@code clean}, {@code smudge} and {@code process} turn a driver off (AC-01). */
    static List<String> filterOverrides(Set<String> drivers) {
        List<String> a = new ArrayList<>();
        for (String d : drivers) {
            for (String k : List.of("clean=", "smudge=", "process=", "required=false")) {
                a.addAll(List.of("-c", "filter." + d + "." + k));
            }
        }
        return a;
    }

    /** {@link #ENV}, plus {@code GIT_WORK_TREE} when the workspace is the repository root (AC-03). */
    Map<String, String> env() {
        if (!java.nio.file.Files.exists(workspace.root().resolve(".git"), NOFOLLOW_LINKS)) {
            return ENV;
        }
        Map<String, String> e = new java.util.HashMap<>(ENV);
        e.put("GIT_WORK_TREE", workspace.root().toString());
        return Map.copyOf(e);
    }

    private static List<String> concat(List<String> a, List<String> b) {
        List<String> r = new ArrayList<>(a);
        r.addAll(b);
        return List.copyOf(r);
    }

    /** Result as the JSON string {@code api.git} returns. */
    public static String toJson(ProcessResult r) {
        return toJson(r, null);
    }

    /** Spec 134: with {@code hint}, how the user fixes the failure (a missing or refused token), when there is one. */
    public static String toJson(ProcessResult r, String hint) {
        ObjectNode o = Json.object()
                .put("exitCode", r.exitCode())
                .put("output", r.output())
                .put("truncated", r.truncated())
                .put("timedOut", r.timedOut())
                .put("durationMs", r.durationMs());
        if (hint != null) {
            o.put("hint", hint);
        }
        return Json.write(o);
    }

    private static boolean bool(ObjectNode req, String f) {
        JsonNode n = req.get(f);
        if (n == null) {
            return false;
        }
        if (!n.isBoolean()) {
            throw new OperationException("\"" + f + "\" must be true or false");
        }
        return n.asBoolean();
    }

    private static void rev(List<String> a, ObjectNode req, boolean required) {
        JsonNode r = req.get("rev");
        if (r == null) {
            if (required) {
                throw new OperationException("\"rev\" is required");
            }
            return;
        }
        if (!r.isTextual()
                || !r.asText().matches(REV)
                || r.asText().contains("..") && r.asText().startsWith(".")) {
            throw new OperationException(
                    "\"rev\" must be a branch, tag, hash or range such as main..HEAD, not an option");
        }
        a.add(r.asText());
    }

    private void paths(List<String> a, ObjectNode req, boolean required) {
        JsonNode p = req.get("paths");
        if (p == null) {
            if (required) {
                throw new OperationException("\"paths\" is required");
            }
            return;
        }
        if (!p.isArray() || p.isEmpty() && required) {
            throw new OperationException("\"paths\" must be a list of workspace paths");
        }
        List<String> rel = new ArrayList<>();
        for (JsonNode n : p) {
            if (!n.isTextual()) {
                throw new OperationException("\"paths\" must be strings");
            }
            Path real = workspace.resolve(n.asText());
            rel.add(workspace.relative(real));
        }
        if (!rel.isEmpty()) {
            a.add("--");
            a.addAll(rel);
        }
    }
}
