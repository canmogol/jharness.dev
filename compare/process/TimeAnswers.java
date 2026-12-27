package dev.jharness.process;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.security.Workspace;
import java.io.BufferedWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.TimeUnit;

/** JHarness 0.0.6's own answers to the questions about git calls that run out of time in a file made by time.ts, one line of JSON each, in order. */
public final class TimeAnswers {
    static GitClosing.Head head(JsonNode h) {
        return h.isNull()
                ? GitClosing.Head.UNKNOWN
                : new GitClosing.Head(true, h.get("ref").isNull() ? null : h.get("ref").asText(), h.get("commit").isNull() ? null : h.get("commit").asText());
    }

    static Object lines(JsonNode q) {
        var repository = new GitClosing.Repository() {
            @Override
            public GitClosing.Head head() {
                return TimeAnswers.head(q.get("head"));
            }

            @Override
            public Optional<Path> lock() {
                return q.get("lock").isNull() ? Optional.empty() : Optional.of(Path.of(q.get("lock").asText()));
            }

            @Override
            public GitClosing.Clone clone(Path folder) {
                return GitClosing.Clone.valueOf(q.get("clone").asText().toUpperCase(java.util.Locale.ROOT).replace(' ', '_'));
            }
        };
        var c = new GitClosing(q.get("op").asText(), Duration.ofMillis(q.get("ms").asLong()), repository);
        c.clones(Path.of(q.get("folder").get(0).asText()), q.get("folder").get(1).asText());
        for (JsonNode d : q.get("does")) {
            JsonNode a = d.get(1);
            switch (d.get(0).asText()) {
                case "switchesTo" -> c.switchesTo(a.asText(), d.get(2).asBoolean());
                case "makesBranch" -> c.makesBranch(a.asText());
                case "movesTo" -> c.movesTo(a.asText());
                case "commitsOn" -> c.commitsOn(head(a));
                case "changesFiles" -> c.changesFiles(a.asText());
                case "locksIndex" -> c.locksIndex();
                case "gets" -> c.gets(Duration.ofMillis(a.asLong()));
                case "begins" -> c.begins();
                case "fetches" -> c.fetches();
                case "standsAs" -> c.standsAs(a::asText);
                case "restored" -> c.restored(a.asInt(), d.get(2).asInt(), d.get(3).asInt());
                case "did" -> c.did(a.asInt());
                default -> c.add(a.asText());
            }
        }
        String said = q.get("said").asText();
        var r = new ProcessResult(q.get("exit").asInt(), said, false, said, false, q.get("late").asBoolean(), 1);
        return List.of(c.lines(r), c.inDoubt(r), GitClosing.killed(r), c.committed(), c.time().toMillis(), told(c.ended(r)), told(c.stopped(repository)));
    }

    static Object told(GitOperations.Left l) {
        return List.of(l.op(), l.stopped(), l.files(), l.user(), l.agent());
    }

    static boolean holds(List<String> args, String command) {
        return (" " + String.join(" ", args) + " ").contains(" " + command + " ");
    }

    static String git(Path root, String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of("/usr/bin/git"));
        cmd.addAll(List.of(args));
        ProcessBuilder b = new ProcessBuilder(cmd).directory(root.toFile()).redirectErrorStream(true);
        b.environment().clear();
        b.environment().putAll(Map.of("LC_ALL", "C.UTF-8", "HOME", "/nonexistent", "GIT_CONFIG_GLOBAL", "/dev/null", "GIT_CONFIG_NOSYSTEM", "1"));
        Process p = b.start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        p.waitFor();
        return out;
    }

    static Object late(JsonNode q) throws Exception {
        Path root = Path.of(q.get("root").asText());
        Path mark = root.resolve(".git/reached");
        String command = q.get("command").asText();
        String lookup = q.get("lookup").isNull() ? null : q.get("lookup").asText();
        var runner = new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, GitAnswers.box(root.toString(), q.get("home").asText(), q.get("tmp").asText()));
        runner.waiting((p, args, timeout) -> {
            if (lookup != null && holds(args, lookup)) {
                return false;
            }
            if (!q.get("late").asBoolean() || !holds(args, command)) {
                return p.waitFor(Math.max(timeout.toMillis(), 60_000), TimeUnit.MILLISECONDS);
            }
            while (!Files.exists(mark)) {
                if (p.waitFor(5, TimeUnit.MILLISECONDS)) {
                    return true;
                }
            }
            if (q.get("stops").asBoolean()) {
                Thread.currentThread().interrupt();
                return p.waitFor(60, TimeUnit.SECONDS);
            }
            return false;
        });
        var g = new GitOperations(runner, new Executable("git", root.resolve(".git/stub-git")), new Workspace(root), Duration.ofSeconds(60));
        List<Object> out = new ArrayList<>();
        List<Object> left = new ArrayList<>();
        Object answer = GitAnswers.tried(() -> {
            ProcessResult r = g.run((ObjectNode) q.get("req"), p -> false, null, l -> left.add(told(l)));
            return List.of(r.exitCode(), r.output(), r.full(), r.timedOut());
        });
        Thread.interrupted();
        out.add(List.of(answer, left));
        Path lock = root.resolve(".git/index.lock");
        out.add(Files.deleteIfExists(lock));
        out.add(Files.exists(root.resolve(".git/HEAD.lock")));
        out.add(Files.readString(root.resolve(".git/HEAD")).replaceFirst("^[0-9a-f]{40}", "a commit"));
        for (String f : new String[] {"a.txt", "z.slow"}) {
            out.add(Files.exists(root.resolve(f)) ? Files.readString(root.resolve(f)) : "none");
        }
        out.add(git(root, "status", "--porcelain"));
        out.add(git(root, "for-each-ref", "--format=%(refname) %(tree)"));
        out.add(git(root, "log", "-1", "--format=%T %s"));
        return out;
    }

    public static void main(String[] args) throws Exception {
        JsonNode in = GitAnswers.JSON.readTree(Path.of(args[0]).toFile());
        try (BufferedWriter out = Files.newBufferedWriter(Path.of(args[1]), StandardCharsets.UTF_8)) {
            for (JsonNode q : in) {
                Object a = GitAnswers.tried(() -> q.get("kind").asText().equals("lines") ? lines(q) : late(q));
                out.write(GitAnswers.JSON.writeValueAsString(a) + "\n");
            }
        }
        System.exit(0);
    }
}
