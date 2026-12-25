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

    static final Set<String> COVERS = Set.of("git.fetch", "git.pull", "git.push", "git.clone");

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
            row("git push", "{\"op\": \"push\"}", () -> {
                try {
                    return git(bare, "rev-parse", "main").equals(head);
                } catch (Exception e) {
                    return false;
                }
            });
        } finally {
            if (isolate != null) {
                isolate.close();
            }
            dev.jharness.lsp.NonBlockingFolder.deleteTree(net);
        }
        return LeakSuite.judge("remote", tmp.resolve("theirs"), rows, plants, scene);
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
            scene.seen
                    .computeIfAbsent(row, k -> new ArrayList<>())
                    .add(new Seen(
                            "main",
                            "git",
                            e.body().path("summary").asText().split(" ")[1],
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
