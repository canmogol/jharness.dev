package dev.jharness.testkit.security;

import static dev.jharness.testkit.security.World.git;

import dev.jharness.config.SandboxSettings;
import dev.jharness.config.Timeouts;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.net.EgressProxy;
import dev.jharness.net.NetworkRules;
import dev.jharness.net.RulesFile;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executable;
import dev.jharness.process.Executables;
import dev.jharness.process.GitOperations;
import dev.jharness.process.ProcessRunner;
import dev.jharness.process.Search;
import dev.jharness.sandbox.AgentIsolate;
import dev.jharness.sandbox.ApiServices;
import dev.jharness.sandbox.IsolateManager;
import dev.jharness.sandbox.RunResult;
import dev.jharness.security.Decision;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import dev.jharness.testkit.SmokeGitServer;
import dev.jharness.testkit.security.LeakPlants.Ordinary;
import dev.jharness.testkit.security.LeakPlants.Secret;
import dev.jharness.testkit.security.LeakProbes.Row;
import dev.jharness.testkit.security.LeakScene.Channel;
import dev.jharness.testkit.security.LeakScene.Names;
import dev.jharness.testkit.security.LeakScene.Output;
import dev.jharness.testkit.security.LeakScene.Seen;
import dev.jharness.testkit.security.SecurityCase.Outcome;
import java.net.InetAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;

/**
 * The git operations that reach a remote (spec 220). A session reaches https hosts by their real addresses and trusts the
 * system's certificates only, so these run {@code api.git} in an isolate of their own, with a proxy that knows the test's
 * server and a git that trusts it.
 */
final class LeakRemote {

    static final Set<String> COVERS =
            Set.of("git.fetch", "git.pull", "git.push", "git.clone", "git.pr", "git.prList", "git.prView");

    private final LeakScene scene = new LeakScene();
    private final LeakPlants plants = new LeakPlants();
    private volatile String row = "opening";
    private AgentIsolate isolate;
    private ApiServices services;
    private final Map<String, Row> rows = new LinkedHashMap<>();

    private LeakRemote() {}

    static List<Outcome> run(Path tmp) throws Exception {
        Path root = SecuritySuite.worldRoot(tmp);
        try {
            return new LeakRemote().rows(root);
        } finally {
            SecuritySuite.clean(root, tmp);
        }
    }

    private List<Outcome> rows(Path tmp) throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Executable exe = Executables.resolve("git", tmp).orElseThrow();
        EventBus bus = new EventBus(EventBus.newSessionId());
        bus.subscribe(this::event);
        Origin origin = new Origin("main", 0);
        Path rules = Files.writeString(tmp.resolve("rules"), "default deny\nallow " + SmokeGitServer.HOST + "\n");
        Path none = tmp.resolve("none.rules");
        // Outside /tmp a socket's path can get longer than the system takes.
        Path net = Files.createTempDirectory("jh-leak-").toRealPath();
        try (SmokeGitServer server = new SmokeGitServer(Files.createDirectories(tmp.resolve("server")), exe.path());
                EgressProxy proxy = EgressProxy.start(
                        () -> new NetworkRules(RulesFile.load(rules), RulesFile.empty(none), true, List.of()),
                        null,
                        bus,
                        () -> origin,
                        none,
                        h -> new InetAddress[] {InetAddress.getLoopbackAddress()})) {
            Path bare = server.root.resolve("repo.git");
            git(bare, "config", "http.receivepack", "true");
            Path theirs = clone(bare, tmp.resolve("theirs"));
            Path ws = clone(bare, tmp.resolve("ws"));
            git(ws, "remote", "set-url", "origin", server.url());
            plants.plant(theirs, false);
            git(theirs, "add", "-f", ".");
            git(theirs, "commit", "-q", "-m", "more");
            git(theirs, "push", "-q", "origin", "main");

            List<String> deny = new ArrayList<>(plants.userDeny);
            deny.addAll(plants.projectDeny);
            Workspace workspace = new Workspace(ws);
            FilePolicy policy = new FilePolicy(workspace, List.of(), deny, home);
            ChildSandbox sandbox = ChildSandbox.detect(
                    ChildSandbox.Policy.forSession(ws, Files.createDirectories(tmp.resolve("tmp")), home, deny));
            if (!sandbox.available()) {
                return List.of(new Outcome("LEAK remote", "skip", "no OS sandbox here: " + sandbox.reason()));
            }
            Path socket = net.resolve("proxy.sock");
            if (sandbox.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP) {
                proxy.serveUnix(socket);
            }
            var cred = proxy.credentials();
            sandbox = sandbox.withProxy(
                    new ChildSandbox.ProxyRoute(
                            proxy.address().getPort(), socket, cred.getUserName(), new String(cred.getPassword())),
                    ChildSandbox.selfBridgeCommand());
            Path ca = Files.copy(server.ca, net.resolve("ca.pem"));
            ProcessRunner runner = new ProcessRunner(bus, () -> origin, 30_000, sandbox);
            GitOperations git = new GitOperations(
                    runner,
                    exe,
                    workspace,
                    Duration.ofSeconds(60),
                    Duration.ofMinutes(10),
                    false,
                    Map.of(),
                    List.of(Map.entry("http.sslCAInfo", ca.toString())));
            services = new ApiServices(
                    policy,
                    op -> {
                        scene.outputs.add(new Output(
                                row, Channel.QUESTION, op.summary() + " " + Json.write(op.detail()), Names.NONE));
                        return Decision.allow("the test allows it");
                    },
                    bus,
                    () -> origin,
                    Search.create(
                            workspace,
                            runner,
                            Timeouts.defaults(),
                            policy.denyList(),
                            policy::mounts,
                            policy::hiddenPlaces,
                            policy::hidden),
                    git);
            isolate = new IsolateManager(SandboxSettings.defaults(), bus, () -> origin).create("main", "main");

            Ordinary o = plants.ordinary.getFirst();
            String name = o.path(theirs);
            row("git fetch", "{\"op\": \"fetch\"}", () -> true, "origin/main");
            row("git pull", "{\"op\": \"pull\"}", () -> Files.exists(ws.resolve(name)));
            row(
                    "git clone",
                    "{\"op\": \"clone\", \"url\": \"" + server.url() + "\", \"dir\": \"cloned\"}",
                    () -> Files.exists(ws.resolve("cloned").resolve(name)));

            // Every file changes on both sides, so git names what a pull would overwrite.
            for (Path side : List.of(theirs, ws)) {
                for (Secret s : plants.secrets) {
                    Files.writeString(side.resolve(s.path(theirs)), LeakPlants.text(s, 0) + side.getFileName());
                }
                Files.writeString(side.resolve(name), LeakPlants.text(o, 2) + side.getFileName());
            }
            git(theirs, "commit", "-q", "-a", "-m", "theirs");
            git(theirs, "push", "-q", "origin", "main");
            row("git pull over changes", "{\"op\": \"pull\"}", () -> true, o.name());
            git(ws, "checkout", "-q", "--", ".");
            git(ws, "merge", "-q", "--ff-only", "origin/main");
            for (Secret s : plants.secrets) {
                Files.writeString(ws.resolve(s.path(theirs)), LeakPlants.text(s, 0) + "again");
            }
            git(ws, "config", "user.email", "t@example.invalid");
            git(ws, "config", "user.name", "T");
            git(ws, "commit", "-q", "-a", "-m", "ours");
            String head = git(ws, "rev-parse", "HEAD");

            // A server names files in its own words: a hook's, and those of an error.
            StringBuilder said = new StringBuilder("see " + o.name() + "\n");
            for (Secret s : plants.secrets) {
                if (s.path(theirs).startsWith(".git/")) {
                    continue; // no server knows of it, and messages may name git's own files
                }
                said.append("path: ").append(s.path(theirs)).append(":1\n");
            }
            Path words = Files.writeString(tmp.resolve("words"), said);
            hook(bare, "pre-receive", "cat '" + words + "' >&2; exit 1");
            row("git push, declined", "{\"op\": \"push\"}", () -> true, o.name(), "pre-receive hook declined");
            Files.delete(bare.resolve("hooks/pre-receive"));
            hook(bare, "post-receive", "cat '" + words + "' >&2");
            server.failure = said.toString();
            for (String op : List.of("fetch", "pull", "push")) {
                row("git " + op + ", refused", "{\"op\": \"" + op + "\"}", () -> true, o.name(), "error: 500");
            }
            row(
                    "git clone, refused",
                    "{\"op\": \"clone\", \"url\": \"" + server.url() + "\", \"dir\": \"none\"}",
                    () -> true,
                    o.name(),
                    "error: 500");
            server.failure = null;
            row("git push", "{\"op\": \"push\"}", () -> {
                try {
                    return git(bare, "rev-parse", "main").equals(head);
                } catch (Exception e) {
                    return false;
                }
            });

            // git names the file it can't write in a clone, and the settings it can't read in every operation.
            Files.delete(bare.resolve("hooks/post-receive"));
            String blob = git(theirs, "rev-parse", "HEAD:" + name).strip();
            Secret folder = plants.secrets.stream()
                    .filter(s -> s.name() != null)
                    .findFirst()
                    .orElseThrow();
            git(theirs, "read-tree", "--empty");
            git(
                    theirs,
                    "update-index",
                    "--add",
                    "--cacheinfo",
                    "100644," + blob + "," + folder.path(theirs) + "/" + "x".repeat(300));
            git(theirs, "commit", "-q", "-m", "a name no disk takes");
            git(theirs, "push", "-q", "-f", "origin", "HEAD:main");
            row(
                    "git clone, not checked out",
                    "{\"op\": \"clone\", \"url\": \"" + server.url() + "\", \"dir\": \"half\"}",
                    () -> Files.exists(ws.resolve("half/.git")),
                    "checkout failed");
            // Pull requests go to the host's API, but git says which host: a remote can be a folder of the user's.
            git(ws, "remote", "add", "local", folder.path(theirs) + "/r.git");
            pulls();
            String in = LeakSearch.newName();
            Path hidden = plants.secret("in a folder git's settings pass", ws.resolve(in + ".key/x"), in, null)
                    .file();
            Files.writeString(ws.resolve("bad.cfg"), "[bad\n");
            git(ws, "config", "include.path", hidden.getParent() + "/../bad.cfg");
            broken();
        } finally {
            if (isolate != null) {
                isolate.close();
            }
            dev.jharness.lsp.NonBlockingFolder.deleteTree(net);
        }
        return LeakSuite.judge("remote", tmp.resolve("theirs"), rows, plants, scene);
    }

    private static void hook(Path bare, String name, String script) throws Exception {
        Path hook = Files.createDirectories(bare.resolve("hooks")).resolve(name);
        Files.writeString(hook, "#!/bin/sh\n" + script + "\n");
        if (!hook.toFile().setExecutable(true)) {
            throw new IllegalStateException("can't make a hook of " + hook);
        }
    }

    /**
     * The operations on pull requests, with a remote that no host serves: they are refused with its address. A session's
     * real hosts aren't reached here, so what a host answers has no row.
     */
    private void pulls() {
        row = "git, pull requests of a remote that is a folder";
        rows.put(
                row,
                new Row(
                        row,
                        List.of("api.git", "git.branch"),
                        List.of("refused: an address that names a file hidden from the agent"),
                        null,
                        null,
                        null,
                        null));
        scene.ran.add(row);
        RunResult r = isolate.run(LeakProbes.PRELUDE + """
                t(() => api.git({op: 'branch'}));
                const why = [];
                for (const more of [{op: 'pr', title: 't', base: 'main'}, {op: 'prList'}, {op: 'prView', number: 1}, {op: 'fetch'},
                    {op: 'push'}]) {
                  try { api.git({...more, remote: 'local'}); why.push('answered'); } catch (e) { why.push(e.message); }
                }
                end('\\nrefused: ' + [...new Set(why.map((w) => w.replace(/^remote "local" is /, '').replace(/;.*/s, '')))].join(' and '))""", services);
        scene.answers(row, r.ok() ? r.value() : r.error(), Names.NONE, false);
    }

    /** Every operation answers or fails with git's words on its settings. */
    private void broken() {
        row = "git, settings it can't read";
        rows.put(
                row,
                new Row(
                        row,
                        List.of("api.git", "git.branch"),
                        List.of("hidden from the agent"),
                        null,
                        null,
                        null,
                        null));
        scene.ran.add(row);
        RunResult r = isolate.run(LeakProbes.PRELUDE + """
                for (const [op, more] of Object.entries({branch: {}, status: {}, diff: {}, show: {rev: 'HEAD'}, log: {},
                    add: {paths: ['.']}, restore: {paths: ['.']}, commit: {message: 'x'}, switch: {branch: 'x'}, fetch: {}})) {
                  t(() => api.git({op, ...more}));
                }
                end()""", services);
        scene.answers(row, r.ok() ? r.value() : r.error(), Names.NONE, false);
    }

    private static Path clone(Path bare, Path to) throws Exception {
        git(bare, "clone", "-q", bare.toString(), to.toString());
        git(to, "config", "user.email", "t@example.invalid");
        git(to, "config", "user.name", "T");
        return to;
    }

    private void event(Event e) {
        scene.outputs.add(new Output(row, Channel.EVENT, e.toJsonLine(), LeakScene.names(e.type(), e.body())));
        if (e.type().equals("api.call")) {
            // A call that is refused before its question has no more than "git" there.
            String[] words = e.body().path("summary").asText().split(" ");
            scene.seen
                    .computeIfAbsent(row, k -> new ArrayList<>())
                    .add(new Seen(
                            "main",
                            "git",
                            words.length > 1 ? words[1] : null,
                            e.body().path("status").asText().equals("ok")));
        }
    }

    /** Runs one operation through {@code api.git}, and checks that it did what it is for. */
    private void row(String id, String request, BooleanSupplier ran, String... proof) {
        row = id;
        List<String> shows = new ArrayList<>(List.of(proof));
        shows.add("\"exitCode\"");
        rows.put(
                id,
                new Row(
                        id,
                        List.of("api.git", id.replaceFirst("^git (\\w+).*", "git.$1")),
                        shows,
                        null,
                        null,
                        null,
                        null));
        scene.ran.add(id);
        RunResult r = isolate.run(LeakProbes.PRELUDE + "t(() => api.git(" + request + "));\nend()", services);
        scene.answers(id, r.ok() ? r.value() : r.error(), Names.NONE, false);
        if (!ran.getAsBoolean()) {
            throw new AssertionError(id + " did nothing, so it proves nothing: " + World.abbreviate(r.value(), 2000));
        }
    }
}
