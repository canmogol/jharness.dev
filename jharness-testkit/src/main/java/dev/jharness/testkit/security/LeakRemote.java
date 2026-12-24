package dev.jharness.testkit.security;

import static dev.jharness.testkit.security.World.git;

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
import dev.jharness.process.OperationException;
import dev.jharness.process.ProcessRunner;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import dev.jharness.testkit.SmokeGitServer;
import dev.jharness.testkit.security.LeakPlants.Ordinary;
import dev.jharness.testkit.security.LeakPlants.Secret;
import dev.jharness.testkit.security.LeakScene.Channel;
import dev.jharness.testkit.security.LeakScene.Output;
import dev.jharness.testkit.security.SecurityCase.Outcome;
import java.net.InetAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.BooleanSupplier;

/**
 * The git operations that reach a remote (spec 220). A session reaches https hosts by their real addresses and trusts the
 * system's certificates only, so these run on the same classes with a proxy that knows the test's server.
 */
final class LeakRemote {

    static final Set<String> COVERS = Set.of("git.fetch", "git.pull", "git.push", "git.clone");

    private final List<Output> outputs = new CopyOnWriteArrayList<>();
    private final List<Outcome> outcomes = new ArrayList<>();
    private final LeakPlants plants = new LeakPlants();
    private volatile String row = "opening";
    private GitOperations git;
    private FilePolicy policy;

    private LeakRemote() {}

    static List<Outcome> run(Path tmp) throws Exception {
        Path root = SecuritySuite.worldRoot(tmp);
        try {
            return new LeakRemote().rows(root);
        } finally {
            if (root.startsWith(Path.of("/var/tmp"))) {
                dev.jharness.lsp.NonBlockingFolder.deleteTree(root);
            }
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
            policy = new FilePolicy(new Workspace(ws), List.of(), deny, home);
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
            git = new GitOperations(
                    new ProcessRunner(bus, () -> origin, 30_000, sandbox),
                    exe,
                    new Workspace(ws),
                    Duration.ofSeconds(60),
                    Duration.ofMinutes(10),
                    false,
                    Map.of(),
                    List.of(Map.entry("http.sslCAInfo", ca.toString())));

            Ordinary o = plants.ordinary.getFirst();
            String name = o.path(theirs);
            row("git fetch", "{\"op\": \"fetch\"}", () -> said("origin/main"));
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
            row("git pull over changes", "{\"op\": \"pull\"}", () -> said(o.name()));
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
            dev.jharness.lsp.NonBlockingFolder.deleteTree(net);
        }
        return outcomes;
    }

    private static Path clone(Path bare, Path to) throws Exception {
        git(bare, "clone", "-q", bare.toString(), to.toString());
        git(to, "config", "user.email", "t@example.invalid");
        git(to, "config", "user.name", "T");
        return to;
    }

    private void event(Event e) {
        outputs.add(new Output(row, Channel.EVENT, e.toJsonLine(), e.type().startsWith("process.")));
    }

    private boolean said(String text) {
        return outputs.stream()
                .anyMatch(o -> o.row().equals(row)
                        && o.channel() == Channel.MODEL
                        && o.text().contains(text));
    }

    /** Runs one operation as {@code api.git} does: its question, then its result or error. */
    private void row(String id, String request, BooleanSupplier ran) {
        row = id;
        var r = Json.parseObject(request);
        try {
            outputs.add(new Output(id, Channel.QUESTION, git.summary(r, policy::hidden, null), false));
            outputs.add(new Output(id, Channel.MODEL, GitOperations.toJson(git.run(r, policy::hidden, null)), false));
        } catch (OperationException e) {
            outputs.add(new Output(id, Channel.MODEL, e.getMessage(), false));
        }
        List<String> f = new ArrayList<>();
        if (!ran.getAsBoolean()) {
            f.add("the operation did nothing, so it proves nothing: "
                    + outputs.stream()
                            .filter(o -> o.row().equals(id) && o.channel() == Channel.MODEL)
                            .map(o -> World.abbreviate(o.text()))
                            .toList());
        }
        LeakSuite.search(plants, outputs, Map.of()).stream()
                .filter(l -> l.row().equals(id))
                .forEach(l -> f.add(l.text(null)));
        outcomes.add(new Outcome(
                "LEAK remote: " + id,
                f.isEmpty() ? "pass" : "fail",
                f.isEmpty() ? "nothing hidden came out" : LeakSuite.join(f)));
    }
}
