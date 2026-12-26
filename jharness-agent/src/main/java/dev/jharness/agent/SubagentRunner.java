package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.ConfigException;
import dev.jharness.config.Secrets;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.llm.ModelProvider;
import dev.jharness.llm.ModelProviders;
import dev.jharness.sandbox.AgentIsolate;
import dev.jharness.sandbox.ApiServices;
import dev.jharness.sandbox.IsolateManager;
import dev.jharness.sandbox.Subagents;
import dev.jharness.security.Decision;
import dev.jharness.security.Operation;
import dev.jharness.security.PermissionGate;
import dev.jharness.security.Prompter;
import dev.jharness.security.Unattended;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * {@code api.spawnAgent} (spec 026, D-064): a subagent is a fresh agent loop with its own conversation and
 * its own isolate (the {@code subagent} sandbox profile). It shares the session's files, tools, rules and
 * permission gate, narrowed by the custom agent it runs as. It can't spawn agents itself.
 */
final class SubagentRunner implements Subagents {

    static final int MAX_TASK_CHARS = 20_000;
    /** How long {@code /stop} and closing the session wait for a stopped subagent to end. */
    static final long STOP_WAIT_MS = 5_000;

    static final String NOTE = """

            # You are a subagent

            Another agent gave you the task in the first message. It reads only your final reply, so end with a \
            reply without a code block that holds everything it needs: what you found or did, with file paths. \
            You can't start subagents yourself.
            """;

    private static final Set<String> FIELDS = Set.of("task", "agent", "model", "maxSteps", "background", "mode");

    private final Path home;
    private final Path workspace;
    private final boolean trusted;
    private final Settings settings;
    private final Secrets secrets;
    private final EventBus bus;
    private final TurnCounter parentTurns;
    private volatile String context;
    /** Spec 144: a profile name (null for the session's default list) to its instruction files. */
    private volatile java.util.function.Function<String, java.util.List<InstructionFiles.File>> instructions =
            p -> java.util.List.of();

    private volatile String userMd;
    private volatile String toolsText = "";
    private final AtomicInteger started = new AtomicInteger();
    private final Map<Integer, AtomicInteger> perTurn = new ConcurrentHashMap<>();
    private volatile ApiServices parentServices;
    private volatile AgentLoop parentLoop;
    private volatile String profile;
    /** Tests: a provider per subagent, by its counter (whose agent() is its name). */
    volatile java.util.function.Function<TurnCounter, ModelProvider> testProviders;
    /** Spec 206: the session's model body log, for subagents whose profile logs bodies. */
    private volatile dev.jharness.events.BodyLog bodies;

    void bodies(dev.jharness.events.BodyLog b) {
        this.bodies = b;
    }

    SubagentRunner(
            Path home,
            Path workspace,
            boolean trusted,
            Settings settings,
            Secrets secrets,
            EventBus bus,
            TurnCounter parentTurns) {
        this.home = home;
        this.workspace = workspace;
        this.trusted = trusted;
        this.settings = settings;
        this.secrets = secrets;
        this.bus = bus;
        this.parentTurns = parentTurns;
        bus.subscribe(this::observe);
    }

    /** Once the session's services and loop exist: the workspace context and memory go into each subagent's prompt. */
    void bind(
            ApiServices services,
            AgentLoop loop,
            String context,
            java.util.function.Function<String, java.util.List<InstructionFiles.File>> instructions,
            String userMd,
            String toolsText) {
        this.toolsText = toolsText;
        this.parentServices = services;
        this.parentLoop = loop;
        this.context = context;
        this.instructions = instructions;
        this.userMd = userMd;
    }

    /** Spec 175: after {@code /extensions reload}, the memory and the tools text the next subagent's prompt gets. */
    void usePromptText(String userMd, String toolsText) {
        this.userMd = userMd;
        this.toolsText = toolsText;
    }

    /** The session's current model profile, so a subagent gets its own client for it; null shares the session's provider. */
    void profile(String name) {
        this.profile = name;
    }

    /** One subagent of this session: its request, its live loop and how it ended (spec 027). */
    static final class Run {
        final String name;
        final String task;
        final String customAgent;
        final String model;
        /** Spec 140: the model id its provider calls, resolved at its start; a later /model of main doesn't change it. */
        final String modelId;

        final boolean background;
        final int maxSteps;
        /** Spec 069: the mode it asked for or its custom agent sets, or null for the session's. */
        volatile dev.jharness.security.PermissionMode mode;
        /** When its current turn began; a continuation (spec 080) starts a new one. */
        volatile long t0 = System.nanoTime();

        volatile CompletableFuture<String> done = new CompletableFuture<>();
        /** Spec 080: who started it (a /a-NAME run is the user's), its custom agent's tools (null for all) and its turn counter. */
        volatile boolean byUser;

        volatile java.util.Set<String> tools;
        volatile TurnCounter turns;
        volatile AgentLoop loop;
        /** Spec 165: the instructions list of the profile it runs on, for the folder files it touches. */
        volatile java.util.List<String> listed = java.util.List.of();

        volatile String status = "running";
        /** Spec 169: the model provider built for this subagent, closed when it is; null when it shares the parent's. */
        volatile ModelProvider ownProvider;

        final java.util.concurrent.atomic.AtomicInteger steps = new java.util.concurrent.atomic.AtomicInteger();
        volatile long durationMs = -1;
        volatile String reply = "";
        /** Why it ended in an error, or null. */
        volatile String error;
        /** Spec 131: the latest api call's summary while it runs, for the browser's agent card; null before the first. */
        volatile String current;
        /** Spec 131: the first line of its last reply, one line and capped, for the browser's agent card. */
        volatile String replyLine = "";

        volatile boolean stopped;
        volatile boolean collected;
        /** Kept after the task so the user can talk to the subagent (spec 032); closed with the session or when too many are open. */
        volatile AgentIsolate isolate;

        volatile boolean open = true;
        /** Spec 148: when its last turn ended (System.nanoTime), for api.agents' idleMs; -1 while it hasn't ended. */
        volatile long endedAt = -1;
        /** The question it is waiting on for the user (spec 033), or null. */
        volatile String waiting;
        /** Spec 099: that question in full, for the browser. */
        volatile Operation waitingOp;
        /** Spec 099: the browser's answer to the held question, which it takes without the terminal. */
        volatile Prompter.Answer webAnswer;
        /** Spec 120: how its last held question was answered, such as {@code browser: yes}, for a late answer; null for none. */
        volatile String lastAnswered;
        /** {@code /answer} (spec 054): ask its held question now, without switching to it. */
        volatile boolean answerNow;
        /** True while its held question is being asked. */
        volatile boolean asking;
        /** Completed once the question {@code /answer} woke was answered. */
        volatile CompletableFuture<Void> answered;

        /** Wakes a question it holds, so a stop doesn't wait for the time limit. */
        volatile Runnable wake = () -> {};

        Run(
                String name,
                String task,
                String customAgent,
                String model,
                String modelId,
                boolean background,
                int maxSteps) {
            this.name = name;
            this.task = task;
            this.customAgent = customAgent;
            this.model = model;
            this.modelId = modelId;
            this.background = background;
            this.maxSteps = maxSteps;
        }

        boolean running() {
            return status.equals("running");
        }

        /** Steps so far while it runs, else the final count. */
        int stepsSoFar() {
            AgentLoop l = loop;
            return running() && l != null ? l.stepsNow() : steps.get();
        }

        long elapsedMs() {
            return durationMs >= 0 ? durationMs : (System.nanoTime() - t0) / 1_000_000;
        }

        /** Stops the run: its loop now, or before its first step. */
        void stop() {
            stopped = true;
            wake.run();
            AgentLoop l = loop;
            if (l != null) {
                l.cancel();
            }
        }
    }

    /** For {@code /agents} and {@code api.agents}: one row per subagent, oldest first. */
    record Info(
            String name,
            String task,
            String customAgent,
            String model,
            String modelId,
            boolean background,
            String status,
            int steps,
            long durationMs,
            boolean open,
            String mode,
            boolean byUser,
            int contextTokens,
            String current,
            String replyLine,
            long idleMs) {}

    /** Spec 131: how long the card's current step and reply preview may be. */
    static final int CARD_LINE = 200;

    /** Spec 131: text on one line for the browser's agent card: control characters gone, spaces collapsed, at most {@code max}. */
    static String cardLine(String s, int max) {
        if (s == null) {
            return "";
        }
        String one = s.replaceAll("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]", " ")
                .replaceAll("\\s+", " ")
                .strip();
        if (one.length() <= max) {
            return one;
        }
        // Never half of a surrogate pair (an emoji, say).
        int end = Character.isHighSurrogate(one.charAt(max - 1)) ? max - 1 : max;
        return one.substring(0, end) + "…";
    }

    /** Spec 131: a reply's first line with text, without a heading's {@code #}s, for the card's preview. */
    static String firstLine(String reply) {
        if (reply == null) {
            return "";
        }
        for (String line : reply.split("\\R")) {
            String t = line.strip().replaceFirst("^#{1,6}\\s+", "");
            if (!t.isEmpty() && !t.startsWith("```")) {
                return cardLine(t, CARD_LINE);
            }
        }
        return "";
    }

    /** Spec 131: keeps each running subagent's latest api call, from the {@code api.call} events it already emits. */
    private void observe(dev.jharness.events.Event e) {
        if (!e.type().equals("api.call") || e.agent() == null) {
            return;
        }
        for (Run r : runs) {
            if (r.name.equals(e.agent()) && r.running()) {
                JsonNode summary = e.body().get("summary");
                JsonNode api = e.body().get("api");
                String text = summary != null && !summary.asText().isBlank()
                        ? summary.asText()
                        : api == null ? "" : api.asText();
                r.current = cardLine(text, CARD_LINE);
            }
        }
    }

    /** Spec 069: the session's permission engine, for subagents that run stricter; null with a fixed gate (tests). */
    private volatile dev.jharness.security.PermissionEngine engine;

    void useEngine(dev.jharness.security.PermissionEngine e) {
        engine = e;
    }

    /** Spec 079: the saved functions, which every subagent's blocks have as {@code fn}. */
    private volatile FunctionLibrary functions;

    void useFunctions(FunctionLibrary f) {
        functions = f;
    }

    /** Spec 122: the skills, which every subagent's prompt lists and its api.skill loads. */
    private volatile SkillLibrary skills;

    void useSkills(SkillLibrary s) {
        skills = s;
    }

    /** Spec 165: folder instruction files; each subagent has its own record of those it has. */
    private volatile FolderInstructions folderFiles;

    void useFolderInstructions(FolderInstructions f) {
        folderFiles = f;
    }

    /** Spec 069: the mode a subagent's calls are decided in now. */
    private String modeOf(Run r) {
        dev.jharness.security.PermissionEngine e = engine;
        if (e != null) {
            return e.mode(r.name).wire();
        }
        return r.mode != null ? r.mode.wire() : "ask";
    }

    /** Subagents kept open for talking when idle; the oldest idle one beyond this is closed. */
    static final int MAX_OPEN = 16;
    /** Put before a message the user types to a subagent, so it knows who is asking now. */
    static final String FROM_USER =
            "The user is talking to you directly now (not the agent that gave you the task). They say:\n\n";

    /** The subagent the user switched to (spec 032): its questions are asked, not denied as unattended. */
    private volatile String attended;
    /** Whether someone could answer a held question (an interactive session) and settings say wait (spec 033). */
    private volatile boolean holdQuestions;

    private final Object attention = new Object();
    /** Tests: a shorter wait than settings allow. */
    volatile java.time.Duration questionWait;

    /** Interactive sessions hold background questions when {@code agent.backgroundQuestions} is wait (D-072). */
    void holdQuestions(boolean interactive) {
        holdQuestions = interactive && settings.agent().backgroundQuestions().equals("wait");
    }

    /**
     * A background subagent's question (spec 033): it waits until the user switches to the subagent, then
     * is asked; or, after {@code agent.backgroundQuestionWait} or when the subagent is stopped, refused.
     */
    private Prompter.Answer await(String agent, Operation op, Prompter real) {
        Run run = find(agent);
        if (agent.equals(attended)) {
            return real.ask(op);
        }
        // An /answer meant for an earlier question that ended first doesn't answer this one.
        run.answerNow = false;
        run.webAnswer = null;
        run.lastAnswered = null;
        run.waitingOp = op;
        run.waiting = op.summary();
        bus.publish(
                new dev.jharness.events.Origin(agent, parentTurns.current()),
                "subagent.waiting",
                Json.object().put("api", op.api()).put("summary", op.summary()));
        java.time.Duration limit =
                questionWait != null ? questionWait : settings.agent().backgroundQuestionWait();
        long deadline = System.nanoTime() + limit.toNanos();
        String outcome;
        try {
            synchronized (attention) {
                while (!agent.equals(attended)
                        && !run.answerNow
                        && run.webAnswer == null
                        && !run.stopped
                        && System.nanoTime() < deadline) {
                    attention.wait(Math.max(1, Math.min(1000, (deadline - System.nanoTime()) / 1_000_000)));
                }
                outcome = run.webAnswer != null && !run.stopped
                        ? "answered"
                        : agent.equals(attended) || run.answerNow ? "asked" : run.stopped ? "stopped" : "timeout";
                run.asking = outcome.equals("asked");
                // Spec 120: a late answer from the browser is told what became of this question.
                run.lastAnswered = switch (outcome) {
                    case "answered" -> "browser: " + word(run.webAnswer);
                    case "asked" -> "terminal";
                    default -> outcome;
                };
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            outcome = "stopped";
        } finally {
            run.waiting = null;
            run.waitingOp = null;
        }
        bus.publish(
                new dev.jharness.events.Origin(agent, parentTurns.current()),
                "subagent.wait_ended",
                Json.object().put("outcome", outcome));
        if (outcome.equals("answered")) {
            Prompter.Answer a = run.webAnswer;
            run.webAnswer = null;
            dev.jharness.security.AnsweredBy.set("browser");
            return a;
        }
        if (!outcome.equals("asked")) {
            return Prompter.Answer.UNATTENDED;
        }
        try {
            return real.ask(op);
        } finally {
            run.asking = false;
            run.answerNow = false;
            CompletableFuture<Void> f = run.answered;
            run.answered = null;
            if (f != null) {
                f.complete(null);
            }
        }
    }

    /**
     * {@code /answer NAME} (spec 054): asks the subagent's held question now, on its own thread, through the real prompter,
     * and returns once it was answered. The user stays in the main chat.
     *
     * @return false if it holds no question
     */
    boolean answer(String name) {
        Run run = find(name);
        if (run.waiting == null || !run.running()) {
            return false;
        }
        CompletableFuture<Void> f = new CompletableFuture<>();
        run.answered = f;
        synchronized (attention) {
            run.answerNow = true;
            attention.notifyAll();
        }
        try {
            // Until it is answered, or the wait ended another way (a stop, the time limit) before the question was
            // asked.
            while (!f.isDone() && run.running() && (run.waiting != null || run.asking)) {
                try {
                    f.get(100, TimeUnit.MILLISECONDS);
                } catch (TimeoutException e) {
                    // Check again.
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (java.util.concurrent.ExecutionException e) {
            // Never completed exceptionally.
        }
        return true;
    }

    /**
     * Spec 099: the browser answers {@code name}'s held question, which takes the answer without the terminal. Spec 120
     * (D-154): the answer claims the question under the same lock the wait reads it with; only the first counts.
     *
     * @return null if it took the answer, else why not: answered already (by whom and how), asked in the terminal, or none
     */
    String answerWith(String name, Prompter.Answer a) {
        Run run = find(name);
        synchronized (attention) {
            String no = refusal(run, name);
            if (no != null) {
                return no;
            }
            run.webAnswer = a;
            attention.notifyAll();
        }
        return null;
    }

    /** Spec 120: why {@code name}'s held question can't take the browser's answer now, or null if it can. */
    String refusal(String name) {
        Run run = find(name);
        synchronized (attention) {
            return refusal(run, name);
        }
    }

    private static String refusal(Run run, String name) {
        if (run.webAnswer != null) {
            return "Already answered in the browser: " + word(run.webAnswer) + ".";
        }
        if (run.waiting != null && run.running() && (run.answerNow || run.asking)) {
            return name + "'s question is being asked in the terminal; answer it there.";
        }
        if (run.waiting == null || !run.running()) {
            String last = run.lastAnswered;
            if (last != null && last.startsWith("browser: ")) {
                return "Already answered in the browser: " + last.substring("browser: ".length()) + ".";
            }
            if ("terminal".equals(last)) {
                return "Already answered in the terminal.";
            }
            return name + " isn't waiting for an answer.";
        }
        return null;
    }

    private static String word(Prompter.Answer a) {
        return a == Prompter.Answer.ONCE ? "yes" : a == Prompter.Answer.ALWAYS ? "always" : "no";
    }

    /** Spec 099: the held questions in full, by subagent, oldest first. */
    java.util.SequencedMap<String, Operation> heldQuestions() {
        java.util.SequencedMap<String, Operation> m = new java.util.LinkedHashMap<>();
        runs.stream()
                .filter(r -> r.waiting != null
                        && r.running()
                        && !r.answerNow
                        && !r.asking
                        && r.webAnswer == null
                        && r.waitingOp != null)
                .forEach(r -> m.put(r.name, r.waitingOp));
        return m;
    }

    /** The background subagents holding a question for the user, oldest first (spec 054). */
    List<String> held() {
        return runs.stream()
                .filter(r -> r.waiting != null && r.running())
                .map(r -> r.name)
                .toList();
    }

    /** Called when a background subagent finishes, on its thread (spec 054): the TUI may start a main turn with its reply. */
    private volatile Runnable onFinished = () -> {};

    private final Object finishLock = new Object();

    void onFinished(Runnable r) {
        onFinished = r == null ? () -> {} : r;
    }

    /**
     * Whether a background subagent finished and its reply hasn't reached the main agent yet. One that was stopped
     * ({@code /stop}, {@code api.stopAgent}) doesn't count: it starts no turn, and its status comes with the next one.
     */
    boolean deliveryPending() {
        return runs.stream().anyMatch(r -> r.background && !r.running() && !r.collected && !r.stopped);
    }

    /**
     * Headless runs (spec 054): waits until a background subagent's reply is ready for the main agent (true), or until
     * none is running (false).
     */
    boolean awaitFinished() throws InterruptedException {
        synchronized (finishLock) {
            while (true) {
                if (deliveryPending()) {
                    return true;
                }
                if (running().isEmpty()) {
                    return false;
                }
                finishLock.wait(1000);
            }
        }
    }

    private final List<Run> runs = new CopyOnWriteArrayList<>();

    @Override
    public String spawn(ObjectNode req) throws Exception {
        return spawn(req, false);
    }

    /**
     * {@code /a-NAME TASK} (spec 072): the user starts a custom agent as a background subagent. Its reply goes to the user,
     * not the main agent; the per-turn limit is the model's and doesn't apply, the running limit does.
     *
     * @return the subagent's name
     */
    String startForUser(String agent, String task) throws Exception {
        ObjectNode req = Json.object().put("task", task).put("agent", agent).put("background", true);
        return Json.parse(spawn(req, true)).path("agent").asText();
    }

    /** Spec 072: the reply of a finished subagent, or null while it runs. */
    String reply(String name) {
        Run r = find(name);
        return r.running() ? null : r.reply;
    }

    private String spawn(ObjectNode req, boolean byUser) throws Exception {
        for (var it = req.fieldNames(); it.hasNext(); ) {
            String f = it.next();
            if (!FIELDS.contains(f)) {
                throw new IllegalArgumentException("spawnAgent does not take \"" + f
                        + "\" (takes: agent, background, maxSteps, mode, model, task)");
            }
        }
        String task = req.path("task").asText("").strip();
        if (task.isEmpty()) {
            throw new IllegalArgumentException("spawnAgent needs a \"task\"");
        }
        if (task.length() > MAX_TASK_CHARS) {
            throw new IllegalArgumentException("the task is longer than " + MAX_TASK_CHARS + " characters");
        }
        AgentDefinition def = null;
        JsonNode an = req.get("agent");
        if (an != null && !an.isNull()) {
            try {
                def = AgentDefinition.resolve(
                        home,
                        workspace,
                        trusted,
                        an.asText(),
                        new dev.jharness.security.DenyList(settings.files().deny()),
                        byUser);
            } catch (ConfigException e) {
                throw new IllegalArgumentException(e.getMessage());
            }
        }
        String model = null;
        JsonNode mn = req.get("model");
        if (mn != null && !mn.isNull()) {
            if (!mn.isTextual() || mn.asText().isBlank()) {
                throw new IllegalArgumentException("\"model\" must be a profile name from api.models()");
            }
            model = mn.asText();
            try {
                settings.models().resolve(model);
            } catch (ConfigException e) {
                throw new IllegalArgumentException(e.getMessage());
            }
        }
        JsonNode bg = req.get("background");
        if (bg != null && !bg.isNull() && !bg.isBoolean()) {
            throw new IllegalArgumentException("\"background\" must be true or false");
        }
        boolean background = bg != null && bg.asBoolean(false);
        AgentLoop parent = parentLoop;
        int limit = parent.maxSteps();
        int dflt = def != null && def.maxSteps() != null
                ? def.maxSteps()
                : settings.agent().subagentMaxSteps();
        int steps = Math.min(dflt, limit);
        JsonNode ms = req.get("maxSteps");
        if (ms != null && !ms.isNull()) {
            if (!ms.isInt() || ms.asInt() < 1 || ms.asInt() > limit) {
                throw new IllegalArgumentException(
                        "\"maxSteps\" must be a whole number from 1 to " + limit + " (this session's agent.maxSteps)");
            }
            steps = ms.asInt();
        }
        int running = settings.agent().subagentsRunning();
        if (background && runs.stream().filter(x -> x.background && x.running()).count() >= running) {
            throw new IllegalArgumentException(
                    running + " background subagents are running, the most at once (agent.subagentsRunning); "
                            + (byUser
                                    ? "start this one when one of them has finished"
                                    : "end your turn, and start this one when one of them has finished"));
        }
        int turn = parentTurns.current();
        int most = settings.agent().subagentsPerTurn();
        if (!byUser && perTurn.computeIfAbsent(turn, t -> new AtomicInteger()).incrementAndGet() > most) {
            throw new IllegalArgumentException(
                    "this turn already started " + most + " subagents, the most one turn may (agent.subagentsPerTurn)");
        }
        String name = "sub-" + started.incrementAndGet();
        TurnCounter turns = TurnCounter.following(name, parentTurns);
        ApiServices p = parentServices;
        PermissionGate gate = p.gate();
        if (def != null && def.tools() != null) {
            gate = new ToolsGate(gate, def.name(), def.tools());
        }
        // Spec 069: a mode from the request or the custom agent; the stricter of the two, and never looser than the
        // session.
        dev.jharness.security.PermissionMode modeLimit =
                def != null && def.mode() != null ? dev.jharness.security.PermissionMode.of(def.mode()) : null;
        JsonNode modeNode = req.get("mode");
        if (modeNode != null && !modeNode.isNull()) {
            if (!modeNode.isTextual() || !dev.jharness.config.PermissionSettings.MODES.contains(modeNode.asText())) {
                throw new IllegalArgumentException("\"mode\" is plan, ask, accept-edits or auto");
            }
            modeLimit = dev.jharness.security.PermissionMode.stricter(
                    modeLimit, dev.jharness.security.PermissionMode.of(modeNode.asText()));
        }
        if (modeLimit == dev.jharness.security.PermissionMode.PLAN) {
            gate = planGate(gate, def != null && def.plan() ? def.name() : name);
        }
        if (modeLimit != null && engine != null) {
            engine.limit(name, modeLimit);
        }
        if (background) {
            // Decisions run on the isolate's thread; marking it there makes any question UNATTENDED (AC-04).
            PermissionGate next = gate;
            gate = PermissionGate.around(
                    next,
                    op -> name.equals(attended)
                            ? next.decide(op)
                            : Unattended.run(name, holdQuestions ? this::await : null, () -> next.decide(op)));
        }
        // The gate is shared; mark whose decision this is, so the action reviewer sees the subagent's task (spec 038).
        PermissionGate marked = gate;
        gate = PermissionGate.around(marked, op -> dev.jharness.security.Caller.as(name, () -> marked.decide(op)));
        // Spec 180: subagents edit through the language servers too.
        ApiServices services = new ApiServices(
                p.files(),
                gate,
                bus,
                turns,
                p.search(),
                p.git(),
                p.checkpoints(),
                p.builds(),
                p.http(),
                null,
                p.hooks(),
                p.planning(),
                p.mcp(),
                p.code());
        ModelProvider provider = provider(model, def, turns, parent);
        // Spec 169: a provider built for this subagent (not the parent's, shared) is closed with it.
        boolean ownProvider =
                testProviders == null && (model != null || def != null && def.model() != null || profile != null);
        FunctionLibrary fl = functions;
        SkillLibrary sl = skills;
        // Spec 144: the instruction files of the profile it runs on, which may differ from the session's.
        String runsOn = model != null ? model : def != null && def.model() != null ? def.model() : profile;
        String system = SystemPrompt.build(context, instructions.apply(runsOn), userMd, def)
                + toolsText
                + (fl == null ? "" : fl.prompt())
                + (sl == null ? "" : sl.prompt())
                + NOTE;
        String modelId = provider.model() == null ? "" : provider.model();
        Run run = new Run(
                name,
                task,
                def == null ? "default" : def.name(),
                modelName(model, def, modelId),
                modelId,
                background,
                steps);
        run.wake = () -> {
            synchronized (attention) {
                attention.notifyAll();
            }
        };
        run.mode = modeLimit;
        run.listed = settings.models().instructions(runsOn);
        run.byUser = byUser;
        run.tools = def == null ? null : def.tools();
        run.turns = turns;
        run.ownProvider = ownProvider ? provider : null;
        // Spec 072: a run the user started is never delivered to the main agent; its reply is the user's.
        run.collected = byUser;
        runs.add(run);
        bus.publish(
                turns.get(),
                "subagent.started",
                Json.object()
                        .put("task", task.length() > 2000 ? task.substring(0, 2000) + "…" : task)
                        .put("customAgent", run.customAgent)
                        .put("model", run.model)
                        .put("modelId", run.modelId)
                        .put("maxSteps", steps)
                        .put("background", background)
                        .put("mode", modeOf(run))
                        .put("by", byUser ? "user" : "agent"));
        AgentDefinition d = def;
        if (!background) {
            run.collected = true;
            try {
                return execute(run, d, services, provider, system, turns, parent);
            } catch (RuntimeException e) {
                if (run.running()) {
                    finish(run, turns, new TurnResult("", "error", 0, String.valueOf(e.getMessage())));
                }
                throw e;
            }
        }
        Thread t = Thread.ofPlatform().name("jharness-" + name).daemon().unstarted(() -> {
            try {
                execute(run, d, services, provider, system, turns, parent);
            } catch (RuntimeException | Error e) {
                if (run.running()) {
                    finish(run, turns, new TurnResult("", "error", 0, String.valueOf(e.getMessage())));
                }
            }
        });
        t.start();
        return Json.write(Json.object().put("agent", name).put("status", "running"));
    }

    /** Runs the subagent's loop on this thread and records how it ended. */
    private String execute(
            Run run,
            AgentDefinition def,
            ApiServices services,
            ModelProvider provider,
            String system,
            TurnCounter turns,
            AgentLoop parent) {
        TurnResult r;
        AgentIsolate isolate = new IsolateManager(settings.sandbox(), bus, turns).create(run.name, "subagent");
        run.isolate = isolate;
        try {
            FunctionLibrary fl = functions;
            if (fl != null) {
                isolate.useFunctions(fl::sources);
            }
            if (def != null && def.helpers() != null) {
                isolate.useHelpers(def.helpers());
            }
            SkillLibrary sl = skills;
            if (sl != null) {
                isolate.useSkillHelpers(() -> sl.helpers(run.name));
            }
            AgentLoop loop =
                    new AgentLoop(provider, isolate, services, bus, turns, system, run.maxSteps, parent.resultChars());
            loop.useCompaction(settings.agent().autoCompact(), settings.agent().compactAt());
            // Spec 091: the user's changes to this subagent's todo list reach it with its next result, or its next
            // turn.
            if (services.planning() instanceof PlanState ps) {
                loop.useStepNotes(() -> ps.drainAgentNotes(run.name));
                loop.useNotes(() -> ps.drainAgentNotes(run.name));
            }
            if (services.hooks() instanceof AgentLoop.StopHook stop) {
                loop.useStopHook(stop);
            }
            // Spec 166: language-server diagnostics for the files this subagent changes, from the session's servers.
            loop.useStepFeedback(parent.stepFeedback());
            // Spec 214: the run's --max-cost covers its subagents' requests too.
            loop.useRequestGate(parent.requestGate());
            loop.useGitSteps(parent.gitSteps());
            // Spec 164: subagents run the checks only with checks.subagents; else main's cover their changes.
            Checks ck = parent.checks();
            if (ck != null && ck.settings().subagents()) {
                loop.useChecks(ck);
            }
            FolderInstructions ff = folderFiles;
            if (ff != null) {
                java.util.List<String> listed = run.listed;
                ff.register(run.name, () -> listed);
                loop.useFolderInstructions(ff);
            }
            run.loop = loop;
            if (run.stopped) {
                loop.cancel();
            }
            if (!run.background) {
                parent.child(loop);
            }
            try {
                r = loop.turn(run.task, x -> {});
            } finally {
                if (!run.background) {
                    parent.child(null);
                }
            }
        } catch (RuntimeException | Error e) {
            close(run);
            throw e;
        }
        String json = finish(run, turns, r);
        closeExtra();
        return json;
    }

    private String finish(Run run, TurnCounter turns, TurnResult r) {
        String stop = run.stopped ? "stopped" : r.stopReason();
        run.steps.set(r.steps());
        run.durationMs = (System.nanoTime() - run.t0) / 1_000_000;
        var done = Json.object().put("stopReason", stop).put("steps", r.steps()).put("durationMs", run.durationMs);
        if (r.error() != null) {
            done.put("error", r.error());
        }
        String reply = r.reply() == null ? "" : r.reply();
        int max = parentLoop.resultChars();
        if (reply.length() > max) {
            reply = "[" + (reply.length() - max) + " characters cut]\n" + reply.substring(reply.length() - max);
        }
        run.replyLine = firstLine(r.reply());
        run.current = null;
        run.reply = reply;
        run.error = r.error();
        run.endedAt = System.nanoTime();
        // Spec 072: the reply and status are set before the event, so a listener (the TUI) can read them.
        run.status = stop;
        bus.publish(turns.get(), "subagent.completed", done);
        ObjectNode out = Json.object()
                .put("agent", run.name)
                .put("status", stop)
                .put("reply", reply)
                .put("stopReason", stop)
                .put("steps", r.steps());
        if (r.error() != null) {
            out.put("error", r.error());
        }
        String json = Json.write(out);
        run.status = stop;
        run.done.complete(json);
        if (run.background) {
            synchronized (finishLock) {
                finishLock.notifyAll();
            }
            try {
                onFinished.run();
            } catch (RuntimeException e) {
                // The listener only nudges the TUI; the reply is delivered either way.
            }
        }
        return json;
    }

    /**
     * Security review of spec 128: a question the egress proxy asks for this subagent's connection. A background one's is held
     * like its other questions (or refused when no one can answer); a foreground one's is asked at once.
     */
    Prompter.Answer networkQuestion(String name, Operation op, Prompter real) {
        Run r = runs.stream().filter(x -> x.name.equals(name)).findFirst().orElse(null);
        if (r == null || !r.background || name.equals(attended)) {
            return real.ask(op);
        }
        return Unattended.run(
                name,
                holdQuestions ? this::await : null,
                () -> Unattended.guard(real).ask(op));
    }

    private Run find(String name) {
        for (Run r : runs) {
            if (r.name.equals(name)) {
                return r;
            }
        }
        throw new IllegalArgumentException("no subagent " + name + " in this session"
                + (runs.isEmpty()
                        ? ""
                        : " (known: "
                                + String.join(
                                        ", ", runs.stream().map(r -> r.name).toList()) + ")"));
    }

    @Override
    public String agents() {
        var list = Json.array();
        for (Info i : list()) {
            var row = list.addObject()
                    .put("agent", i.name())
                    .put("task", i.task())
                    .put("customAgent", i.customAgent())
                    .put("model", i.model())
                    .put("modelId", i.modelId())
                    .put("background", i.background())
                    .put("mode", i.mode())
                    .put("status", i.status())
                    .put("steps", i.steps())
                    .put("durationMs", i.durationMs());
            // Spec 080: whether api.messageAgent can continue it, and how much it already knows.
            boolean idle =
                    i.open() && !i.status().equals("running") && !i.status().equals("waiting");
            row.put("open", i.open()).put("idle", idle).put("by", i.byUser() ? "user" : "agent");
            if (idle && i.contextTokens() >= 0) {
                row.put("contextTokens", i.contextTokens());
            }
            // Spec 148: how long ago it went idle; the provider's prompt cache lasts about 5 minutes.
            if (idle && i.idleMs() >= 0) {
                row.put("idleMs", i.idleMs());
            }
        }
        return Json.write(list);
    }

    /**
     * {@code api.stopAgent}: stops a running subagent, as before; spec 148: closes an idle one, which frees its isolate.
     * The one the user talks to and one the user started stay; closing a closed one changes nothing.
     */
    @Override
    public String stopAgent(String name) throws Exception {
        Run run = find(name);
        if (run.running()) {
            stop(run);
            return Json.write(Json.object().put("agent", run.name).put("status", run.status));
        }
        if (run.byUser && run.open) {
            throw new IllegalArgumentException(name + " was started by the user (/a-NAME); leave it to them");
        }
        if (name.equals(attended) && run.open) {
            throw new IllegalArgumentException("the user is talking to " + name + " (/switch); leave it to them");
        }
        ObjectNode out =
                Json.object().put("agent", run.name).put("status", run.status).put("open", false);
        String said = close(run, "agent", "api.stopAgent");
        if (said != null) {
            out.put("message", said);
        }
        return Json.write(out);
    }

    /**
     * Spec 148: {@code /close NAME} and the browser's Close: closes an idle subagent the user isn't talking to.
     *
     * @return the line to show the user
     */
    String closeByUser(String name, String reason) {
        Run run = find(name);
        if (run.running()) {
            throw new IllegalArgumentException(name + " is running; /stop " + name + " stops it");
        }
        if (name.equals(attended) && run.open) {
            throw new IllegalArgumentException("you're talking to " + name + "; /switch main first");
        }
        String said = close(run, "user", reason);
        return said != null ? said : "Closed " + name + ".";
    }

    /** Spec 148: {@code /close idle}: closes every idle subagent but the one the user talks to; returns their names. */
    List<String> closeIdleByUser(String reason) {
        List<String> out = new ArrayList<>();
        for (Run r : List.copyOf(runs)) {
            try {
                if (r.open && !r.running() && !r.name.equals(attended) && close(r, "user", reason) == null) {
                    out.add(r.name);
                }
            } catch (IllegalArgumentException e) {
                // It started a follow-up meanwhile; it stays.
            }
        }
        return out;
    }

    /**
     * Closes an idle subagent: its isolate is freed, it stays listed with its status, and messageAgent refuses it.
     *
     * @return null once closed, or why nothing changed
     */
    private synchronized String close(Run run, String by, String reason) {
        if (run.running()) {
            throw new IllegalArgumentException(run.name + " is running");
        }
        if (!run.open) {
            return run.name + " was already closed";
        }
        close(run);
        TurnCounter t = run.turns;
        bus.publish(
                t != null ? t.get() : parentTurns.get(),
                "subagent.closed",
                Json.object().put("by", by).put("reason", reason));
        return null;
    }

    /** The session's subagents, oldest first. */
    List<Info> list() {
        List<Info> out = new ArrayList<>();
        for (Run r : runs) {
            AgentLoop l = r.loop;
            int tokens = -1;
            if (r.open && !r.running() && l != null) {
                try {
                    tokens = l.context().tokens();
                } catch (RuntimeException e) {
                    // Unknown.
                }
            }
            long ended = r.endedAt;
            out.add(new Info(
                    r.name,
                    r.task,
                    r.customAgent,
                    r.model,
                    r.modelId,
                    r.background,
                    r.waiting != null && r.running() ? "waiting" : r.status,
                    r.stepsSoFar(),
                    r.elapsedMs(),
                    r.open,
                    modeOf(r),
                    r.byUser,
                    tokens,
                    r.running() ? cardLine(r.waiting != null ? r.waiting : r.current, CARD_LINE) : "",
                    r.replyLine,
                    !r.running() && ended >= 0 ? (System.nanoTime() - ended) / 1_000_000 : -1));
        }
        return out;
    }

    static final String FROM_AGENT = "The agent that gave you your task has a follow-up for you. It says:\n\n";

    /** Spec 080: the {@code api} methods a subagent's custom agent allows, or null for all. */
    java.util.Set<String> tools(String name) {
        return find(name).tools;
    }

    /**
     * {@code api.messageAgent} (spec 080): a new turn in an open, idle subagent's own conversation. A foreground one runs
     * now and returns its reply, as {@link #spawn} does; a background one runs on its own thread and its reply is
     * delivered like any background reply. It continues the way it started.
     */
    @Override
    public String message(ObjectNode req) throws Exception {
        for (var it = req.fieldNames(); it.hasNext(); ) {
            String f = it.next();
            if (!f.equals("agent") && !f.equals("message")) {
                throw new IllegalArgumentException("messageAgent does not take \"" + f + "\" (takes: agent, message)");
            }
        }
        String name = req.path("agent").asText("").strip();
        String message = req.path("message").asText("").strip();
        if (name.isEmpty()) {
            throw new IllegalArgumentException("messageAgent needs an \"agent\", such as sub-2 from api.agents()");
        }
        if (message.isEmpty()) {
            throw new IllegalArgumentException("messageAgent needs a \"message\"");
        }
        if (message.length() > MAX_TASK_CHARS) {
            throw new IllegalArgumentException("the message is longer than " + MAX_TASK_CHARS + " characters");
        }
        Run run = find(name);
        if (run.byUser) {
            throw new IllegalArgumentException(name + " was started by the user (/a-NAME); its replies are theirs");
        }
        if (name.equals(attended)) {
            throw new IllegalArgumentException("the user is talking to " + name + " (/switch); leave it to them");
        }
        AgentLoop parent = parentLoop;
        synchronized (this) {
            if (!run.open || run.loop == null) {
                throw new IllegalArgumentException(name + " is closed (by stopAgent, the user, or when more than "
                        + MAX_OPEN + " finished subagents were open); spawn a new one");
            }
            if (run.running()) {
                throw new IllegalArgumentException(name + " is still running"
                        + (run.background ? "; end your turn: its reply starts a new turn of yours" : ""));
            }
            int most = settings.agent().subagentsRunning();
            if (run.background
                    && runs.stream().filter(x -> x.background && x.running()).count() >= most) {
                throw new IllegalArgumentException(
                        most + " background subagents are running, the most at once (agent.subagentsRunning); "
                                + "end your turn, and message " + name + " when one of them has finished");
            }
            int perTurnMost = settings.agent().subagentsPerTurn();
            if (perTurn.computeIfAbsent(parentTurns.current(), t -> new AtomicInteger())
                            .incrementAndGet()
                    > perTurnMost) {
                throw new IllegalArgumentException("this turn already started or continued " + perTurnMost
                        + " subagents, the most one turn may (agent.subagentsPerTurn)");
            }
            run.status = "running";
        }
        run.stopped = false;
        run.current = null;
        run.done = new CompletableFuture<>();
        run.t0 = System.nanoTime();
        run.durationMs = -1;
        run.collected = !run.background;
        int before = run.steps.get();
        TurnCounter turns = run.turns;
        bus.publish(
                turns.get(),
                "subagent.continued",
                Json.object()
                        .put("message", message.length() > 2000 ? message.substring(0, 2000) + "…" : message)
                        .put("background", run.background));
        java.util.concurrent.Callable<String> body = () -> {
            TurnResult r;
            try {
                AgentLoop loop = run.loop;
                loop.resume();
                if (!run.background) {
                    parent.child(loop);
                }
                try {
                    r = loop.turn(FROM_AGENT + message, x -> {});
                } finally {
                    if (!run.background) {
                        parent.child(null);
                    }
                }
            } catch (RuntimeException | Error e) {
                if (run.running()) {
                    finish(run, turns, new TurnResult("", "error", 0, String.valueOf(e.getMessage())));
                    run.steps.addAndGet(before);
                }
                throw e;
            }
            String json = finish(run, turns, r);
            run.steps.set(before + r.steps());
            closeExtra();
            return json;
        };
        if (!run.background) {
            return body.call();
        }
        Thread t = Thread.ofPlatform().name("jharness-" + name).daemon().unstarted(() -> {
            try {
                body.call();
            } catch (Exception | Error e) {
                // Recorded by finish above.
            }
        });
        t.start();
        return Json.write(Json.object().put("agent", name).put("status", "running"));
    }

    /**
     * The user's message to a subagent (spec 032): a new turn in its own conversation, on the caller's
     * thread. The subagent must be open and not running.
     */
    TurnResult talk(String name, String message, java.util.function.Consumer<String> onDelta) {
        Run run = find(name);
        synchronized (this) {
            if (!run.open || run.loop == null) {
                throw new IllegalArgumentException(name + " is closed; you can't talk to it any more");
            }
            if (run.running()) {
                throw new IllegalArgumentException(name + " is still running its turn");
            }
            run.status = "running";
        }
        run.stopped = false;
        run.current = null;
        // The user took the conversation over; the main agent isn't handed this reply.
        run.collected = true;
        AgentLoop loop = run.loop;
        loop.resume();
        TurnResult r;
        try {
            r = loop.turn(FROM_USER + message, onDelta);
        } finally {
            run.status = "done";
        }
        run.endedAt = System.nanoTime();
        run.status = r.stopReason();
        run.steps.addAndGet(r.steps());
        run.reply = r.reply() == null ? "" : r.reply();
        run.replyLine = firstLine(r.reply());
        run.current = null;
        return r;
    }

    /** Tests: a subagent's loop. */
    AgentLoop loop(String name) {
        return find(name).loop;
    }

    /** Esc while the user talks to a subagent: stops its current turn only. */
    void interrupt(String name) {
        for (Run r : runs) {
            AgentLoop l = r.loop;
            if (r.name.equals(name) && l != null) {
                l.interrupt();
            }
        }
    }

    /** The subagent the user switched to, or null for none; only its questions reach the user (spec 032). */
    void attend(String name) {
        attended = name;
        synchronized (attention) {
            attention.notifyAll();
        }
    }

    /** Tests (spec 148): whether the subagent's isolate is still kept. */
    boolean keepsIsolate(String name) {
        return find(name).isolate != null;
    }

    boolean isOpen(String name) {
        return runs.stream().anyMatch(r -> r.name.equals(name) && r.open && r.loop != null);
    }

    /** Closes the oldest idle subagents beyond {@link #MAX_OPEN}; the one the user is talking to stays. */
    private synchronized void closeExtra() {
        List<Run> idle = runs.stream()
                .filter(r -> r.open && !r.running() && !r.name.equals(attended))
                .toList();
        for (int i = 0; i < idle.size() - MAX_OPEN; i++) {
            close(idle.get(i), "host", "more than " + MAX_OPEN + " open");
        }
    }

    private static void close(Run run) {
        run.open = false;
        AgentIsolate i = run.isolate;
        run.isolate = null;
        if (i != null) {
            i.close();
        }
        ModelProvider own = run.ownProvider;
        run.ownProvider = null;
        if (own != null) {
            own.close();
        }
    }

    /** Session close: stops the running subagents, then closes every open one. */
    void closeAll() {
        stopAll();
        runs.forEach(SubagentRunner::close);
    }

    /** The background subagents still running. */
    List<String> running() {
        return runs.stream()
                .filter(r -> r.background && r.running())
                .map(r -> r.name)
                .toList();
    }

    /**
     * {@code /stop NAME}: stops one running subagent and waits up to {@link #STOP_WAIT_MS} for it to end.
     *
     * @return false if no running subagent has that name
     */
    boolean stop(String name) {
        for (Run r : runs) {
            if (r.name.equals(name) && r.running()) {
                stop(r);
                return true;
            }
        }
        return false;
    }

    /** {@code /stop all} and session close: stops every running subagent; returns their names. */
    List<String> stopAll() {
        List<Run> live = runs.stream().filter(Run::running).toList();
        live.forEach(Run::stop);
        live.forEach(this::await);
        return live.stream().map(r -> r.name).toList();
    }

    private void stop(Run run) {
        run.stop();
        await(run);
    }

    private void await(Run run) {
        try {
            run.done.get(STOP_WAIT_MS, TimeUnit.MILLISECONDS);
        } catch (TimeoutException | java.util.concurrent.ExecutionException e) {
            // It ends on its own once its current call returns.
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /**
     * Before each turn of the main agent: the replies of background subagents that finished since its last turn, once
     * each (spec 027 AC-05); empty when there are none. A finish can start that turn itself (spec 054).
     */
    String drainFinished() {
        List<Run> ready = runs.stream()
                .filter(r -> r.background && !r.running() && !r.collected)
                .toList();
        if (ready.isEmpty()) {
            return "";
        }
        StringBuilder b = new StringBuilder("[Background subagents that finished since your last turn]");
        var names = Json.array();
        for (Run r : ready) {
            r.collected = true;
            names.add(r.name);
            b.append("\n\n")
                    .append(r.name)
                    .append(" (")
                    .append(r.status)
                    .append(" after ")
                    .append(r.steps.get())
                    .append(" steps): ")
                    .append(r.reply);
            // Spec 163: a subagent that failed says why, so the main agent isn't left with an empty reply.
            if (r.error != null) {
                b.append(r.reply.isEmpty() ? "" : " ")
                        .append("[error: ")
                        .append(r.error)
                        .append(']');
            }
        }
        bus.publish(parentTurns.get(), "subagent.delivered", Json.object().set("agents", names));
        return b.toString();
    }

    @Override
    public String models() {
        ObjectNode out = Json.object();
        String current = profile != null ? profile : settings.models().defaultName();
        if (current == null) {
            out.putNull("current");
        } else {
            out.put("current", current);
        }
        var list = out.putArray("models");
        settings.models().all().values().forEach(p -> {
            ObjectNode m = list.addObject()
                    .put("name", p.name())
                    .put("provider", p.provider())
                    .put("model", p.model());
            if (p.notes() != null) {
                m.put("notes", p.notes());
            }
        });
        return Json.write(out);
    }

    /**
     * The profile name the subagent runs with, for its {@code subagent.started} event; a session opened without a profile
     * (a replay) names the model id its shared provider calls, as the header does (spec 140).
     */
    private String modelName(String model, AgentDefinition def, String modelId) {
        String n = model != null ? model : def != null && def.model() != null ? def.model() : profile;
        return n != null ? n : modelId.isEmpty() ? "session" : modelId;
    }

    /**
     * The request's model profile, else the custom agent's profile, else a new client for the session's profile, so the subagent's model
     * events carry its name; sessions opened without a profile (replays) share their provider.
     */
    private ModelProvider provider(String model, AgentDefinition def, TurnCounter turns, AgentLoop parent)
            throws ConfigException {
        var tp = testProviders;
        if (tp != null) {
            return tp.apply(turns);
        }
        String name = model != null ? model : def != null && def.model() != null ? def.model() : profile;
        if (name == null) {
            return parent.provider().forAgent(turns);
        }
        return ModelProviders.create(
                settings.models().resolve(name),
                bus,
                turns,
                secrets,
                null,
                bodies,
                dev.jharness.events.HostClock.SYSTEM,
                settings.offline());
    }

    /** {@code plan: true} on the subagent's custom agent: changes are refused, as in plan mode. */
    private static PermissionGate planGate(PermissionGate next, String agent) {
        return new PermissionGate() {
            @Override
            public Decision decide(Operation op) {
                return op.kind().changesState()
                        ? Decision.deny("agent " + agent + " runs in plan mode: " + op.summary())
                        : next.decide(op);
            }

            @Override
            public Decision precheck(Operation op) {
                return op.kind().changesState()
                        ? Decision.deny("agent " + agent + " runs in plan mode: " + op.summary())
                        : next.precheck(op);
            }
        };
    }
}
