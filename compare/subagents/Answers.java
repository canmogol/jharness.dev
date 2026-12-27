package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.sandbox.AgentIsolate;
import dev.jharness.security.Prompter;
import dev.jharness.testing.SimClock;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BooleanSupplier;

/** The original's own sessions, asked the questions of a file made by compare.ts: one line of JSON for each, a list of texts, in order. */
public final class Answers {
    static final ObjectMapper ASCII = new ObjectMapper().configure(com.fasterxml.jackson.core.JsonGenerator.Feature.ESCAPE_NON_ASCII, true);
    static final Duration STEP = Duration.ofSeconds(1);

    public static void main(String[] args) throws Exception {
        int n = 0;
        try (var out = Files.newBufferedWriter(Path.of(args[1]))) {
            for (String line : Files.readAllLines(Path.of(args[0]))) {
                var a = Json.array();
                Path at = Path.of(args[2], String.valueOf(n++));
                new Answers(Json.parse(line), at).run().forEach(a::add);
                out.write(ASCII.writeValueAsString(a));
                out.newLine();
            }
        }
        System.exit(0);
    }

    final JsonNode q;
    final Path home;
    final Path ws;
    final List<String> said = new ArrayList<>();
    final Map<String, List<String>> events = new TreeMap<>();
    final Map<String, ReplayProvider> subs = new ConcurrentHashMap<>();
    final SimClock clock = new SimClock();
    ReplayProvider main;
    Session s;
    /** The user's talk to a subagent, while it waits. */
    Thread talk;

    Answers(JsonNode q, Path at) {
        this.q = q;
        this.home = at.resolve("home");
        this.ws = at.resolve("ws");
    }

    void files(JsonNode files) throws Exception {
        for (var e : files.properties()) {
            Path p = home.getParent().resolve(e.getKey());
            if (e.getValue().isNull()) {
                Files.deleteIfExists(p.resolve("plugin.json"));
                Files.deleteIfExists(p.resolve("plugin.js"));
                Files.deleteIfExists(p);
            } else {
                Files.createDirectories(p.getParent());
                Files.writeString(p, e.getValue().asText());
            }
        }
    }

    static List<String> texts(JsonNode n) {
        List<String> out = new ArrayList<>();
        n.forEach(x -> out.add(x.asText()));
        return out;
    }

    /** The user's answer to a question: always the same for the same one. */
    Prompter.Answer answer(String summary) {
        return switch (summary.length() % 4) {
            case 0 -> Prompter.Answer.DENY;
            case 1 -> Prompter.Answer.ALWAYS;
            default -> Prompter.Answer.ONCE;
        };
    }

    List<String> run() throws Exception {
        AgentIsolate.SPINNING.clear();
        AgentIsolate.MAY_SPIN.clear();
        AgentIsolate.GIVEN.clear();
        Files.createDirectories(home);
        Files.createDirectories(ws);
        files(q.get("files"));
        boolean trusted = q.get("trusted").asBoolean();
        String agent = q.path("agent").asText(null);
        Prompter user = op -> {
            synchronized (events) {
                events.computeIfAbsent("asked", k -> new ArrayList<>()).add(op.api() + " " + op.summary() + " " + op.yesNoOnly());
            }
            return answer(op.summary());
        };
        s = Session.open(
                home,
                ws,
                Settings.parse(q.get("settings").asText(), "t"),
                Session.Access.prompter(user)
                        .trusted(trusted)
                        .interactive(q.get("interactive").asBoolean())
                        .plugins(q.get("kind").asText().equals("plugins"))
                        .clock(clock)
                        .agent(agent == null ? null : AgentDefinition.resolve(home, ws, trusted, agent)),
                (bus, turns) -> {
                    bus.subscribe(e -> {
                        if (e.type().equals("subagent.started") && e.body().get("background").asBoolean()) {
                            AgentIsolate.MAY_SPIN.add(e.agent());
                        }
                        synchronized (events) {
                            events.computeIfAbsent("events of " + e.agent(), k -> new ArrayList<>()).add(e.turn() + " " + e.type() + " " + Json.write(e.body()));
                        }
                    });
                    return main = ReplayProvider.ofReplies(texts(q.get("main")), bus, turns);
                });
        s.runner().testProviders = t -> subs.computeIfAbsent(t.agent(), n -> ReplayProvider.ofReplies(texts(q.path("subs").path(n)), s.bus(), t));
        settle();
        for (JsonNode step : q.get("steps")) {
            String r;
            try {
                r = step(step);
            } catch (Exception e) {
                r = "E: " + e.getMessage();
            }
            settle();
            said.add("= " + r);
            look();
        }
        s.close();
        if (talk != null) {
            talk.join();
        }
        synchronized (events) {
            events.forEach((k, v) -> v.forEach(e -> said.add(k + ": " + e)));
        }
        AgentIsolate.GIVEN.stream().sorted(java.util.Comparator.comparing((String x) -> x.substring(0, x.indexOf(' ')))).forEach(g -> said.add("given: " + g));
        main.requests().forEach(r -> said.add("main read: " + r.messages().getLast().content()));
        new TreeMap<>(subs).forEach((n, p) -> {
            if (!p.requests().isEmpty()) {
                said.add(n + " is: " + p.requests().getFirst().system());
            }
            p.requests().forEach(r -> said.add(n + " read: " + r.messages().getLast().content()));
        });
        return said;
    }

    String step(JsonNode c) throws Exception {
        String named = c.path(1).asText(null);
        String a = !"$held".equals(named) ? named : s.heldQuestions().isEmpty() ? "sub-1" : s.heldQuestions().firstEntry().getKey();
        String b = c.path(2).asText(null);
        return switch (c.get(0).asText()) {
            case "turn" -> {
                if (s.pluginRunner() != null) {
                    publish(List.of("{\"type\":\"custom.a\",\"prime\":true}"), List.copyOf(plugins(s.pluginRunner()).values()));
                    settle();
                }
                yield String.valueOf(s.turn(a, d -> {}).reply());
            }
            case "deliver" -> {
                var r = s.deliveryTurn(d -> {});
                yield r == null ? "nothing" : r.reply();
            }
            case "attend" -> {
                s.attend(a);
                yield "";
            }
            case "talk" -> {
                if (talk != null && talk.isAlive()) {
                    yield "still talking";
                }
                String[] got = {null};
                Thread t = new Thread(() -> {
                    try {
                        TurnResult r = s.talk(a, b, d -> {});
                        got[0] = r.stopReason() + " " + r.reply();
                    } catch (RuntimeException e) {
                        got[0] = "E: " + e.getMessage();
                    }
                });
                talk = t;
                t.start();
                settle();
                yield t.isAlive() ? "it waits" : got[0];
            }
            case "stop" -> String.valueOf(s.stopSubagent(a));
            case "stopAll" -> s.stopSubagents().toString();
            case "close" -> s.closeSubagent(a, "/close");
            case "closeIdle" -> s.closeIdleSubagents("/close idle").toString();
            case "answer" -> String.valueOf(s.answer(a));
            case "web" -> String.valueOf(s.answerSubagent(a, Prompter.Answer.valueOf(b)));
            case "refusal" -> String.valueOf(s.subagentAnswerRefusal(a));
            case "start" -> s.startAgent(a, b);
            case "reply" -> String.valueOf(s.subagentReply(a));
            case "mode" -> String.valueOf(s.mode(a, "user"));
            case "events" -> {
                publish(texts(c.get(1)), List.copyOf(plugins(s.pluginRunner()).values()));
                yield "";
            }
            case "pick" -> String.valueOf(s.pluginAction(a, b, "terminal"));
            case "toggle" -> {
                if (s.pluginRunner().list().stream().anyMatch(i -> i.name().equals(a) && i.waiting() != null)) {
                    yield "it waits";
                }
                s.pluginToggle(a, c.get(2).asBoolean(), "terminal");
                yield "";
            }
            case "files" -> {
                files(c.get(1));
                yield changes(s.pluginChanges());
            }
            case "reload" -> changes(s.reloadPlugins("terminal"));
            default -> throw new IllegalStateException(c.toString());
        };
    }

    /** All at once: no plugin sees some of them before the others. */
    void publish(List<String> all, List<PluginRunner.P> hold) {
        if (hold.isEmpty()) {
            all.forEach(e -> s.bus().publishGuest(new Origin("main", 0), e));
            return;
        }
        synchronized (hold.getFirst().lock) {
            publish(all, hold.subList(1, hold.size()));
        }
    }

    static String changes(List<ExtensionChange> all) {
        return all.stream().map(c -> c.name() + " " + c.scope() + " " + c.what() + " " + c.detail()).toList().toString();
    }

    /** What the user can see now. */
    void look() {
        ArrayNode rows = Json.array();
        for (Session.Subagent a : s.subagents()) {
            ObjectNode o = rows.addObject();
            o.put("name", a.name()).put("agent", a.customAgent()).put("model", a.model()).put("id", a.modelId()).put("bg", a.background());
            o.put("status", a.status()).put("steps", a.steps()).put("open", a.open()).put("mode", a.mode()).put("current", a.current()).put("reply", a.replyLine());
        }
        said.add("agents " + Json.write(rows));
        List<String> held = new ArrayList<>();
        s.heldQuestions().forEach((k, v) -> held.add(k + "=" + v.summary() + (v.yesNoOnly() ? " (yes or no)" : "")));
        said.add("held " + held + ", to deliver " + s.deliveryPending() + ", running " + s.runningSubagents());
        if (s.pluginRunner() != null) {
            for (PluginRunner.Info i : s.pluginRunner().list()) {
                ObjectNode o = Json.object().put("name", i.name()).put("scope", i.scope()).put("status", i.status()).put("runs", i.runs()).put("allowed", i.allowed())
                        .put("asked", i.asked()).put("refused", i.refused()).put("waiting", i.waiting() == null ? "" : i.waiting()).put("line", i.line())
                        .put("error", i.error() == null ? "" : i.error());
                i.calls().forEach(o.putArray("calls")::add);
                i.rows().forEach(o.putArray("rows")::add);
                i.actions().forEach(o.putArray("actions")::add);
                said.add("plugin " + Json.write(o));
            }
            said.add("errors " + new TreeMap<>(s.pluginErrors()));
        }
    }

    /** Waits until nothing goes on: each agent that runs waits for the user or for its stop, and each plugin for the user or for the clock, which then moves. */
    void settle() throws Exception {
        for (; ; ) {
            until(this::quiet);
            PluginRunner r = s.pluginRunner();
            if (r == null || plugins(r).values().stream().allMatch(p -> p.idle() || p.waitingOp != null)) {
                return;
            }
            clock.advance(STEP);
        }
    }

    static void until(BooleanSupplier quiet) throws Exception {
        long end = System.nanoTime() + 60_000_000_000L;
        for (int still = 0; still < 6; still = quiet.getAsBoolean() ? still + 1 : 0) {
            if (System.nanoTime() > end) {
                throw new IllegalStateException("it doesn't settle");
            }
            Thread.sleep(3);
        }
    }

    boolean quiet() {
        for (Session.Subagent a : s.subagents()) {
            if (a.status().equals("running") && !AgentIsolate.SPINNING.contains(a.name())) {
                return false;
            }
        }
        PluginRunner r = s.pluginRunner();
        long now = clock.millis();
        for (PluginRunner.P p : r == null ? List.<PluginRunner.P>of() : plugins(r).values()) {
            synchronized (p.lock) {
                if (p.waitingOp == null
                        && (p.running
                                || p.pendingDisplay != null && now >= p.displayDueAt
                                || p.on && (p.pendingInit || !p.actions.isEmpty() || !p.queue.isEmpty() && now >= p.nextRunAt))) {
                    return false;
                }
            }
        }
        return true;
    }

    @SuppressWarnings("unchecked")
    static Map<String, PluginRunner.P> plugins(PluginRunner r) {
        try {
            var f = PluginRunner.class.getDeclaredField("plugins");
            f.setAccessible(true);
            return (Map<String, PluginRunner.P>) f.get(r);
        } catch (ReflectiveOperationException e) {
            throw new LinkageError("plugins", e);
        }
    }
}
