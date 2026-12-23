package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import dev.jharness.testing.Tries;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.SplittableRandom;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.concurrent.CopyOnWriteArrayList;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 181 (D-217): model-based tests of the session flow. {@link Flow} is a small model of the allowed states and steps
 * of the main agent's turns, its questions, the prompt's queue, Esc and subagents; it is {@code tla/SessionFlow.tla} in
 * Java, with the same step names. Each run takes a seed and makes a random sequence of steps from it, each one allowed in
 * the model's state; it runs them against the real terminal UI and session ({@link Tui}, {@link Session}, the agent
 * loop, the subagent runner, the terminal prompter) with a model that answers only when the test says ({@link GatedModel}),
 * and after every step waits until the real state is the model's, or fails naming the seed, the steps and both states.
 *
 * <p>The seeds come from {@link Tries#seed()} ({@code -Djharness.seed=N}); {@code -Djharness.flow.runs=N} sets how many
 * sequences run, {@code -Djharness.flow.steps=N} how long each is, and {@code -Djharness.flow.seed=S} runs only the
 * sequence a failure named.
 */
class SessionFlowModelTest {

    static final int RUNS = Integer.getInteger("jharness.flow.runs", 12);
    static final int STEPS = Integer.getInteger("jharness.flow.steps", 24);
    /** {@code agent.autoTurns} in the runs, small so that the cap is reached. */
    static final int AUTO_TURNS = 2;
    /** Most messages a run types, background subagents it starts, foreground subagents it runs. */
    static final int MAX_MESSAGES = 5;

    static final int MAX_BACKGROUND = 3;
    static final int MAX_FOREGROUND = 2;
    /** How long a step may take to reach the model's state on a loaded runner. */
    static final Duration STEP_LIMIT = Duration.ofSeconds(30);

    @TempDir
    Path tmp;

    @Test
    void randomStepsKeepTheRealSessionInTheModelsState() throws Exception {
        Long only = Long.getLong("jharness.flow.seed");
        if (only != null) {
            run(only);
            return;
        }
        SplittableRandom seeds = new SplittableRandom(Tries.seed() ^ "session flow".hashCode());
        for (int i = 0; i < RUNS; i++) {
            run(seeds.nextLong());
        }
    }

    /**
     * Found by the seeded runs (seed 7784462625500570298): Esc on a turn of the user's while a background subagent's reply
     * waited started an automatic turn at once, so the agent went on by itself right after the user stopped it. Esc now stops
     * the chain of automatic turns whatever turn it stopped, as it did for an automatic one (spec 054).
     */
    @Test
    void escOnAUsersTurnStartsNoAutomaticTurn() throws Exception {
        steps(
                "esc after a reply waits",
                new Move(Step.TYPE, null),
                new Move(Step.SPAWN_BG, null),
                new Move(Step.SUB_DONE, "sub-1"),
                new Move(Step.ESC, null));
    }

    /** Esc while the main agent's question is asked in the terminal stops the question and the turn. */
    @Test
    void escOnAQuestionStopsItOnce() throws Exception {
        steps(
                "esc on a question",
                new Move(Step.TYPE, null),
                new Move(Step.MAIN_ASK, null),
                new Move(Step.ESC, null),
                new Move(Step.TYPE, null),
                new Move(Step.MAIN_DONE, null));
    }

    /** Esc while a foreground subagent runs stops it with its parent's turn; the queue goes next. */
    @Test
    void escStopsAForegroundSubagentWithItsParent() throws Exception {
        steps(
                "esc on a foreground subagent",
                new Move(Step.TYPE, null),
                new Move(Step.SPAWN_FG, null),
                new Move(Step.TYPE, null),
                new Move(Step.ESC, null),
                new Move(Step.MAIN_DONE, null));
    }

    /**
     * Found by the seeded runs (seed 7784462625500570298, step 17): Esc typed just after a question's answer, while the
     * prompt was coming back, was read by the question's Esc watcher, which did nothing with it, so the turn went on. Esc
     * there now stops the main turn, as at the prompt. "n", Enter and Esc arrive as one write here, so the Esc is read
     * after the answer, before the prompt reads again.
     */
    @Test
    void escRightAfterAnAnswerStopsTheTurn() throws Exception {
        drive("esc right after an answer", h -> {
            for (Move m : List.of(new Move(Step.TYPE, null), new Move(Step.MAIN_ASK, null))) {
                h.trace.add((h.trace.size() + 1) + ". " + m);
                h.act(m);
            }
            h.trace.add((h.trace.size() + 1) + ". ANSWER_NO and ESC in one write");
            h.flow.apply(new Move(Step.ANSWER_NO, null));
            h.flow.apply(new Move(Step.ESC, null));
            h.keys.type("n\r\u001b");
            h.settle("ANSWER_NO and ESC");
        });
    }

    /** One sequence; a failure names its seed and the steps that led to it. */
    private void run(long seed) throws Exception {
        drive("seed " + seed + " (rerun with -Djharness.flow.seed=" + seed + ")", h -> h.play(seed));
    }

    /** A fixed sequence, each step checked as the seeded runs check theirs. */
    private void steps(String name, Move... moves) throws Exception {
        drive(name, h -> {
            for (Move m : moves) {
                assertTrue(h.flow.enabled().contains(m), m + " is allowed in the model's state");
                h.trace.add((h.trace.size() + 1) + ". " + m);
                h.act(m);
            }
        });
    }

    private interface Play {
        void accept(Harness h) throws Exception;
    }

    private void drive(String name, Play play) throws Exception {
        Path dir = Files.createDirectories(
                tmp.resolve("run-" + Integer.toHexString(name.hashCode()) + "-" + System.nanoTime()));
        Harness h = new Harness(dir);
        try {
            h.start();
            play.accept(h);
            h.finish();
        } catch (Exception | AssertionError e) {
            throw new AssertionError(
                    "session flow failed, " + name + "\nsteps:\n" + String.join("\n", h.trace) + "\n" + e.getMessage()
                            + "\nscreen tail:\n" + h.screenTail(),
                    e);
        } finally {
            h.stop();
        }
    }

    // --- The model ---------------------------------------------------------------------------------------------------

    /** The main agent's place, as in SessionFlow.tla. */
    enum Main {
        IDLE,
        MODEL,
        QUESTION,
        FGSUB
    }

    /** A subagent's place; FINISHED waits for a main turn to deliver its reply. */
    enum Sub {
        MODEL,
        QUESTION,
        FINISHED,
        DELIVERED,
        STOPPED,
        CANCELLED,
        INTERRUPTED
    }

    /**
     * The steps, named as SessionFlow.tla's actions; each answer is its Claim, then Answered, and Esc its Esc, then
     * EscLands.
     */
    enum Step {
        TYPE,
        MAIN_DONE,
        MAIN_ASK,
        ANSWER_YES,
        ANSWER_NO,
        ANSWER_BROWSER,
        SPAWN_BG,
        SPAWN_FG,
        FG_DONE,
        ESC,
        SUB_DONE,
        SUB_ASK,
        SUB_ANSWER,
        STOP
    }

    /** A step with its subagent, if it has one. */
    record Move(Step step, String sub) {
        @Override
        public String toString() {
            return sub == null ? step.name() : step + " " + sub;
        }
    }

    /** The model: what the session should be doing now. */
    static final class Flow {
        Main main = Main.IDLE;
        boolean auto;
        final List<String> queue = new ArrayList<>();
        int typed;
        int autoRun;
        /** Each main turn's prompt, in order ({@link Session#AUTO_PROMPT} for an automatic one). */
        final List<String> prompts = new ArrayList<>();
        /** Each ended main turn's stop reason, in order. */
        final List<String> stops = new ArrayList<>();
        /** Every subagent by name, the foreground ones too. */
        final Map<String, Sub> subs = new TreeMap<>();

        final List<String> background = new ArrayList<>();
        int spawned;
        int foreground;
        String fg;
        int questions;

        boolean busy() {
            return main != Main.IDLE;
        }

        boolean deliveryPending() {
            return background.stream().anyMatch(s -> subs.get(s) == Sub.FINISHED);
        }

        long runningBackground() {
            return background.stream()
                    .filter(s -> subs.get(s) == Sub.MODEL || subs.get(s) == Sub.QUESTION)
                    .count();
        }

        List<Move> enabled() {
            List<Move> m = new ArrayList<>();
            if (typed < MAX_MESSAGES && main != Main.QUESTION) {
                m.add(new Move(Step.TYPE, null));
            }
            switch (main) {
                case MODEL -> {
                    m.add(new Move(Step.MAIN_DONE, null));
                    m.add(new Move(Step.MAIN_ASK, null));
                    if (background.size() < MAX_BACKGROUND && runningBackground() < 4) {
                        m.add(new Move(Step.SPAWN_BG, null));
                    }
                    if (foreground < MAX_FOREGROUND) {
                        m.add(new Move(Step.SPAWN_FG, null));
                    }
                    m.add(new Move(Step.ESC, null));
                }
                case QUESTION -> {
                    m.add(new Move(Step.ANSWER_YES, null));
                    m.add(new Move(Step.ANSWER_NO, null));
                    m.add(new Move(Step.ANSWER_BROWSER, null));
                    m.add(new Move(Step.ESC, null));
                }
                case FGSUB -> {
                    m.add(new Move(Step.FG_DONE, null));
                    m.add(new Move(Step.ESC, null));
                }
                case IDLE -> {}
            }
            for (String s : background) {
                switch (subs.get(s)) {
                    case MODEL -> {
                        m.add(new Move(Step.SUB_DONE, s));
                        m.add(new Move(Step.SUB_ASK, s));
                        if (main != Main.QUESTION) {
                            m.add(new Move(Step.STOP, s));
                        }
                    }
                    case QUESTION -> {
                        m.add(new Move(Step.SUB_ANSWER, s));
                        if (main != Main.QUESTION) {
                            m.add(new Move(Step.STOP, s));
                        }
                    }
                    default -> {}
                }
            }
            return m;
        }

        /** A main turn starts; finished background replies go with it. */
        private void start(String prompt, boolean isAuto) {
            main = Main.MODEL;
            auto = isAuto;
            prompts.add(prompt);
            for (String s : background) {
                if (subs.get(s) == Sub.FINISHED) {
                    subs.put(s, Sub.DELIVERED);
                }
            }
        }

        /** The running turn ended with {@code stop}; SessionFlow.tla's After. */
        private void after(String stop, int ar) {
            stops.add(stop);
            if (!queue.isEmpty()) {
                String joined = String.join("\n\n", queue);
                queue.clear();
                autoRun = 0;
                start(joined, false);
            } else if (deliveryPending() && ar < AUTO_TURNS) {
                autoRun = ar + 1;
                start(Session.AUTO_PROMPT, true);
            } else {
                autoRun = ar;
                main = Main.IDLE;
                auto = false;
            }
        }

        /** Applies {@code m}; returns the message typed, for TYPE. */
        String apply(Move m) {
            switch (m.step()) {
                case TYPE -> {
                    String text = "message " + (++typed);
                    if (main == Main.IDLE) {
                        autoRun = 0;
                        start(text, false);
                    } else {
                        queue.add(text);
                    }
                    return text;
                }
                case MAIN_DONE -> after("done", autoRun);
                case MAIN_ASK -> {
                    main = Main.QUESTION;
                    questions++;
                }
                case ANSWER_YES, ANSWER_NO, ANSWER_BROWSER -> main = Main.MODEL;
                case SPAWN_BG -> {
                    String s = "sub-" + (++spawned);
                    subs.put(s, Sub.MODEL);
                    background.add(s);
                }
                case SPAWN_FG -> {
                    fg = "sub-" + (++spawned);
                    foreground++;
                    subs.put(fg, Sub.MODEL);
                    main = Main.FGSUB;
                }
                case FG_DONE -> {
                    subs.put(fg, Sub.DELIVERED);
                    fg = null;
                    main = Main.MODEL;
                }
                case ESC -> {
                    if (main == Main.FGSUB) {
                        subs.put(fg, Sub.INTERRUPTED);
                        fg = null;
                    }
                    // Spec 181: Esc stops the chain of automatic turns whatever turn it stopped.
                    after("interrupted", AUTO_TURNS);
                }
                case SUB_DONE -> {
                    subs.put(m.sub(), Sub.FINISHED);
                    if (main == Main.IDLE && autoRun < AUTO_TURNS) {
                        autoRun++;
                        start(Session.AUTO_PROMPT, true);
                    }
                }
                case SUB_ASK -> subs.put(m.sub(), Sub.QUESTION);
                case SUB_ANSWER -> subs.put(m.sub(), Sub.MODEL);
                case STOP -> subs.put(m.sub(), Sub.STOPPED);
            }
            return null;
        }

        /** The agents whose model call waits now. */
        java.util.Set<String> waiting() {
            TreeSet<String> w = new TreeSet<>();
            if (main == Main.MODEL) {
                w.add("main");
            }
            subs.forEach((s, p) -> {
                if (p == Sub.MODEL) {
                    w.add(s);
                }
            });
            return w;
        }

        /** Each subagent's status as {@code /agents} shows it. */
        Map<String, String> statuses() {
            TreeMap<String, String> st = new TreeMap<>();
            subs.forEach((s, p) -> st.put(
                    s,
                    switch (p) {
                        case MODEL -> "running";
                        case QUESTION -> "waiting";
                        case FINISHED, DELIVERED -> "done";
                        case STOPPED, CANCELLED -> "stopped";
                        case INTERRUPTED -> "interrupted";
                    }));
            return st;
        }

        View view() {
            return new View(
                    busy(),
                    List.copyOf(queue),
                    waiting(),
                    main == Main.QUESTION ? 1 : 0,
                    0,
                    statuses(),
                    deliveryPending(),
                    List.copyOf(prompts),
                    List.copyOf(stops));
        }
    }

    /**
     * What is compared after every step: whether a main turn runs, the queue, whose model call waits, the main agent's
     * question asked in the terminal and held ones, each subagent's status, whether a reply waits for delivery, and the
     * main turns started and ended (from the session's events).
     */
    record View(
            boolean busy,
            List<String> queue,
            java.util.Set<String> waiting,
            int asking,
            int held,
            Map<String, String> subs,
            boolean deliveryPending,
            List<String> prompts,
            List<String> stops) {}

    // --- The real thing ----------------------------------------------------------------------------------------------

    /** A live TUI and its session on a gated model, driven one step at a time. */
    static final class Harness {
        final Path dir;
        final ByteArrayOutputStream screen = new ByteArrayOutputStream();
        final KeyFeed keys = new KeyFeed();
        final List<Event> events = new CopyOnWriteArrayList<>();
        final List<String> trace = new ArrayList<>();
        /** Broken rules seen in the event stream as it happened (two main turns at once, an event after the end). */
        final List<String> faults = new CopyOnWriteArrayList<>();

        final Flow flow = new Flow();
        Tui tui;
        Session session;
        GatedModel model;
        Thread ui;
        volatile Throwable uiFailed;
        private int mainRunning;

        Harness(Path dir) {
            this.dir = dir;
        }

        void start() throws Exception {
            var raw = new org.jline.terminal.Attributes();
            raw.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
            Terminal t = new ExternalTerminal(
                    null,
                    "test",
                    "xterm-256color",
                    keys,
                    screen,
                    StandardCharsets.UTF_8,
                    Terminal.SignalHandler.SIG_DFL,
                    false,
                    raw,
                    org.jline.terminal.Size.of(200, 50));
            tui = new Tui(t, null, Map.of());
            // The model has no clock: each Esc is one of its own, never the double of the one before.
            tui.stopAgainNanos = 0;
            Path ws = Files.createDirectories(dir.resolve("ws"));
            session = Session.open(
                    dir.resolve("home"),
                    ws,
                    Settings.parse("{\"agent\":{\"autoTurns\":" + AUTO_TURNS + "}}", "t"),
                    Session.Access.prompter(tui.prompter()).interactive(true),
                    (bus, turns) -> model = new GatedModel(bus, turns));
            session.bus().subscribe(this::seen);
            ui = Thread.ofPlatform().name("flow-tui").start(() -> {
                try {
                    tui.run(session);
                } catch (Throwable e) {
                    uiFailed = e;
                }
            });
            settle("the start");
        }

        /** Every event as it is published: at most one main turn runs, and nothing runs after the session closed. */
        private synchronized void seen(Event e) {
            events.add(e);
            if (!e.agent().equals("main")) {
                return;
            }
            if (e.type().equals("turn.started")) {
                mainRunning++;
                if (mainRunning > 1) {
                    faults.add("two main turns at once at " + e.type() + " " + e.body());
                }
            } else if (e.type().equals("turn.completed")) {
                mainRunning--;
            }
        }

        void play(long seed) throws Exception {
            SplittableRandom r = new SplittableRandom(seed);
            for (int i = 0; i < STEPS; i++) {
                List<Move> moves = flow.enabled();
                if (moves.isEmpty()) {
                    // Idle with nothing left to type: the run is over.
                    break;
                }
                Move m = moves.get(r.nextInt(moves.size()));
                trace.add((i + 1) + ". " + m);
                act(m);
            }
        }

        /** Does {@code m} to the real session, then waits for the model's state. */
        void act(Move m) throws Exception {
            Main before = flow.main;
            String fg = flow.fg;
            int question = flow.questions;
            String text = flow.apply(m);
            switch (m.step()) {
                case TYPE -> keys.type(text + "\r");
                case MAIN_DONE -> model.reply("main", "Done.");
                case MAIN_ASK -> model.reply("main", js("api.writeFile('q" + flow.questions + ".txt', 'x')"));
                case ANSWER_YES -> keys.type("y\r");
                case ANSWER_NO -> keys.type("n\r");
                case ANSWER_BROWSER -> tui.prompter().answer(asked(), Prompter.Answer.ONCE, "browser");
                case SPAWN_BG -> model.reply("main", js("api.spawnAgent({task: 'look around', background: true})"));
                case SPAWN_FG -> model.reply("main", js("api.spawnAgent({task: 'look here'})"));
                case FG_DONE -> model.reply(fg, "Looked here.");
                case ESC -> keys.type("\u001b");
                case SUB_DONE -> model.reply(m.sub(), "Looked around.");
                case SUB_ASK ->
                    model.reply(m.sub(), js("api.writeFile('" + m.sub() + "-" + flow.spawned + ".txt', 'x')"));
                case SUB_ANSWER ->
                    assertNull(
                            session.answerSubagent(m.sub(), Prompter.Answer.ONCE),
                            "the browser's answer to " + m.sub());
                case STOP -> keys.type("/stop " + m.sub() + "\r");
            }
            settle(m.toString());
            // A question takes one answer: a late one is refused, and says why.
            if (before == Main.QUESTION
                    && (m.step() == Step.ANSWER_YES
                            || m.step() == Step.ANSWER_NO
                            || m.step() == Step.ANSWER_BROWSER
                            || m.step() == Step.ESC)) {
                long id = lastQuestion;
                IllegalStateException late = assertThrows(
                        IllegalStateException.class,
                        () -> tui.prompter().answer(id, Prompter.Answer.DENY, "browser"),
                        "question " + question + " took a second answer");
                assertTrue(
                        late.getMessage().startsWith("Already answered")
                                || late.getMessage().contains("stopped")
                                || late.getMessage().contains("isn't waiting"),
                        late.getMessage());
            }
            if (m.step() == Step.SUB_ANSWER) {
                assertNotNull(
                        session.answerSubagent(m.sub(), Prompter.Answer.DENY),
                        m.sub() + "'s question took a second answer");
            }
        }

        private long lastQuestion = -1;

        /** The id of the question asked in the terminal now. */
        private long asked() {
            var w = tui.prompter().waiting();
            assertEquals(1, w.size(), "one question waits: " + w);
            lastQuestion = w.getFirst().id();
            return lastQuestion;
        }

        /** Waits until the real session is in the model's state. */
        void settle(String step) {
            View want = flow.view();
            View[] got = {null};
            try {
                Await.until("the model's state after " + step, STEP_LIMIT, () -> {
                    if (uiFailed != null || !faults.isEmpty() || !model().faults.isEmpty()) {
                        return true;
                    }
                    got[0] = observe();
                    return got[0].equals(want) && ready(want);
                });
            } catch (AssertionError e) {
                throw new AssertionError("after " + step + ":\n  model: " + want + "\n  real:  " + got[0], e);
            }
            assertNull(uiFailed, "the TUI failed");
            assertEquals(List.of(), faults);
            assertEquals(List.of(), model().faults);
            if (flow.main == Main.QUESTION) {
                asked();
            }
        }

        private GatedModel model() {
            return model;
        }

        /**
         * Beyond the view: the terminal reads again, so typed keys reach what the model expects. A question asked in the
         * terminal is being read, so typed keys answer it; otherwise the prompt reads, and no question's Esc watcher holds
         * the terminal (keys typed while one does come back as text in the next prompt, spec 154).
         */
        private boolean ready(View want) {
            return tui.reading() && (want.asking() == 1 || tui.prompter().watcher == null);
        }

        View observe() {
            List<String> queue;
            synchronized (tui.turns) {
                queue = List.copyOf(tui.queued);
            }
            var waiting = tui.prompter().waiting();
            int asking = (int)
                    waiting.stream().filter(TerminalPrompter.Waiting::asking).count();
            int held = waiting.size() - asking;
            TreeMap<String, String> subs = new TreeMap<>();
            session.subagents().forEach(s -> subs.put(s.name(), s.status()));
            List<String> prompts = new ArrayList<>();
            List<String> stops = new ArrayList<>();
            for (Event e : events) {
                if (e.agent().equals("main") && e.type().equals("turn.started")) {
                    prompts.add(e.body().path("prompt").asText());
                } else if (e.agent().equals("main") && e.type().equals("turn.completed")) {
                    stops.add(e.body().path("stopReason").asText());
                }
            }
            return new View(
                    !tui.idle(), queue, model.waiting(), asking, held, subs, session.deliveryPending(), prompts, stops);
        }

        /** {@code /exit} after the steps: the running turn stops, every subagent ends, nothing is left. */
        void finish() throws Exception {
            if (flow.main == Main.QUESTION) {
                trace.add("end. ANSWER_NO");
                act(new Move(Step.ANSWER_NO, null));
            }
            trace.add("end. /exit");
            keys.type("/exit\r");
            ui.join(STEP_LIMIT.toMillis());
            assertFalse(ui.isAlive(), "the TUI ended after /exit");
            assertNull(uiFailed, "the TUI failed");
            session.close();
            Session s = session;
            session = null;
            assertEquals(List.of(), faults);
            assertEquals(List.of(), model.faults);
            assertEquals(java.util.Set.of(), model.waiting(), "no model call waits after the session closed");
            for (Session.Subagent sub : s.subagents()) {
                assertNotEquals("running", sub.status(), sub.name() + " ended with the session");
            }
            // Every message typed went to the model exactly once, in order, unless /exit dropped it from the queue.
            List<String> sent = new ArrayList<>();
            for (String p : flow.prompts) {
                if (!p.equals(Session.AUTO_PROMPT)) {
                    sent.addAll(List.of(p.split("\n\n")));
                }
            }
            List<String> expected = new ArrayList<>();
            for (int i = 1; i <= flow.typed - flow.queue.size(); i++) {
                expected.add("message " + i);
            }
            assertEquals(expected, sent, "each message sent once, in order");
            // Every turn that started ended, and every question asked got one decision.
            long started =
                    events.stream().filter(e -> e.type().equals("turn.started")).count();
            long completed = events.stream()
                    .filter(e -> e.type().equals("turn.completed"))
                    .count();
            assertEquals(started, completed, "every turn ended");
            long asked = events.stream()
                    .filter(e -> e.type().equals("permission.asked"))
                    .count();
            long decided = events.stream()
                    .filter(e -> e.type().equals("permission.decided"))
                    .count();
            assertTrue(decided >= asked, "every question got its decision: asked " + asked + ", decided " + decided);
        }

        void stop() throws Exception {
            keys.end();
            if (ui != null) {
                ui.join(STEP_LIMIT.toMillis());
            }
            if (session != null) {
                session.close();
            }
        }

        String screenTail() {
            String sc =
                    screen.toString(StandardCharsets.UTF_8).replaceAll("\u001b(\\[[0-9;?>]*[a-zA-Z]|[78=>]|\\(.)", "");
            return sc.length() > 3000 ? sc.substring(sc.length() - 3000) : sc;
        }
    }

    static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    // --- The model's own checks --------------------------------------------------------------------------------------

    /** The Java model keeps SessionFlow.tla's invariants on every step of many random runs. */
    @Test
    void theModelKeepsTheInvariants() {
        SplittableRandom r = new SplittableRandom(Tries.seed());
        for (int run = 0; run < 2000; run++) {
            Flow f = new Flow();
            for (int i = 0; i < 40; i++) {
                List<Move> moves = f.enabled();
                if (moves.isEmpty()) {
                    break;
                }
                Move m = moves.get(r.nextInt(moves.size()));
                Main before = f.main;
                int queued = f.queue.size();
                f.apply(m);
                assertTrue(f.queue.isEmpty() || f.busy(), "a message waits only while a turn runs");
                assertTrue(f.autoRun <= AUTO_TURNS, "automatic turns stay under the cap");
                assertTrue(
                        f.fg == null || f.main == Main.FGSUB, "a foreground subagent runs only in its parent's turn");
                if (m.step() == Step.ESC) {
                    assertTrue(
                            f.main == Main.IDLE || queued > 0 && !f.auto,
                            "Esc returns to idle unless typed messages go next, from " + before);
                }
                assertEquals(f.prompts.size(), f.stops.size() + (f.busy() ? 1 : 0), "one main turn at a time");
            }
        }
    }
}
