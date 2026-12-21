package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.ModelPrice;
import dev.jharness.config.PriceTier;
import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.function.UnaryOperator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 204 (D-233): compaction below a price tier. The replay claims a 1,000,000-token window, like Claude Haiku 5.5's, and
 * reports token counts; its price has a tier past 100,000 input tokens, so compaction starts at 95,000 rather than 800,000.
 */
class PriceTierCompactionTest {

    static final ModelPrice HAIKU =
            new ModelPrice(0.1, 0.5, 0.01, 0.125, List.of(new PriceTier(100_000, 0.5, 2.5, 0.05, 0.625)));

    @TempDir
    Path tmp;

    ReplayProvider replay;
    List<JsonNode> events;

    static JsonNode reply(String text) {
        return Json.object().put("reply", text);
    }

    static JsonNode counted(String text, int input) {
        return Json.object().put("reply", text).put("inputTokens", input).put("outputTokens", 100);
    }

    static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    interface Script {
        void run(Session s) throws Exception;
    }

    private void session(Settings settings, List<JsonNode> replies, UnaryOperator<ReplayProvider> setUp, Script script)
            throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                settings,
                Session.Access.prompter(op -> Prompter.Answer.ONCE),
                (bus, turns) ->
                        replay = setUp.apply(new ReplayProvider(replies, bus, turns).contextWindow(1_000_000)))) {
            script.run(s);
            log = s.logPath();
        }
        events = SessionLog.read(log);
    }

    private List<JsonNode> of(String type) {
        return events.stream().filter(e -> e.get("type").asText().equals(type)).toList();
    }

    /** AC-03, AC-02, AC-08: the request that would pass the tier is preceded by a compaction, and the events say so. */
    @Test
    void compactsBeforeTheRequestThatWouldPassTheTier() throws Exception {
        session(
                Settings.defaults(),
                List.of(counted(js("'step one done'"), 96_000), reply("Summary: step one ran."), reply("done")),
                r -> r.price(HAIKU),
                s -> {
                    var c = s.loop().context();
                    assertEquals(800_000, c.windowThreshold());
                    assertEquals(95_000, c.threshold(), "the first tier less 5%");
                    assertEquals("priceTier", c.reason());
                    assertEquals(100_000, c.priceTier());
                    assertEquals("done", s.loop().turn("go", d -> {}).stopReason());
                    assertEquals(3, replay.requests().size(), "the step, the summary, the next step");
                    assertEquals(
                            AgentLoop.COMPACT_SYSTEM, replay.requests().get(1).system());
                });
        JsonNode compacted = of("context.compacted").getFirst();
        assertEquals("auto", compacted.get("by").asText());
        assertEquals("priceTier", compacted.get("reason").asText());
        JsonNode first = of("model.completed").getFirst();
        assertEquals(0, first.get("priceTier").asInt(), "96,000 is under the tier");
        assertFalse(first.has("priceTierAbove"));
        assertEquals((96_000 * 0.1 + 100 * 0.5) / 1e6, first.get("costUsd").asDouble(), 1e-9);
    }

    /** AC-03: under the threshold nothing compacts, and D-077's threshold applies when it is lower than the tier's. */
    @Test
    void underTheTierNothingCompactsAndALowerWindowThresholdWins() throws Exception {
        session(Settings.defaults(), List.of(counted(js("'one'"), 90_000), reply("done")), r -> r.price(HAIKU), s -> {
            s.loop().turn("go", d -> {});
            assertEquals(2, replay.requests().size());
        });
        assertTrue(of("context.compacted").isEmpty());
        var usage = new AgentLoop.ContextUsage(0, 100_000, 0, 0.8, true, true, 0, 100_000, true);
        assertEquals(80_000, usage.threshold());
        assertEquals("window", usage.reason());
        assertEquals(
                80_000, new AgentLoop.ContextUsage(0, 100_000, 0, 0.8, true, true, 0, 0, true).threshold(), "no tiers");
    }

    /** AC-05, AC-02, AC-07: opted out, only D-077's threshold applies; the cost still uses the tier. */
    @Test
    void anOptedOutProfileKeepsItsContextAndPaysTheTier() throws Exception {
        session(
                Settings.defaults(),
                List.of(counted(js("'one'"), 96_000), counted(js("'two'"), 120_000), reply("done")),
                r -> r.price(HAIKU).compaction(0, false),
                s -> {
                    var c = s.loop().context();
                    assertEquals(800_000, c.threshold());
                    assertEquals("window", c.reason());
                    s.loop().turn("go", d -> {});
                    assertEquals(3, replay.requests().size(), "no summary request");
                });
        assertTrue(of("context.compacted").isEmpty());
        JsonNode passed = of("model.completed").get(1);
        assertEquals(1, passed.get("priceTier").asInt());
        assertEquals(100_000, passed.get("priceTierAbove").asLong());
        assertEquals((120_000 * 0.5 + 100 * 2.5) / 1e6, passed.get("costUsd").asDouble(), 1e-9);
    }

    /** AC-05: agent.autoCompact false still turns automatic compaction off; /compact still works under the tier. */
    @Test
    void autoCompactOffStillTurnsItOff() throws Exception {
        Settings off = Settings.parse("{\"agent\": {\"autoCompact\": false}}", "t");
        session(
                off,
                List.of(counted(js("'one'"), 96_000), reply("done"), reply("Summary."), reply("again")),
                r -> r.price(HAIKU),
                s -> {
                    s.loop().turn("go", d -> {});
                    assertEquals(2, replay.requests().size());
                    assertTrue(s.loop().compact().startsWith("Compacted the conversation"));
                });
        JsonNode c = of("context.compacted").getFirst();
        assertEquals("user", c.get("by").asText());
        assertFalse(c.has("reason"), "reason says what started an automatic compaction");
    }

    /** AC-04: the compaction request's transcript is cut so its prompt stays under the tier less the margin. */
    @Test
    void theCompactionRequestStaysUnderTheTier() throws Exception {
        ModelPrice low = new ModelPrice(1, 1, 1, 1, List.of(new PriceTier(20_000, 2, 2, 2, 2)));
        Settings off = Settings.parse("{\"agent\": {\"autoCompact\": false}}", "t");
        List<JsonNode> replies = new java.util.ArrayList<>();
        for (int i = 0; i < 15; i++) {
            replies.add(reply("ok " + i));
        }
        replies.add(reply("Summary."));
        String big = "word ".repeat(1_400);
        for (boolean below : List.of(true, false)) {
            session(off, replies, r -> r.price(low).compaction(0, below), s -> {
                for (int i = 0; i < 15; i++) {
                    s.loop().turn("turn " + i + " " + big, d -> {});
                }
                s.loop().compact();
            });
            ChatRequest summary = replay.requests().getLast();
            assertEquals(AgentLoop.COMPACT_SYSTEM, summary.system());
            String text = summary.messages().getFirst().content();
            int prompt = AgentLoop.estimate(summary.system()) + AgentLoop.estimate(text);
            if (below) {
                assertTrue(prompt < 19_000, "under 20,000 less 5%: " + prompt);
                assertTrue(text.contains("older messages left out"), "the oldest messages are left out to fit");
            } else {
                assertTrue(prompt > 20_000, "opted out, the window is the only bound: " + prompt);
                assertFalse(text.contains("older messages left out"));
            }
            try (var all = Files.walk(tmp)) {
                all.sorted(java.util.Comparator.reverseOrder())
                        .forEach(p -> p.toFile().delete());
            }
        }
    }

    /** AC-06: a profile's own compactAt wins over agent.compactAt. */
    @Test
    void aProfilesOwnCompactAtWins() throws Exception {
        Settings late = Settings.parse("{\"agent\": {\"compactAt\": 0.9}}", "t");
        session(
                late,
                List.of(counted(js("'one'"), 650_000), reply("Summary."), reply("done")),
                r -> r.compaction(0.6, true),
                s -> {
                    var c = s.loop().context();
                    assertEquals(0.6, c.compactAt());
                    assertEquals(600_000, c.threshold());
                    assertEquals("window", c.reason());
                    s.loop().turn("go", d -> {});
                    assertEquals(3, replay.requests().size(), "compacted at 60%, not agent.compactAt's 90%");
                });
        assertEquals("window", of("context.compacted").getFirst().get("reason").asText());
        session(late, List.of(counted(js("'one'"), 650_000), reply("done")), r -> r, s -> {
            assertEquals(900_000, s.loop().context().threshold(), "without its own, agent.compactAt");
            s.loop().turn("go", d -> {});
            assertEquals(2, replay.requests().size());
        });
    }

    /** AC-06: a subagent on another profile uses that profile's compactAt and tier, not the main agent's. */
    @Test
    void aSubagentUsesItsOwnProfilesValues() throws Exception {
        ReplayProvider[] sub = new ReplayProvider[1];
        session(
                Settings.defaults(),
                List.of(reply(js("JSON.parse(api.spawnAgent({task: 'look'})).reply")), reply("done")),
                r -> r,
                s -> {
                    s.runner().testProviders = t -> sub[0] = new ReplayProvider(
                                    List.of(counted(js("'looked'"), 96_000), reply("Sub summary."), reply("sub done")),
                                    s.bus(),
                                    t)
                            .contextWindow(1_000_000)
                            .price(HAIKU);
                    s.loop().turn("go", d -> {});
                    assertEquals(3, sub[0].requests().size(), "the subagent compacted below its own profile's tier");
                    assertEquals(2, replay.requests().size());
                    assertEquals(800_000, s.loop().context().threshold(), "main's profile has no tier");
                });
        List<JsonNode> compacted = of("context.compacted");
        assertEquals(1, compacted.size());
        assertNotEquals("main", compacted.getFirst().get("agent").asText());
        assertEquals("priceTier", compacted.getFirst().get("reason").asText());
    }

    static JsonNode error(String m) {
        return Json.object().put("error", m);
    }

    private long compactions(String by) {
        return of("context.compacted").stream()
                .filter(e -> e.get("by").asText().equals(by))
                .count();
    }

    /**
     * #329 review F1, round 2 N1: under a tier, a failed automatic compaction is tried at most once a turn; the next turn
     * tries again (a tenth of the window, D-077's wait, would pass the tier).
     */
    @Test
    void aFailedCompactionUnderTheTierWaitsForTheNextTurn() throws Exception {
        session(
                Settings.defaults(),
                List.of(
                        counted("hello", 96_000),
                        error("overloaded"),
                        counted(js("'a'"), 97_000),
                        counted(js("'b'"), 103_000),
                        reply("done"),
                        reply("Summary."),
                        reply("done again")),
                r -> r.price(HAIKU),
                s -> {
                    s.loop().turn("hi", d -> {});
                    assertEquals("done", s.loop().turn("go", d -> {}).reply());
                    assertEquals(5, replay.requests().size(), "no second try in the same turn");
                    assertEquals("done again", s.loop().turn("more", d -> {}).reply());
                    assertEquals(
                            AgentLoop.COMPACT_SYSTEM, replay.requests().get(5).system(), "the next turn tries again");
                });
        assertEquals(1, of("context.compact_failed").size());
        assertEquals(1, compactions("auto"));
    }

    /** #329 round 2 N1: a summary that always fails is asked for once a turn, however many steps the turn takes. */
    @Test
    void aCompactionThatKeepsFailingIsTriedOnceATurn() throws Exception {
        session(
                Settings.defaults(),
                List.of(
                        counted("hello", 96_000),
                        error("overloaded"),
                        counted(js("'a'"), 108_000),
                        counted(js("'b'"), 120_000),
                        counted(js("'c'"), 132_000),
                        reply("done"),
                        error("overloaded"),
                        counted(js("'d'"), 144_000),
                        reply("done again")),
                r -> r.price(HAIKU),
                s -> {
                    s.loop().turn("hi", d -> {});
                    s.loop().turn("go", d -> {});
                    assertEquals(1, summaries(), "one try in a turn of four steps");
                    s.loop().turn("more", d -> {});
                    assertEquals(2, summaries(), "and one more the next turn");
                });
        assertEquals(2, of("context.compact_failed").size());
    }

    private long summaries() {
        return replay.requests().stream()
                .filter(r -> AgentLoop.COMPACT_SYSTEM.equals(r.system()))
                .count();
    }

    /** #329 review F1: under a tier, a new turn tries again, since the last turn's messages can now be summarized. */
    @Test
    void underTheTierANewTurnTriesAgain() throws Exception {
        session(
                Settings.defaults(),
                List.of(
                        counted("hello", 96_000),
                        error("overloaded"),
                        counted("ok", 97_000),
                        reply("Summary."),
                        reply("done")),
                r -> r.price(HAIKU),
                s -> {
                    s.loop().turn("hi", d -> {});
                    s.loop().turn("go", d -> {});
                    assertEquals("done", s.loop().turn("more", d -> {}).reply());
                    assertEquals(
                            AgentLoop.COMPACT_SYSTEM, replay.requests().get(3).system());
                });
        assertEquals(1, compactions("auto"));
    }

    /** D-077's wait after a failed compaction stays as it was: a tenth of the window, across turns, with or without a tier. */
    @Test
    void d077sWaitStays() throws Exception {
        session(
                Settings.defaults(),
                List.of(
                        counted("hello", 810_000),
                        error("overloaded"),
                        counted("ok", 811_000),
                        reply("Summary."),
                        reply("done")),
                r -> r,
                s -> {
                    s.loop().turn("hi", d -> {});
                    s.loop().turn("go", d -> {});
                    s.loop().turn("more", d -> {});
                    assertNotEquals(
                            AgentLoop.COMPACT_SYSTEM,
                            replay.requests().get(3).system(),
                            "D-077: waits for a tenth of the window");
                });
    }

    /** #329 review F1, round 3 N3: a model switch clears the turn's tier try, so the new model's request tries again. */
    @Test
    void aModelSwitchClearsTheTiersTry() throws Exception {
        session(
                Settings.defaults(),
                List.of(
                        counted("hello", 96_000),
                        error("overloaded"),
                        counted(js("'a'"), 97_000),
                        reply("Summary."),
                        reply("done")),
                r -> r.price(HAIKU),
                s -> {
                    ReplayProvider inner = replay;
                    dev.jharness.llm.ModelProvider[] self = new dev.jharness.llm.ModelProvider[1];
                    self[0] = new dev.jharness.llm.ModelProvider() {
                        @Override
                        public String provider() {
                            return inner.provider();
                        }

                        @Override
                        public String model() {
                            return inner.model();
                        }

                        @Override
                        public int contextWindow() {
                            return inner.contextWindow();
                        }

                        @Override
                        public ModelPrice price() {
                            return inner.price();
                        }

                        @Override
                        public dev.jharness.llm.ChatReply stream(
                                ChatRequest request, java.util.function.Consumer<String> onDelta)
                                throws dev.jharness.llm.ModelException {
                            dev.jharness.llm.ChatReply r = inner.stream(request, onDelta);
                            if (inner.requests().size() == 3) {
                                // The user switches models while the turn's first step runs.
                                s.loop().useProvider(self[0]);
                            }
                            return r;
                        }
                    };
                    s.loop().useProvider(self[0]);
                    s.loop().turn("hi", d -> {});
                    assertEquals("done", s.loop().turn("go", d -> {}).reply());
                    assertEquals(
                            AgentLoop.COMPACT_SYSTEM,
                            replay.requests().get(1).system(),
                            "the turn's try, which failed");
                    assertEquals(
                            AgentLoop.COMPACT_SYSTEM, replay.requests().get(3).system(), "after the switch, another");
                });
        assertEquals(1, compactions("auto"));
    }

    /**
     * #329 review F2: under a tier, a current turn larger than a quarter of the tier's limit is summarized too (its prompt
     * kept, cut), so the compaction gets the context under the tier; a quarter of the window would keep a 98,000-token turn.
     */
    @Test
    void aLargeCurrentTurnIsSummarizedUnderTheTier() throws Exception {
        String big = "word ".repeat(68_600);
        session(
                Settings.defaults(),
                List.of(counted("hello", 5_000), reply("Summary."), reply("done")),
                r -> r.price(HAIKU),
                s -> {
                    s.loop().turn("hi", d -> {});
                    s.loop().turn(big, d -> {});
                    assertEquals(
                            AgentLoop.COMPACT_SYSTEM, replay.requests().get(1).system());
                    ChatRequest next = replay.requests().get(2);
                    assertTrue(
                            next.messages().getLast().content().length() < 10_000,
                            "the turn's prompt is cut, not kept whole");
                });
        JsonNode c = of("context.compacted").getFirst();
        assertTrue(c.get("tokensBefore").asInt() >= 95_000, c.toString());
        assertTrue(c.get("tokensAfter").asInt() < 95_000, "under the tier after compacting: " + c.get("tokensAfter"));
    }

    /**
     * #329 round 2 N2: under a tier, the current turn is kept whole when the system prompt, the summary and the turn fit
     * under the threshold: 70,000 tokens of history and a 30,000-token log keep the log.
     */
    @Test
    void aCurrentTurnThatFitsUnderTheTierIsKeptWhole() throws Exception {
        String log = "line ".repeat(21_000);
        session(
                Settings.defaults(),
                List.of(counted("hello", 70_000), reply("Summary."), reply("done")),
                r -> r.price(HAIKU),
                s -> {
                    s.loop().turn("hi", d -> {});
                    s.loop().turn(log, d -> {});
                    assertEquals(
                            AgentLoop.COMPACT_SYSTEM, replay.requests().get(1).system());
                    assertEquals(
                            log, replay.requests().get(2).messages().getLast().content(), "the log is kept whole");
                });
        assertTrue(of("context.compacted").getFirst().get("tokensAfter").asInt() < 95_000);
    }

    /**
     * #329 round 3 N3: a failed tier try uses up only the tier's try for the turn; D-077's window threshold still compacts
     * in the same turn. Window 130,000, tier 100,000: the tier threshold is 95,000 and D-077's 104,000.
     */
    @Test
    void aFailedTierTryLeavesTheWindowThresholdOn() throws Exception {
        session(
                Settings.defaults(),
                List.of(
                        counted("hello", 96_000),
                        error("overloaded"),
                        counted(js("'a'"), 100_000),
                        counted(js("'b'"), 106_000),
                        reply("Summary."),
                        reply("done")),
                r -> r.price(HAIKU).contextWindow(130_000),
                s -> {
                    var c = s.loop().context();
                    assertEquals(104_000, c.windowThreshold());
                    assertEquals(95_000, c.threshold());
                    s.loop().turn("hi", d -> {});
                    assertEquals("done", s.loop().turn("go", d -> {}).reply());
                    assertEquals(
                            AgentLoop.COMPACT_SYSTEM, replay.requests().get(1).system(), "the tier's try");
                    assertNotEquals(
                            AgentLoop.COMPACT_SYSTEM,
                            replay.requests().get(3).system(),
                            "100,000: the tier's try is used up");
                    assertEquals(
                            AgentLoop.COMPACT_SYSTEM,
                            replay.requests().get(4).system(),
                            "106,000: past D-077's threshold");
                });
        assertEquals(1, of("context.compact_failed").size());
        JsonNode c = of("context.compacted").getFirst();
        assertEquals("window", c.get("reason").asText());
    }

    /**
     * #329 round 4 N4: a tier compaction that works doesn't use up the turn's try; when the turn grows past the tier's
     * threshold again, it compacts again, so no request of a long turn is priced at the tier.
     */
    @Test
    void aWorkingTierCompactionCanRunAgainInTheSameTurn() throws Exception {
        session(
                Settings.defaults(),
                List.of(
                        counted(js("'a'"), 96_000),
                        reply("Summary."),
                        counted(js("'b'"), 97_000),
                        reply("Summary again."),
                        counted("done", 20_000)),
                r -> r.price(HAIKU),
                s -> {
                    assertEquals("done", s.loop().turn("go", d -> {}).reply());
                    assertEquals(2, summaries(), "two compactions in one turn");
                });
        assertEquals(2, compactions("auto"));
        assertTrue(
                of("model.completed").stream().allMatch(e -> e.get("priceTier").asInt() == 0),
                "no request at the tier");
    }
}
