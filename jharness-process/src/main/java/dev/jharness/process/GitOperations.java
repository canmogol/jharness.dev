package dev.jharness.process;

import java.net.URI;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import dev.jharness.events.Json;
import dev.jharness.security.Operation;
import dev.jharness.security.Workspace;

/**
 * Typed git operations (D-008, D-039, D-055). Requests are JSON objects such as
 * {@code {"op":"diff","staged":true,"paths":["src"]}}; free-form arguments are never accepted.
 * {@code fetch}, {@code pull}, {@code push} and {@code clone} reach HTTPS remotes through the egress
 * proxy only (spec 017); the rest never touch the network.
 */
public final class GitOperations {

    /**
     * Prefix on every call: no hooks, no fsmonitor, no transports, no pager, no signing or signature
     * checks (they run {@code gpg.program}), no submodule recursion, no background maintenance,
     * literal pathspecs (spec 015).
     */
    static final List<String> HARDENING = List.of(
            "-c", "core.hooksPath=/dev/null",
            "-c", "core.fsmonitor=false",
            "-c", "protocol.allow=never",
            "-c", "protocol.ext.allow=never",
            "-c", "core.pager=cat",
            "-c", "credential.helper=",
            "-c", "commit.gpgSign=false",
            "-c", "tag.gpgSign=false",
            "-c", "log.showSignature=false",
            "-c", "submodule.recurse=false",
            "-c", "gc.auto=0",
            "-c", "maintenance.auto=false",
            "--no-pager",
            "--literal-pathspecs");

    static final Map<String, String> ENV = Map.of(
            "GIT_CONFIG_NOSYSTEM", "1",
            "GIT_TERMINAL_PROMPT", "0",
            "GIT_OPTIONAL_LOCKS", "0");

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
            Map.entry("pr", Set.of("title", "body", "base", "head", "draft", "remote")));

    private static final Set<String> WRITES = Set.of("add", "commit", "restore", "pull", "push", "clone", "switch", "pr");

    /** Spec 114: the host whose {@code git.credentials} token opens pull requests, and the API it is sent to. */
    public static final String GITHUB = "github.com";
    /** A GitHub owner or repository name. */
    private static final String GITHUB_NAME = "[A-Za-z0-9_.-]{1,100}";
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

    /** Repository config keys that make git run a program, ask for secrets or change transports (AC-04). */
    static final String RISKY_KEYS = "^(filter|credential|protocol)\\.|^core\\.(askpass|sshcommand)$|^http\\..*cookiefile$"
            + "|^remote\\..*\\.(uploadpack|receivepack)$";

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
    private final List<Map.Entry<String, String>> extraConfig;

    public GitOperations(ProcessRunner runner, Executable git, Workspace workspace, Duration timeout) {
        this(runner, git, workspace, timeout, Duration.ofMinutes(10));
    }

    /** @param max the most {@code timeoutMs} may ask for (D-028) */
    public GitOperations(ProcessRunner runner, Executable git, Workspace workspace, Duration timeout, Duration max) {
        this(runner, git, workspace, timeout, max, false, Map.of());
    }

    /**
     * @param offline refuse network operations at once (D-033, D-055)
     * @param tokens host (optionally {@code host:port}) to token, from the user's {@code git.credentials} (AC-06)
     */
    public GitOperations(ProcessRunner runner, Executable git, Workspace workspace, Duration timeout, Duration max, boolean offline,
            Map<String, String> tokens) {
        this(runner, git, workspace, timeout, max, offline, tokens, List.of());
    }

    /**
     * @param extraConfig more {@code GIT_CONFIG_*} entries for network operations. Only tests and the
     *     smoke binary pass any (a CA file for their local HTTPS server); sessions never do
     */
    public GitOperations(ProcessRunner runner, Executable git, Workspace workspace, Duration timeout, Duration max, boolean offline,
            Map<String, String> tokens, List<Map.Entry<String, String>> extraConfig) {
        this.offline = offline;
        this.tokens = Map.copyOf(tokens);
        this.extraConfig = List.copyOf(extraConfig);
        if (!git.name().equals("git")) {
            throw new IllegalArgumentException("not git: " + git);
        }
        this.runner = runner;
        this.git = git;
        this.workspace = workspace;
        this.timeout = timeout;
        this.max = max;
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
            throw new OperationException("git op must be one of " + String.join(", ", new java.util.TreeSet<>(FIELDS.keySet())));
        }
        return op.asText();
    }

    /** The argv after the hardening prefix, validated. Exposed for tests. */
    List<String> args(ObjectNode req) {
        String op = op(req);
        for (Iterator<String> it = req.fieldNames(); it.hasNext(); ) {
            String f = it.next();
            if (!f.equals("op") && !f.equals(CallTimeout.FIELD) && !FIELDS.get(op).contains(f)) {
                List<String> takes = new ArrayList<>(new java.util.TreeSet<>(FIELDS.get(op)));
                takes.add(CallTimeout.FIELD);
                throw new OperationException("git " + op + " does not take \"" + f + "\" (takes: " + String.join(", ", takes) + ")");
            }
        }
        List<String> a = new ArrayList<>();
        switch (op) {
            case "status" -> {
                a.addAll(List.of("status", "--porcelain=v1", "--branch", "--ignore-submodules=all"));
                paths(a, req, false);
            }
            case "diff" -> {
                a.addAll(List.of("diff", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all"));
                if (bool(req, "staged")) {
                    a.add("--staged");
                }
                if (bool(req, "stat")) {
                    a.add("--stat");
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
                if (bool(req, "oneline")) {
                    a.add("--oneline");
                }
                rev(a, req, false);
                paths(a, req, false);
            }
            case "show" -> {
                a.addAll(List.of("show", "--no-color", "--no-ext-diff", "--no-textconv"));
                if (bool(req, "stat")) {
                    a.add("--stat");
                }
                rev(a, req, true);
            }
            case "branch" -> a.addAll(List.of("branch", "--list", "--no-color"));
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
                a.addAll(List.of("pull", "--ff-only", "--no-rebase", "--no-recurse-submodules", "--no-edit", remote(req)));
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
                boolean create = bool(req, "create");
                boolean update = bool(req, "update");
                if (create && update) {
                    throw new OperationException("\"update\" fast-forwards an existing branch to its upstream; it can't be used with \"create\"");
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
            default -> throw new AssertionError(op);
        }
        return a;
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
        if (!v.matches(REF) || v.contains("..") || v.endsWith("/") || v.endsWith(".") || v.endsWith(".lock") || v.contains("//")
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
        if (!t.isTextual() || required && t.asText().isBlank() || t.asText().length() > max || t.asText().indexOf('\0') >= 0) {
            throw new OperationException("\"" + field + "\" must be text of at most " + max + " characters");
        }
        return t.asText();
    }

    /** Spec 114: a pull request to open, checked, with the repository from the remote's push URL. */
    public record PullRequest(String owner, String repo, String title, String body, String base, String head, boolean draft) {
        public String repository() {
            return owner + "/" + repo;
        }
    }

    /**
     * Spec 114: checks a {@code pr} request and finds its repository and head branch. The remote's push URL must be
     * {@code https://github.com/OWNER/REPO(.git)}; the head defaults to the current branch.
     */
    public PullRequest pullRequest(ObjectNode req) {
        if (!op(req).equals("pr")) {
            throw new IllegalArgumentException("not a pr request");
        }
        args(req);
        refuseOffline("pr");
        if (!tokens.containsKey(GITHUB)) {
            throw new OperationException("opening a pull request needs a GitHub token: add \"git\": {\"credentials\": {\"github.com\": \"GITHUB_TOKEN\"}}"
                    + " to ~/.jharness/settings.json and GITHUB_TOKEN=... to ~/.jharness/secrets");
        }
        Duration t = CallTimeout.of(req, timeout, max);
        String remote = remote(req);
        URI url = URI.create(remoteUrl(remote, true, t));
        String path = url.getPath() == null ? "" : url.getPath().replaceAll("/+$", "").replaceAll("\\.git$", "");
        String[] parts = path.startsWith("/") ? path.substring(1).split("/") : new String[0];
        if (!GITHUB.equalsIgnoreCase(url.getHost()) || url.getPort() != -1 || parts.length != 2 || !parts[0].matches(GITHUB_NAME)
                || !parts[1].matches(GITHUB_NAME) || parts[1].equals(".") || parts[1].equals("..")) {
            throw new OperationException("remote \"" + remote + "\" is " + url + "; pull requests need a https://github.com/OWNER/REPO remote");
        }
        String head = branch(req, "head", false);
        if (head == null) {
            ProcessResult r = runner.run(git, concat(HARDENING, List.of("rev-parse", "--abbrev-ref", "HEAD")), workspace.root(), t, env());
            head = r.full().strip();
            if (r.exitCode() != 0 || head.equals("HEAD") || !head.matches(REF)) {
                throw new OperationException("no current branch to open a pull request from; pass \"head\" or switch to a branch");
            }
        }
        String base = branch(req, "base", true);
        if (head.equals(base)) {
            throw new OperationException("\"head\" and \"base\" are both " + base + "; push the work to another branch first");
        }
        return new PullRequest(parts[0], parts[1], text(req, "title", TITLE_MAX, true), text(req, "body", BODY_MAX, false), base, head,
                bool(req, "draft"));
    }

    /** The time a request may take: its {@code timeoutMs}, within the limit, or the default. */
    public Duration timeout(ObjectNode req) {
        return CallTimeout.of(req, timeout, max);
    }

    /**
     * Spec 114: switching to a branch whose {@code .jharness/} differs from the current commit's would change project
     * configuration, which the agent can't change (D-041); the user switches then.
     */
    private void refuseConfigChange(String rev, String doing, String verb, Duration t, Map<String, String> env) {
        String changed = configChange(rev, t, env);
        if (changed != null) {
            throw new OperationException(configMessage(doing, changed, verb));
        }
    }

    private static String configMessage(String doing, String changed, String verb) {
        return doing + " would change .jharness/ (" + changed + "), JHarness project configuration, which the agent can't change; ask the user to " + verb;
    }

    /** The first file under {@code .jharness/} that differs between HEAD and {@code rev}, or null when none does. */
    private String configChange(String rev, Duration t, Map<String, String> env) {
        ProcessResult d = runner.run(git, concat(HARDENING, List.of("diff", "--name-only", "--no-ext-diff", "--no-textconv", "HEAD", rev,
                "--", ".jharness")), workspace.root(), t, env);
        if (d.exitCode() != 0) {
            // No HEAD yet (or no such rev): everything the target holds under .jharness/ would be new.
            d = runner.run(git, concat(HARDENING, List.of("ls-tree", "-r", "--name-only", rev, "--", ".jharness")), workspace.root(), t, env);
            if (d.exitCode() != 0) {
                return null;
            }
        }
        return d.full().isBlank() ? null : d.full().strip().lines().findFirst().orElse("");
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

    /** Runs a read-only git query; the result is checked by the caller. */
    private ProcessResult query(Duration t, Map<String, String> env, String... args) {
        return runner.run(git, concat(HARDENING, List.of(args)), workspace.root(), t, env);
    }

    /** The commit a full ref name points at, or null when there is no such ref. */
    private String commitOf(String ref, Duration t, Map<String, String> env) {
        ProcessResult r = query(t, env, "rev-parse", "--verify", "--quiet", ref + "^{commit}");
        String h = r.full().strip();
        return r.exitCode() == 0 && h.matches("[0-9a-f]{40,64}") ? h : null;
    }

    /**
     * Spec 136: what {@code switch} with {@code update} would move, from local refs only (no fetch): null when there is
     * no local branch (git then makes it from the remote branch, as a plain switch does). Refuses a branch with no
     * remote upstream, an upstream not fetched, and a branch that isn't an ancestor of its upstream.
     */
    FastForward fastForward(String branch, Duration t, Map<String, String> env) {
        String local = "refs/heads/" + branch;
        String from = commitOf(local, t, env);
        if (from == null) {
            return null;
        }
        ProcessResult u = query(t, env, "for-each-ref", "--format=%(upstream)", local);
        String upstream = u.exitCode() == 0 ? u.full().strip() : "";
        if (upstream.isEmpty() || upstream.contains("\n")) {
            throw new OperationException(branch + " has no upstream branch, so \"update\" has nothing to fast-forward to; switch without update,"
                    + " or push it with setUpstream first");
        }
        if (!upstream.startsWith("refs/remotes/")) {
            throw new OperationException(branch + "'s upstream is " + upstream + ", not a remote branch; \"update\" fast-forwards to remote branches only");
        }
        String name = upstream.substring("refs/remotes/".length());
        String to = commitOf(upstream, t, env);
        if (to == null) {
            throw new OperationException(branch + "'s upstream " + name + " isn't here yet; fetch it first (api.git({op: \"fetch\"}))");
        }
        if (from.equals(to)) {
            return new FastForward(branch, upstream, from, to, 0);
        }
        int ahead = count(to + ".." + from, t, env);
        if (ahead != 0) {
            throw new OperationException(branch + " has " + ahead + (ahead == 1 ? " commit" : " commits") + " that " + name + " doesn't have;"
                    + " \"update\" only fast-forwards, so it moved nothing. Switch without update, then merge or pull, or ask the user");
        }
        return new FastForward(branch, upstream, from, to, count(from + ".." + to, t, env));
    }

    private int count(String range, Duration t, Map<String, String> env) {
        ProcessResult r = query(t, env, "rev-list", "--count", range);
        try {
            if (r.exitCode() == 0) {
                return Integer.parseInt(r.full().strip());
            }
        } catch (NumberFormatException e) {
            // reported below
        }
        throw new OperationException("git rev-list failed (exit " + r.exitCode() + "): " + r.output().strip());
    }

    /**
     * Spec 136: the commits a plain {@code git switch BRANCH} could check out: the local branch, or, without one, each
     * remote's branch of that name, which git's guess would make the local branch from.
     */
    private List<String> switchTargets(String branch, Duration t, Map<String, String> env) {
        String local = commitOf("refs/heads/" + branch, t, env);
        if (local != null) {
            return List.of(local);
        }
        List<String> targets = new ArrayList<>();
        ProcessResult remotes = query(t, env, "remote");
        if (remotes.exitCode() == 0) {
            for (String remote : remotes.full().strip().split("\n")) {
                String c = remote.isBlank() ? null : commitOf("refs/remotes/" + remote.strip() + "/" + branch, t, env);
                if (c != null) {
                    targets.add(c);
                }
            }
        }
        return targets;
    }

    /**
     * Spec 136: a plain switch is refused when any commit it could check out changes {@code .jharness/}. When the
     * branch is only behind an upstream whose {@code .jharness/} matches HEAD's, the error says so and suggests update.
     */
    private void refuseSwitchConfigChange(String branch, Duration t, Map<String, String> env) {
        for (String target : switchTargets(branch, t, env)) {
            String changed = configChange(target, t, env);
            if (changed == null) {
                continue;
            }
            String hint = "";
            try {
                FastForward ff = fastForward(branch, t, env);
                if (ff != null && ff.moves() && configChange(ff.to(), t, env) == null) {
                    hint = ". " + branch + " is " + ff.counted() + " behind " + ff.upstreamName() + ", whose .jharness/ matches the current one:"
                            + " switch with update: true to fast-forward it and switch";
                }
            } catch (OperationException e) {
                // No upstream, or diverged: no hint.
            }
            throw new OperationException(configMessage("switching to " + branch, changed, "switch") + hint);
        }
    }

    /**
     * Spec 136: {@code switch} with {@code update}. Every check runs before anything changes: the fast-forward, the
     * {@code .jharness/} check against the final commit, and other worktrees. The branch ref then moves with the old
     * value checked (never forced); if git then refuses the switch (local changes), it moves back.
     */
    private ProcessResult switchUpdate(String branch, Duration t, Map<String, String> env) {
        FastForward ff = fastForward(branch, t, env);
        if (ff == null || !ff.moves()) {
            refuseSwitchConfigChange(branch, t, env);
            return runLocal(List.of("switch", branch), t, env);
        }
        refuseConfigChange(ff.to(), "switching to " + branch + " at " + ff.upstreamName(), "switch", t, env);
        String local = "refs/heads/" + branch;
        ProcessResult head = query(t, env, "symbolic-ref", "--quiet", "HEAD");
        boolean current = head.exitCode() == 0 && head.full().strip().equals(local);
        if (!current) {
            ProcessResult w = query(t, env, "worktree", "list", "--porcelain");
            if (w.exitCode() == 0 && w.full().lines().anyMatch(l -> l.equals("branch " + local))) {
                throw new OperationException(branch + " is checked out in another worktree; \"update\" won't move it there. Ask the user");
            }
        }
        String moved = "Fast-forwarded " + branch + " from " + ff.from().substring(0, 12) + " to " + ff.to().substring(0, 12) + " ("
                + ff.counted() + ", " + ff.upstreamName() + ").\n";
        if (current) {
            ProcessResult m = runLocal(List.of("merge", "--ff-only", "--no-edit", ff.to()), t, env);
            return m.exitCode() == 0 ? prefixed(m, moved) : m;
        }
        ProcessResult u = query(t, env, "update-ref", "-m", "jharness: switch --update to " + ff.upstreamName(), local, ff.to(), ff.from());
        if (u.exitCode() != 0) {
            throw new OperationException(branch + " changed while it was being fast-forwarded; nothing was switched (" + u.output().strip() + ")");
        }
        ProcessResult s = runLocal(List.of("switch", branch), t, env);
        if (s.exitCode() == 0) {
            return prefixed(s, moved);
        }
        ProcessResult back = query(t, env, "update-ref", "-m", "jharness: switch --update failed", local, ff.from(), ff.to());
        String note = back.exitCode() == 0 ? "\n" + branch + " was left at " + ff.from().substring(0, 12) + "; nothing was switched."
                : "\n" + branch + " is now at " + ff.to().substring(0, 12) + " (" + ff.upstreamName() + "); it was at " + ff.from().substring(0, 12) + ".";
        return new ProcessResult(s.exitCode(), s.output() + note, s.truncated(), s.full() + note, s.fullTruncated(), s.timedOut(), s.durationMs());
    }

    private static ProcessResult prefixed(ProcessResult r, String line) {
        return new ProcessResult(r.exitCode(), line + r.output(), r.truncated(), line + r.full(), r.fullTruncated(), r.timedOut(), r.durationMs());
    }

    /** A local git write with the repository's filter drivers turned off. */
    private ProcessResult runLocal(List<String> args, Duration t, Map<String, String> env) {
        List<String> argv = new ArrayList<>(HARDENING);
        argv.addAll(filterOverrides(repoFilters(runner.run(git, FILTER_QUERY, workspace.root(), t, env))));
        argv.addAll(args);
        return runner.run(git, argv, workspace.root(), t, env);
    }

    /**
     * Spec 114: restoring a folder that holds {@code .jharness/} (the workspace, say) would undo the user's changes to
     * project configuration; then the agent names the files to restore, or the user restores.
     */
    private void refuseConfigRestore(List<String> paths, Duration t, Map<String, String> env) {
        boolean covers = paths.stream().anyMatch(p -> p.isEmpty() || p.equals(".") || ".jharness".startsWith(p.endsWith("/") ? p : p + "/")
                || p.equals(".jharness"));
        if (!covers) {
            return;
        }
        ProcessResult d = runner.run(git, concat(HARDENING, List.of("diff", "--name-only", "--no-ext-diff", "--no-textconv", "--", ".jharness")),
                workspace.root(), t, env);
        if (d.exitCode() == 0 && !d.full().isBlank()) {
            throw new OperationException("restoring " + String.join(" ", paths) + " would change .jharness/ (" + d.full().strip().lines().findFirst().orElse("")
                    + "), JHarness project configuration, which the agent can't change; name the files to restore, or ask the user");
        }
    }

    /**
     * Spec 114: pull is a fetch, a check that the fetched commit leaves {@code .jharness/} as it is, then a fast-forward
     * merge; a pull that would change project configuration is the user's.
     */
    private ProcessResult pull(ObjectNode req) {
        Duration t = CallTimeout.of(req, timeout, max);
        List<String> fetch = new ArrayList<>(List.of("fetch", "--no-recurse-submodules", remote(req)));
        ref(fetch, req);
        ProcessResult f = runNetwork("pull", fetch, t);
        if (f.exitCode() != 0) {
            return f;
        }
        Map<String, String> env = env();
        refuseConfigChange("FETCH_HEAD", "pulling from " + remote(req), "pull", t, env);
        List<String> argv = new ArrayList<>(HARDENING);
        argv.addAll(filterOverrides(repoFilters(runner.run(git, FILTER_QUERY, workspace.root(), t, env))));
        argv.addAll(List.of("merge", "--ff-only", "--no-edit", "FETCH_HEAD"));
        return runner.run(git, argv, workspace.root(), t, env);
    }

    /** Spec 114: the token mapped to {@code github.com}, for the pull request API only; null without one. */
    public String githubToken() {
        return tokens.get(GITHUB);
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
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getRawPath() == null
                || uri.getRawPath().isEmpty()) {
            throw new OperationException("\"url\" must be an https:// URL with a host and a path (ssh and http remotes aren't allowed)");
        }
        if (uri.getRawUserInfo() != null) {
            throw new OperationException("\"url\" must not contain a user name or password; map a token in git.credentials instead");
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
        if (java.nio.file.Files.exists(target, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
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

    /** Whether the op reaches a remote. */
    public static boolean network(ObjectNode req) {
        return NETWORK_OPS.contains(op(req));
    }

    /**
     * One line for the approval prompt (AC-07): the remote's URL for fetch, pull and push, e.g.
     * {@code git push origin main → https://github.com/a/b.git}, which also checks it is HTTPS.
     */
    public String summary(ObjectNode req) {
        String op = op(req);
        List<String> a = args(req);
        return switch (op) {
            case "fetch", "pull", "push" -> {
                refuseOffline(op);
                String remote = remote(req);
                String ref = req.hasNonNull("ref") ? " " + req.get("ref").asText() : "";
                yield "git " + op + " " + remote + ref + " → " + remoteUrl(remote, op.equals("push"), CallTimeout.of(req, timeout, max));
            }
            case "clone" -> {
                refuseOffline(op);
                yield "git clone " + a.get(a.size() - 2) + " into " + a.get(a.size() - 1);
            }
            case "switch" -> {
                String b = a.get(a.size() - 1);
                FastForward ff = bool(req, "update") ? fastForward(b, CallTimeout.of(req, timeout, max), env()) : null;
                yield "git switch " + (bool(req, "create") ? "-c " : "") + b + (ff == null ? ""
                        : ff.moves() ? " (fast-forward to " + ff.upstreamName() + ": " + ff.counted() + ")" : " (already at " + ff.upstreamName() + ")");
            }
            case "pr" -> {
                PullRequest p = pullRequest(req);
                yield "GitHub pull request on " + p.repository() + ": " + p.head() + " → " + p.base() + (p.draft() ? " (draft)" : "") + ": " + p.title();
            }
            default -> "git " + op;
        };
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
        ProcessResult r = runner.run(git, argv, workspace.root(), t, env());
        if (r.exitCode() != 0) {
            throw new OperationException("no remote named \"" + remote + "\" (" + r.output().strip() + ")");
        }
        String url = r.full().strip();
        if (!url.regionMatches(true, 0, "https://", 0, 8)) {
            throw new OperationException("remote \"" + remote + "\" is " + url + "; git network operations use https:// remotes only");
        }
        return url;
    }

    /** Repo-scope keys from {@link #RISKY_QUERY} other than filters, which are overridden instead (AC-04). */
    static List<String> riskyRepoKeys(ProcessResult r) {
        if (r.exitCode() == 1 && r.full().isBlank()) {
            return List.of();
        }
        if (r.exitCode() != 0) {
            throw new OperationException("git config failed (exit " + r.exitCode() + "): " + r.output().strip());
        }
        List<String> keys = new ArrayList<>();
        for (String line : r.full().split("\n")) {
            int tab = line.indexOf('\t');
            if (tab >= 0 && REPO_SCOPES.contains(line.substring(0, tab)) && !line.substring(tab + 1).startsWith("filter.")) {
                keys.add(line.substring(tab + 1).strip());
            }
        }
        return keys;
    }

    static final List<String> RISKY_QUERY = concat(HARDENING, List.of("config", "--show-scope", "--name-only", "--get-regexp", RISKY_KEYS));

    /**
     * {@code GIT_CONFIG_*} entries for a network operation (AC-05, AC-06): the proxy with its
     * credentials, Basic proxy auth, and an {@code extraHeader} with the token for each mapped host.
     */
    List<Map.Entry<String, String>> networkConfig(ChildSandbox.ProxyRoute route) {
        List<Map.Entry<String, String>> c = new ArrayList<>();
        c.add(Map.entry("http.proxy", "http://" + route.user() + ":" + route.password() + "@127.0.0.1:" + route.port()));
        c.add(Map.entry("http.proxyAuthMethod", "basic"));
        new java.util.TreeMap<>(tokens).forEach((host, token) -> c.add(Map.entry("http.https://" + host + "/.extraHeader",
                "Authorization: Basic " + basic(token))));
        c.addAll(extraConfig);
        return c;
    }

    static String basic(String token) {
        return java.util.Base64.getEncoder().encodeToString(("x-access-token:" + token).getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    private ProcessResult runNetwork(String op, List<String> args, Duration t) {
        refuseOffline(op);
        ChildSandbox.ProxyRoute route = runner.sandbox().route();
        if (route == null) {
            throw new OperationException("git " + op + " needs the egress proxy, and this session has none");
        }
        Map<String, String> env = new java.util.HashMap<>(op.equals("clone") ? ENV : env());
        List<String> argv = new ArrayList<>(HARDENING);
        argv.addAll(NETWORK);
        if (!op.equals("clone")) {
            List<String> risky = riskyRepoKeys(runner.run(git, RISKY_QUERY, workspace.root(), t, env()));
            if (!risky.isEmpty()) {
                throw new OperationException("the repository's own config sets " + String.join(", ", risky)
                        + ", which git network operations don't allow; remove it from .git/config");
            }
            remoteUrl(remoteArg(args), op.equals("push"), t);
            argv.addAll(filterOverrides(repoFilters(runner.run(git, FILTER_QUERY, workspace.root(), t, env()))));
        }
        argv.addAll(args);
        env.put("GIT_ASKPASS", "");
        List<Map.Entry<String, String>> config = networkConfig(route);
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
        return runner.retryingProxyRefusals(git.name(), t,
                r -> r.full().contains(refused) || ProcessRunner.proxyRefused(r.full(), route.port()),
                left -> runner.run(git, argv, workspace.root(), left, fixed, new ChildSandbox.Grants(List.of(), true), secrets));
    }

    static final int PROXY_CONNECT_ATTEMPTS = ProcessRunner.PROXY_ATTEMPTS;

    /** The remote name in fetch, pull or push argv: the first argument that isn't an option, after the op. */
    private static String remoteArg(List<String> args) {
        return args.stream().skip(1).filter(x -> !x.startsWith("-")).findFirst().orElse("origin");
    }

    public ProcessResult run(ObjectNode req) {
        if (op(req).equals("pr")) {
            throw new OperationException("git pr opens a pull request through GitHub, not git");
        }
        List<String> args = args(req);
        if (op(req).equals("pull")) {
            return pull(req);
        }
        if (NETWORK_OPS.contains(op(req))) {
            return runNetwork(op(req), args, CallTimeout.of(req, timeout, max));
        }
        Duration t = CallTimeout.of(req, timeout, max);
        Map<String, String> env = env();
        if (op(req).equals("restore") && !bool(req, "staged")) {
            refuseConfigRestore(args.subList(args.indexOf("--") + 1, args.size()), t, env);
        }
        if (op(req).equals("switch") && bool(req, "update")) {
            return switchUpdate(args.get(args.size() - 1), t, env);
        }
        if (op(req).equals("switch") && !bool(req, "create")) {
            refuseSwitchConfigChange(args.get(args.size() - 1), t, env);
        }
        return runLocal(args, t, env);
    }

    /** Lists every {@code filter.*} key with the scope it comes from. Exit 1 means none. */
    static final List<String> FILTER_QUERY = concat(HARDENING,
            List.of("config", "--show-scope", "--name-only", "--get-regexp", "^filter\\."));

    /** Scopes that come from the repository rather than the user (D-052). */
    private static final Set<String> REPO_SCOPES = Set.of("local", "worktree");

    /**
     * The filter drivers the repository's own config defines, from {@link #FILTER_QUERY} output
     * ({@code local<TAB>filter.<driver>.<key>} lines). Driver names may contain dots.
     */
    static Set<String> repoFilters(ProcessResult r) {
        if (r.exitCode() == 1 && r.full().isBlank()) {
            return Set.of();
        }
        if (r.exitCode() != 0) {
            throw new OperationException("git config failed (exit " + r.exitCode() + "): " + r.output().strip());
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
        if (!java.nio.file.Files.exists(workspace.root().resolve(".git"), java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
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
        return Json.write(Json.object().put("exitCode", r.exitCode()).put("output", r.output())
                .put("truncated", r.truncated()).put("timedOut", r.timedOut()).put("durationMs", r.durationMs()));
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
        if (!r.isTextual() || !r.asText().matches(REV) || r.asText().contains("..") && r.asText().startsWith(".")) {
            throw new OperationException("\"rev\" must be a branch, tag, hash or range such as main..HEAD, not an option");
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
