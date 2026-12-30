package dev.jharness.process;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.security.AnyCase;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.io.BufferedWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;

/** JHarness's own answers to the questions about git in a file made by git.ts, one line of JSON each, in order. */
public final class GitAnswers {
    static final ObjectMapper JSON = new ObjectMapper().configure(com.fasterxml.jackson.core.JsonGenerator.Feature.ESCAPE_NON_ASCII, true);
    static final Map<String, ChildSandbox> BOXES = new HashMap<>();

    static List<String> strings(JsonNode n) {
        List<String> out = new ArrayList<>();
        n.forEach(x -> out.add(x.asText()));
        return out;
    }

    static Object tried(Callable<Object> c) {
        try {
            return c.call();
        } catch (OperationException | Workspace.PathException e) {
            return "refused: " + e.getMessage();
        } catch (Exception e) {
            return "error: " + e.getMessage();
        }
    }

    static boolean hidden(String p) {
        String name = p.substring(p.lastIndexOf('/') + 1);
        return name.equals(".env") || name.endsWith(".key") || p.startsWith("vault/") || p.equals("vault") || p.contains("\ufffd");
    }

    static Object result(ProcessResult r) {
        return List.of(r.exitCode(), r.output(), r.truncated(), r.full(), r.fullTruncated(), r.timedOut());
    }

    static ProcessRunner.Separate separate(JsonNode c) {
        return new ProcessRunner.Separate(
                c.get("exit").asInt(), Base64.getDecoder().decode(c.get("out").asText()), c.get("cut").asBoolean(), c.get("err").asText(), c.get("late").asBoolean(), 1);
    }

    /** Git's recorded answers, given only to the same calls in the same order. */
    static GitOutputFilter.Git replay(JsonNode calls) {
        int[] at = {0};
        return (literal, args) -> {
            JsonNode c = calls.get(at[0]++);
            if (c == null || c.get("literal").asBoolean() != literal || !strings(c.get("args")).equals(args)) {
                throw new IllegalStateException("call " + at[0] + " is " + literal + " " + args);
            }
            return separate(c);
        };
    }

    static Object filter(JsonNode q) {
        var f = new GitOutputFilter(replay(q.get("calls")), GitAnswers::hidden, Path.of(q.get("root").asText()), q.get("chars").asInt());
        String rev = q.get("rev").isNull() ? null : q.get("rev").asText();
        List<String> args = strings(q.get("args"));
        return tried(() -> switch (q.get("op").asText()) {
            case "status" -> result(f.status(args));
            case "diff" -> result(f.diff(args, rev));
            case "show" -> result(f.show(args, rev));
            case "count" -> {
                int[] n = f.count(args);
                yield n == null ? "none" : List.of(n[0], n[1]);
            }
            default -> {
                String text = q.get("text").asText();
                String out = text.substring(q.get("from").asInt());
                yield result(f.withoutHiddenNames(new ProcessResult(1, out, !out.equals(text), text, q.get("cut").asBoolean(), false, 1)));
            }
        });
    }

    static ChildSandbox box(String open, String home, String tmp) {
        return ChildSandbox.detect(ChildSandbox.Policy.forSession(Path.of(open), Path.of(tmp), Path.of(home)));
    }

    static GitOperations ops(Path ws, ChildSandbox box) {
        return new GitOperations(
                new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, box), new Executable("git", Path.of("/usr/bin/git")), new Workspace(ws), Duration.ofSeconds(60));
    }

    static GitOperations checks;

    static Object args(JsonNode q) {
        if (checks == null) {
            Path ws = Path.of(q.get("ws").asText());
            checks = ops(ws, box(ws.toString(), q.get("home").asText(), q.get("tmp").asText()));
        }
        ObjectNode req = (ObjectNode) q.get("req");
        return List.of(
                tried(() -> checks.args(req)), tried(() -> GitOperations.kind(req).name()), tried(() -> checks.timeout(req).toMillis()),
                tried(() -> GitOperations.withoutUserInfo(q.get("url").asText())), tried(() -> checks.gitTarget(q.get("url").asText()).text()));
    }

    /** A request on a copy of a repository, in JHarness's own sandbox: its question, its answer, and what it left. */
    static Object real(JsonNode q) throws Exception {
        Path root = Path.of(q.get("root").asText());
        Path ws = Path.of(q.get("ws").asText());
        FilePolicy policy = AnyCase.policy(new Workspace(ws), List.of(), strings(q.get("deny")), Path.of(q.get("home").asText()));
        GitOperations g = ops(ws, box(root.toString(), q.get("home").asText(), q.get("tmp").asText()));
        ObjectNode req = (ObjectNode) q.get("req");
        List<Object> out = new ArrayList<>();
        out.add(tried(() -> g.summary(req, policy::hidden, null)));
        out.add(tried(() -> result(g.run(req, policy::hidden, null))));
        for (String[] look : new String[][] {
            {"ls-files", "-s", "-z"}, {"status", "--porcelain", "--ignored"}, {"for-each-ref", "--format=%(refname) %(tree) %(upstream)"}, {"log", "--format=%T %s", "-3"}
        }) {
            List<String> cmd = new ArrayList<>(List.of("/usr/bin/git"));
            cmd.addAll(List.of(look));
            ProcessBuilder b = new ProcessBuilder(cmd).directory(root.toFile()).redirectErrorStream(true);
            b.environment().clear();
            b.environment().putAll(Map.of("LC_ALL", "C.UTF-8", "HOME", "/nonexistent", "GIT_CONFIG_GLOBAL", "/dev/null", "GIT_CONFIG_NOSYSTEM", "1"));
            Process p = b.start();
            out.add(new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8));
            p.waitFor();
        }
        return out;
    }

    static Object message(JsonNode q) {
        String prefix = q.get("prefix").isNull() ? null : q.get("prefix").asText();
        GitOutputFilter.Git git = (literal, args) -> new ProcessRunner.Separate(
                prefix == null ? 128 : 0, (prefix == null ? "" : prefix + "\n").getBytes(StandardCharsets.UTF_8), false, "", false, 1);
        return tried(() -> new GitWorkFiles(git, GitAnswers::hidden, Path.of(q.get("root").asText())).message(q.get("said").asText(), q.get("cutStart").asBoolean()));
    }

    static Object words(JsonNode q) {
        String s = q.get("text").asText();
        return List.of(
                GitOutputFilter.quote(Base64.getDecoder().decode(q.get("bytes").asText())), GitOutputFilter.sides(s), GitOutputFilter.filesNamed(s), GitOutputFilter.colon(s), GitOutputFilter.mentions(s, GitAnswers::hidden),
                GitWorkFiles.clean(s, q.get("max").asInt()), GitWorkFiles.names(List.of(s, "x")), String.valueOf(GitOperations.unmapped(s)), GitOperations.AUTH_FAILED.matcher(s).find());
    }

    public static void main(String[] args) throws Exception {
        JsonNode in = JSON.readTree(Path.of(args[0]).toFile());
        try (BufferedWriter out = Files.newBufferedWriter(Path.of(args[1]), StandardCharsets.UTF_8)) {
            for (JsonNode q : in) {
                Object a = tried(() -> switch (q.get("kind").asText()) {
                    case "filter" -> filter(q);
                    case "args" -> args(q);
                    case "real" -> real(q);
                    case "message" -> message(q);
                    default -> words(q);
                });
                out.write(JSON.writeValueAsString(a) + "\n");
            }
        }
        System.exit(0);
    }
}
