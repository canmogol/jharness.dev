package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.PluginSettings;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.sandbox.AgentIsolate;
import dev.jharness.sandbox.ApiServices;
import dev.jharness.sandbox.IsolateManager;
import dev.jharness.sandbox.RunResult;
import dev.jharness.security.AnsweredBy;
import dev.jharness.security.Operation;
import dev.jharness.security.PermissionGate;
import dev.jharness.security.Prompter;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Runs the session's plugins (spec 128, D-167). Each plugin has one isolate with the {@code plugin} sandbox profile and a
 * fresh context per run, its own platform thread (so runs of one plugin never overlap, and a slow one delays nothing
 * else), a bounded queue of the events it named, and the state, display and actions its last run returned. A bus
 * subscriber only filters and queues, never blocks. The isolates' own {@code sandbox.*} events go to a private bus.
 */
final class PluginRunner implements AutoCloseable {

    static final int MAX_QUEUE = 1000;
    static final int MAX_BATCH = 200;
    static final int MAX_EVENT_BYTES = 16 * 1024;
    /** Calls kept per plugin for {@code /plugins} and the pane. */
    static final int RECENT_CALLS = 20;
    /** Refused questions after which a plugin's changes are refused without asking (P-09). */
    static final int MAX_REFUSED_QUESTIONS = 3;

    static final long DISPLAY_GAP_MS = 1000;

    /** One plugin's run: the entry point and its arguments as JSON text. */
    private record Work(String entry, String arg1, String arg2, int events) {}

    /** One loaded plugin and everything the host keeps for it. */
    final class P {
        final PluginLibrary.Plugin plugin;
        final boolean hasInit;
        final boolean hasEvents;
        final boolean hasAction;
        final TurnCounter turns;
        final ApiServices services;
        volatile AgentIsolate isolate;
        final Thread thread;
        /** Guards the queue, the pending work and the display; never held while publishing. */
        final Object lock = new Object();

        final Deque<ObjectNode> queue = new ArrayDeque<>();
        int dropped;
        final Deque<String> actions = new ArrayDeque<>();
        boolean pendingInit;
        long nextRunAt;
        volatile boolean on = true;
        /** Spec 175: a reload stopped it; its thread ends and its isolate closes. */
        volatile boolean stopped;

        volatile String status = "on";
        String state = "null";
        ObjectNode display = emptyDisplay();
        ArrayNode actionList = Json.array();
        String published;
        ObjectNode pendingDisplay;
        long displayDueAt;
        long lastDisplayAt;
        final java.util.concurrent.atomic.AtomicInteger runs = new java.util.concurrent.atomic.AtomicInteger();
        final java.util.concurrent.atomic.AtomicInteger allowed = new java.util.concurrent.atomic.AtomicInteger();
        final java.util.concurrent.atomic.AtomicInteger asked = new java.util.concurrent.atomic.AtomicInteger();
        final java.util.concurrent.atomic.AtomicInteger refused = new java.util.concurrent.atomic.AtomicInteger();
        final java.util.concurrent.atomic.AtomicInteger failuresInARow =
                new java.util.concurrent.atomic.AtomicInteger();
        final java.util.concurrent.atomic.AtomicInteger refusedQuestions =
                new java.util.concurrent.atomic.AtomicInteger();
        volatile String lastError;
        final Deque<ObjectNode> recent = new ArrayDeque<>();
        int callsThisRun;
        final Deque<Long> callTimes = new ArrayDeque<>();
        final Deque<Long> eventTimes = new ArrayDeque<>();
        final Map<String, Long> limitedAt = new LinkedHashMap<>();
        volatile boolean running;
        // A question held for the user, as a background subagent's (D-072).
        volatile Operation waitingOp;
        volatile Prompter.Answer webAnswer;
        volatile boolean answerNow;
        volatile boolean asking;
        volatile String lastAnswered;
        volatile CompletableFuture<Void> answered;

        P(
                PluginLibrary.Plugin plugin,
                boolean hasInit,
                boolean hasEvents,
                boolean hasAction,
                TurnCounter turns,
                ApiServices services,
                AgentIsolate isolate) {
            this.plugin = plugin;
            this.hasInit = hasInit;
            this.hasEvents = hasEvents;
            this.hasAction = hasAction;
            this.turns = turns;
            this.services = services;
            this.isolate = isolate;
            this.pendingInit = hasInit;
            this.thread = Thread.ofPlatform()
                    .name("jharness-plugin-" + plugin.name())
                    .daemon(true)
                    .unstarted(this::loop);
        }

        String name() {
            return plugin.name();
        }

        String agent() {
            return "plugin-" + plugin.name();
        }

        Origin origin() {
            return new Origin(agent(), parent.current());
        }

        void offer(ObjectNode ev) {
            synchronized (lock) {
                if (!on || !hasEvents) {
                    return;
                }
                if (queue.size() >= MAX_QUEUE) {
                    queue.removeFirst();
                    dropped++;
                }
                queue.addLast(ev);
                lock.notifyAll();
            }
        }

        private void loop() {
            while (!closed && !stopped) {
                Work w = null;
                ObjectNode show = null;
                synchronized (lock) {
                    try {
                        while (!closed && !stopped) {
                            long now = clock.millis();
                            if (pendingDisplay != null && now >= displayDueAt) {
                                show = pendingDisplay;
                                pendingDisplay = null;
                                lastDisplayAt = now;
                                break;
                            }
                            if (on && pendingInit) {
                                pendingInit = false;
                                w = new Work("init", null, null, 0);
                                break;
                            }
                            if (on && !actions.isEmpty()) {
                                w = new Work(
                                        "onAction",
                                        Json.write(Json.MAPPER.getNodeFactory().textNode(actions.removeFirst())),
                                        state,
                                        0);
                                break;
                            }
                            if (on && !queue.isEmpty() && now >= nextRunAt) {
                                ArrayNode batch = Json.array();
                                if (dropped > 0) {
                                    batch.addObject()
                                            .put("type", "plugins.dropped")
                                            .put("count", dropped);
                                    dropped = 0;
                                }
                                while (!queue.isEmpty() && batch.size() < MAX_BATCH) {
                                    batch.add(queue.removeFirst());
                                }
                                nextRunAt = now + settings().minInterval().toMillis();
                                w = new Work("onEvents", Json.write(batch), state, batch.size());
                                break;
                            }
                            long wait = 1000;
                            if (pendingDisplay != null) {
                                wait = Math.min(wait, displayDueAt - now);
                            }
                            if (on && !queue.isEmpty()) {
                                wait = Math.min(wait, nextRunAt - now);
                            }
                            clock.waitOn(lock, Math.max(1, wait) * 1_000_000L);
                        }
                        if (w != null) {
                            running = true;
                        }
                    } catch (InterruptedException e) {
                        return;
                    }
                }
                if (show != null) {
                    publishDisplay(this, show);
                }
                if (w != null) {
                    try {
                        run(this, w);
                    } catch (RuntimeException e) {
                        fail(this, w.entry(), "error", String.valueOf(e.getMessage()));
                    } finally {
                        synchronized (lock) {
                            running = false;
                            lock.notifyAll();
                        }
                    }
                }
            }
        }

        boolean idle() {
            synchronized (lock) {
                return !running
                        && pendingDisplay == null
                        && (!on || queue.isEmpty() && actions.isEmpty() && !pendingInit);
            }
        }
    }

    private final EventBus bus;
    private final TurnCounter parent;
    private final Settings settings;
    private final dev.jharness.security.PermissionEngine engine;
    private final boolean hold;
    private final String workspace;
    /** By name, in load order; replaced whole on a reload (spec 175), so readers never see it change under them. */
    private volatile Map<String, P> plugins = Map.of();

    private volatile Map<String, String> errors;
    /** Spec 175: what the plugins' calls go through, kept for a reload; set once by {@link #start}, read by reloads on other threads. */
    private volatile ApiServices base;

    private final Object attention = new Object();
    private volatile boolean closed;
    /** Tests: a shorter question wait than settings allow. */
    volatile Duration questionWait;
    /** Spec 183 (D-219): what the display gap and the runs' minimum interval read; the real clock but in tests. */
    private final dev.jharness.events.HostClock clock;

    private PluginRunner(
            EventBus bus,
            TurnCounter parent,
            Settings settings,
            dev.jharness.security.PermissionEngine engine,
            boolean hold,
            Path workspace,
            Map<String, String> errors,
            dev.jharness.events.HostClock clock) {
        this.clock = clock;
        this.bus = bus;
        this.parent = parent;
        this.settings = settings;
        this.engine = engine;
        this.hold = hold && settings.agent().backgroundQuestions().equals("wait");
        Path wsName = workspace.getFileName();
        this.workspace = wsName == null ? workspace.toString() : wsName.toString();
        this.errors = java.util.Collections.unmodifiableMap(new java.util.TreeMap<>(errors));
    }

    PluginSettings settings() {
        return settings.plugins();
    }

    /**
     * Loads and checks the plugins, publishes {@code plugins.loaded} and starts them.
     *
     * @param services the main agent's services: the gate, the hooks, planning and MCP the plugins' calls go through
     * @param interactive whether a person can answer a held question
     * @param clock what the display gap and the runs' minimum interval read (spec 183)
     */
    static PluginRunner start(
            Path home,
            Path workspace,
            boolean trusted,
            Settings settings,
            EventBus bus,
            TurnCounter parent,
            ApiServices services,
            dev.jharness.security.PermissionEngine engine,
            boolean interactive,
            dev.jharness.events.HostClock clock) {
        PluginLibrary.Loaded loaded =
                PluginLibrary.load(home, workspace, trusted, settings.plugins().disabled());
        PluginRunner r =
                new PluginRunner(bus, parent, settings, engine, interactive, workspace, loaded.errors(), clock);
        r.base = services;
        EventBus quiet = new EventBus(bus.session());
        Map<String, String> errors = new java.util.TreeMap<>(loaded.errors());
        Map<String, P> all = new LinkedHashMap<>();
        for (PluginLibrary.Plugin pl : loaded.plugins()) {
            P p = r.add(pl, services, quiet, errors);
            if (p != null) {
                all.put(pl.name(), p);
            }
        }
        r.plugins = java.util.Collections.unmodifiableMap(all);
        r.errors = java.util.Collections.unmodifiableMap(errors);
        var ev = Json.object();
        describe(ev.putArray("plugins"), all.values());
        var errs = ev.putObject("errors");
        r.errors.forEach(errs::put);
        bus.publish(parent.get(), "plugins.loaded", ev);
        bus.subscribe(r::onEvent);
        all.values().forEach(p -> p.thread.start());
        return r;
    }

    private static void describe(ArrayNode list, java.util.Collection<P> ps) {
        for (P p : ps) {
            var o = list.addObject()
                    .put("name", p.name())
                    .put("scope", p.plugin.scope())
                    .put("description", p.plugin.manifest().description());
            var es = o.putArray("events");
            p.plugin.manifest().events().forEach(es::add);
            var ts = o.putArray("tools");
            p.plugin.manifest().tools().forEach(ts::add);
            var fs = o.putArray("functions");
            if (p.hasInit) {
                fs.add("init");
            }
            if (p.hasEvents) {
                fs.add("onEvents");
            }
            if (p.hasAction) {
                fs.add("onAction");
            }
        }
    }

    // --- Reload (spec 175, D-211) ----------------------------------------------------------------

    /**
     * What differs between the plugin folders on disk and the plugins running: new folders, changed files, removed or broken
     * ones, and a project's folders while it is untrusted. Pure; reads nothing.
     *
     * @param running the plugins running now
     * @param disk the folders as {@link PluginLibrary#load} reads them now
     * @param untrusted the project's plugin folders when the project isn't trusted
     */
    static List<ExtensionChange> diff(
            java.util.Collection<PluginLibrary.Plugin> running, PluginLibrary.Loaded disk, List<String> untrusted) {
        List<ExtensionChange> out = new ArrayList<>();
        Map<String, PluginLibrary.Plugin> now = new LinkedHashMap<>();
        disk.plugins().forEach(pl -> now.put(pl.name(), pl));
        Map<String, PluginLibrary.Plugin> was = new LinkedHashMap<>();
        running.forEach(pl -> was.put(pl.name(), pl));
        for (PluginLibrary.Plugin pl : now.values()) {
            PluginLibrary.Plugin old = was.get(pl.name());
            if (old == null) {
                out.add(new ExtensionChange("plugins", pl.name(), pl.scope(), "added", ""));
            } else if (!old.sameFiles(pl)) {
                out.add(new ExtensionChange("plugins", pl.name(), pl.scope(), "changed", ""));
            }
        }
        java.util.Set<String> broken = new java.util.HashSet<>();
        disk.errors().forEach((shown, why) -> {
            String scope = shown.startsWith("~/") ? "user" : "project";
            String name = shown.substring(shown.indexOf("plugins/") + "plugins/".length(), shown.length() - 1);
            broken.add(name);
            out.add(new ExtensionChange("plugins", name, scope, "broken", why));
        });
        for (PluginLibrary.Plugin old : was.values()) {
            if (!now.containsKey(old.name()) && !broken.contains(old.name())) {
                out.add(new ExtensionChange("plugins", old.name(), old.scope(), "removed", ""));
            }
        }
        untrusted.forEach(n -> out.add(new ExtensionChange("plugins", n, "project", "untrusted", "")));
        return out;
    }

    /** The plugins running now, as their checked files. */
    private List<PluginLibrary.Plugin> runningFiles() {
        return plugins.values().stream().map(p -> p.plugin).toList();
    }

    /**
     * Spec 175: what {@code /plugins reload} would change, read from disk now; nothing starts. A folder that loaded but whose
     * {@code plugin.js} failed its check is named as broken with that error until its files change.
     */
    List<ExtensionChange> pending(Path home, Path workspace, boolean trusted) {
        PluginLibrary.Loaded disk =
                PluginLibrary.load(home, workspace, trusted, settings().disabled());
        List<ExtensionChange> out = new ArrayList<>();
        for (ExtensionChange c : diff(
                runningFiles(),
                disk,
                trusted ? List.of() : PluginLibrary.names(PluginLibrary.projectFolder(workspace)))) {
            String failed =
                    c.what().equals("added") ? failedRuns.get(PluginLibrary.Plugin.shown(c.scope(), c.name())) : null;
            PluginLibrary.Plugin pl = failed == null
                    ? null
                    : disk.plugins().stream()
                            .filter(x -> x.name().equals(c.name()))
                            .findFirst()
                            .orElse(null);
            String key = pl == null ? null : pl.json() + "\0" + pl.code();
            out.add(
                    failed != null && key.equals(failedFiles.get(pl.shown()))
                            ? new ExtensionChange("plugins", c.name(), c.scope(), "broken", failed)
                            : c);
        }
        return out;
    }

    /** Spec 175: the files of plugins whose {@code plugin.js} failed its check, by shown path, and the error. */
    private final Map<String, String> failedFiles = new java.util.concurrent.ConcurrentHashMap<>();

    private final Map<String, String> failedRuns = new java.util.concurrent.ConcurrentHashMap<>();

    /**
     * {@code /plugins reload} (spec 175, AC-01): reads both folders again under the same trust rule as at the start, starts new
     * plugins (their {@code init} runs), stops removed ones and restarts changed ones; a plugin whose files are the same keeps
     * running with its state. Publishes {@code plugins.unloaded} for each stopped one and then {@code plugins.reloaded}.
     *
     * @return what it did, in the order of {@link #diff}
     */
    synchronized List<ExtensionChange> reload(Path home, Path workspace, boolean trusted, String by) {
        if (closed) {
            return List.of();
        }
        PluginLibrary.Loaded disk =
                PluginLibrary.load(home, workspace, trusted, settings().disabled());
        List<String> untrusted = trusted ? List.of() : PluginLibrary.names(PluginLibrary.projectFolder(workspace));
        List<ExtensionChange> changes = diff(runningFiles(), disk, untrusted);
        Map<String, P> before = plugins;
        Map<String, String> errors = new java.util.TreeMap<>(disk.errors());
        Map<String, P> next = new LinkedHashMap<>();
        List<P> started = new ArrayList<>();
        List<ExtensionChange> done = new ArrayList<>();
        EventBus quiet = new EventBus(bus.session());
        // Stopped first, so a restarted plugin never runs twice at once.
        for (ExtensionChange c : changes) {
            P old = before.get(c.name());
            if (old != null && !c.what().equals("added") && !c.what().equals("untrusted")) {
                stop(
                        old,
                        c.what().equals("changed") ? "changed" : c.what().equals("broken") ? "broken" : "removed",
                        by);
            }
        }
        for (PluginLibrary.Plugin pl : disk.plugins()) {
            P old = before.get(pl.name());
            if (old != null && old.plugin.sameFiles(pl)) {
                next.put(pl.name(), old);
                continue;
            }
            P p = add(pl, base, quiet, errors);
            String what = old == null ? "added" : "changed";
            if (p == null) {
                failedFiles.put(pl.shown(), pl.json() + "\0" + pl.code());
                failedRuns.put(pl.shown(), errors.get(pl.shown()));
                done.add(new ExtensionChange("plugins", pl.name(), pl.scope(), "broken", errors.get(pl.shown())));
            } else {
                failedFiles.remove(pl.shown());
                failedRuns.remove(pl.shown());
                next.put(pl.name(), p);
                started.add(p);
                done.add(new ExtensionChange("plugins", pl.name(), pl.scope(), what, ""));
            }
        }
        for (ExtensionChange c : changes) {
            if (!c.what().equals("added") && !c.what().equals("changed")) {
                done.add(c);
            }
        }
        plugins = java.util.Collections.unmodifiableMap(next);
        this.errors = java.util.Collections.unmodifiableMap(errors);
        var ev = Json.object().put("by", by);
        describe(ev.putArray("plugins"), next.values());
        var errs = ev.putObject("errors");
        errors.forEach(errs::put);
        var cs = ev.putArray("changes");
        done.forEach(c -> cs.addObject()
                .put("name", c.name())
                .put("scope", c.scope())
                .put("what", c.what())
                .put("detail", c.detail()));
        bus.publish(parent.get(), "plugins.reloaded", ev);
        started.forEach(p -> p.thread.start());
        return done;
    }

    /** Stops one plugin for a reload: its thread ends, a held question is refused, its isolate closes. */
    private void stop(P p, String reason, String by) {
        synchronized (p.lock) {
            p.stopped = true;
            p.on = false;
            p.status = "off";
            p.queue.clear();
            p.actions.clear();
            p.lock.notifyAll();
        }
        synchronized (attention) {
            attention.notifyAll();
        }
        p.thread.interrupt();
        p.isolate.cancel();
        try {
            p.thread.join(2000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        p.isolate.close();
        bus.publish(
                p.origin(),
                "plugins.unloaded",
                Json.object().put("plugin", p.name()).put("reason", reason).put("by", by));
    }

    private P add(PluginLibrary.Plugin pl, ApiServices base, EventBus quiet, Map<String, String> errors) {
        String agent = "plugin-" + pl.name();
        TurnCounter tc = TurnCounter.following(agent, parent);
        P[] self = new P[1];
        PluginGate.Budget budget = new PluginGate.Budget() {
            @Override
            public String take(Operation op) {
                return self[0] == null
                        ? "plugin " + pl.name() + " makes no api calls while plugin.js loads"
                        : PluginRunner.this.take(self[0], op);
            }

            @Override
            public boolean silenced() {
                return self[0] != null && self[0].refusedQuestions.get() >= MAX_REFUSED_QUESTIONS;
            }

            @Override
            public boolean loading() {
                // Security review of spec 128: the load runs before the plugin has a call budget or a place to hold
                // questions.
                return self[0] == null;
            }
        };
        PermissionGate gate = new PluginGate(
                base.gate(),
                pl.name(),
                pl.manifest().tools(),
                () -> engine != null && engine.mode() == dev.jharness.security.PermissionMode.PLAN,
                budget,
                (a, op, real) -> await(self[0], op, real));
        ApiServices hs = new ApiServices(
                base.files(),
                gate,
                bus,
                tc,
                base.search(),
                base.git(),
                base.checkpoints(),
                base.builds(),
                base.http(),
                null,
                base.hooks(),
                base.planning(),
                base.mcp());
        AgentIsolate iso = new IsolateManager(settings.sandbox(), quiet, tc).create(agent, "plugin");
        try {
            RunResult probe = iso.run(pl.code() + "\n;[typeof init, typeof onEvents, typeof onAction].join(',')", hs);
            if (!probe.ok()) {
                throw new IllegalStateException(
                        "plugin.js doesn't run: " + (probe.error() != null ? probe.error() : probe.status()));
            }
            String[] t = probe.value().replace("\"", "").split(",");
            boolean init = t[0].equals("function");
            boolean events = t[1].equals("function");
            boolean action = t[2].equals("function");
            if (!events && !action) {
                throw new IllegalStateException("plugin.js defines neither onEvents nor onAction");
            }
            P p = new P(pl, init, events, action, tc, hs, iso);
            self[0] = p;
            return p;
        } catch (RuntimeException e) {
            iso.close();
            errors.put(pl.shown(), e.getMessage());
            failedFiles.put(pl.shown(), pl.json() + "\0" + pl.code());
            failedRuns.put(pl.shown(), String.valueOf(e.getMessage()));
            return null;
        }
    }

    // --- Events in -----------------------------------------------------------------------------

    private void onEvent(Event e) {
        if (closed) {
            return;
        }
        String type = e.type();
        if (e.agent().startsWith("plugin-")) {
            P p = plugins.get(e.agent().substring("plugin-".length()));
            if (p != null && type.equals("api.call")) {
                recordCall(p, e.body());
            }
            return;
        }
        if (type.startsWith("plugin.")
                || type.startsWith("plugins.")
                || type.equals("model.delta")
                || type.equals("model.thinking_delta")) {
            return;
        }
        ObjectNode json = null;
        for (P p : plugins.values()) {
            if (p.on && p.hasEvents && p.plugin.manifest().wants(type)) {
                if (json == null) {
                    json = cut(e.toJson());
                }
                p.offer(json.deepCopy());
            }
        }
    }

    /** An event of at most 16 KB as JSON: long strings are cut with {@code …} and the event marked {@code truncated}. */
    static ObjectNode cut(ObjectNode ev) {
        if (Json.write(ev).getBytes(java.nio.charset.StandardCharsets.UTF_8).length <= MAX_EVENT_BYTES) {
            return ev;
        }
        for (int max : new int[] {2000, 500, 100}) {
            shorten(ev, max);
            ev.put("truncated", true);
            if (Json.write(ev).getBytes(java.nio.charset.StandardCharsets.UTF_8).length <= MAX_EVENT_BYTES) {
                return ev;
            }
        }
        // Still too large (many fields): the envelope alone.
        ObjectNode small = Json.object();
        for (String f : List.of("id", "ts", "session", "agent", "turn", "source", "type")) {
            if (ev.has(f)) {
                small.set(f, ev.get(f));
            }
        }
        small.put("truncated", true);
        return small;
    }

    private static void shorten(JsonNode n, int max) {
        if (n instanceof ObjectNode o) {
            for (var e : List.copyOf(o.properties())) {
                if (e.getValue().isTextual() && e.getValue().asText().length() > max) {
                    o.put(e.getKey(), e.getValue().asText().substring(0, max) + "…");
                } else {
                    shorten(e.getValue(), max);
                }
            }
        } else if (n instanceof ArrayNode a) {
            for (int i = 0; i < a.size(); i++) {
                JsonNode c = a.get(i);
                if (c.isTextual() && c.asText().length() > max) {
                    a.set(i, Json.MAPPER.getNodeFactory().textNode(c.asText().substring(0, max) + "…"));
                } else {
                    shorten(c, max);
                }
            }
        }
    }

    private void recordCall(P p, JsonNode body) {
        String status = body.path("status").asText("");
        if (status.equals("ok")) {
            p.allowed.incrementAndGet();
        } else if (status.equals("denied") || status.equals("blocked")) {
            p.refused.incrementAndGet();
        }
        synchronized (p.recent) {
            p.recent.addLast(Json.object()
                    .put("api", body.path("api").asText(""))
                    .put("summary", PluginResult.clean(body.path("summary").asText("")))
                    .put("status", status));
            while (p.recent.size() > RECENT_CALLS) {
                p.recent.removeFirst();
            }
        }
    }

    // --- Runs ----------------------------------------------------------------------------------

    private ObjectNode contextFor(P p) {
        return Json.object()
                .put("name", p.name())
                .put("scope", p.plugin.scope())
                .put("session", bus.session())
                .put("workspace", workspace)
                .put("mode", engine == null ? "ask" : engine.mode().wire());
    }

    private void run(P p, Work w) {
        p.callsThisRun = 0;
        String args = switch (w.entry()) {
            case "init" -> "JSON.parse(" + quote(Json.write(contextFor(p))) + ")";
            case "onEvents" -> "JSON.parse(" + quote(w.arg1()) + "), JSON.parse(" + quote(w.arg2()) + ")";
            default -> "JSON.parse(" + quote(w.arg1()) + "), JSON.parse(" + quote(w.arg2()) + ")";
        };
        String js = p.plugin.code() + "\n;(function () { if (typeof " + w.entry()
                + " !== 'function') return 'null'; const r = " + w.entry() + "(" + args
                + "); return r === undefined || r === null ? 'null' : JSON.stringify(r); })()";
        AgentIsolate iso = p.isolate;
        if (iso.isDead()) {
            // The watchdog closed its engine (D-037): a new isolate, with the same rules.
            iso = new IsolateManager(settings.sandbox(), new EventBus(bus.session()), p.turns)
                    .create(p.agent(), "plugin");
            p.isolate = iso;
        }
        long t0 = System.nanoTime();
        RunResult r = iso.run(js, p.services);
        long ms = (System.nanoTime() - t0) / 1_000_000;
        p.runs.incrementAndGet();
        String outcome = "ok";
        if (!r.ok()) {
            outcome = "error";
            String why = r.error() != null ? r.error() : r.status() + (r.limit() != null ? " (" + r.limit() + ")" : "");
            ran(p, w, ms, outcome);
            fail(p, w.entry(), r.limit() != null || "timeout".equals(r.status()) ? "limit" : "error", why);
            return;
        }
        PluginResult res;
        try {
            // The value is the result's JSON.stringify text.
            res = r.value() == null ? PluginResult.NOTHING : PluginResult.parse(p.name(), r.value());
        } catch (IllegalArgumentException e) {
            ran(p, w, ms, "error");
            fail(p, w.entry(), "result", e.getMessage());
            return;
        }
        apply(p, res);
        p.failuresInARow.set(0);
        p.lastError = null;
        ran(p, w, ms, outcome);
    }

    private static String quote(String s) {
        return Json.write(Json.MAPPER.getNodeFactory().textNode(s));
    }

    private void ran(P p, Work w, long ms, String outcome) {
        bus.publish(
                p.origin(),
                "plugins.ran",
                Json.object()
                        .put("plugin", p.name())
                        .put("entry", w.entry())
                        .put("events", w.events())
                        .put("calls", p.callsThisRun)
                        .put("durationMs", ms)
                        .put("outcome", outcome));
    }

    private void apply(P p, PluginResult res) {
        ObjectNode toShow = null;
        synchronized (p.lock) {
            if (res.hasState()) {
                p.state = res.state() == null ? "null" : res.state();
            }
            if (res.hasDisplay()) {
                p.display = res.display() == null ? emptyDisplay() : res.display();
            }
            if (res.actions() != null) {
                p.actionList = res.actions();
            }
            ObjectNode d = displayEvent(p);
            String j = Json.write(d);
            if (!j.equals(p.published)) {
                p.published = j;
                long now = clock.millis();
                p.pendingDisplay = d;
                p.displayDueAt = Math.max(now, p.lastDisplayAt + DISPLAY_GAP_MS);
                if (p.displayDueAt <= now) {
                    toShow = d;
                    p.pendingDisplay = null;
                    p.lastDisplayAt = now;
                }
                p.lock.notifyAll();
            }
        }
        if (toShow != null) {
            publishDisplay(p, toShow);
        }
        for (String raw : res.emit()) {
            if (!within(p.eventTimes, settings().eventsPerMinute())) {
                limited(p, "eventsPerMinute");
                continue;
            }
            bus.publishPlugin(p.origin(), p.name(), raw);
        }
    }

    private static ObjectNode emptyDisplay() {
        ObjectNode d = Json.object().put("line", "").put("badge", "");
        d.putArray("rows");
        return d;
    }

    private static ObjectNode displayEvent(P p) {
        ObjectNode d = Json.object()
                .put("plugin", p.name())
                .put("line", p.display.path("line").asText(""))
                .put("badge", p.display.path("badge").asText(""));
        d.set("rows", p.display.path("rows").deepCopy());
        d.set("actions", p.actionList.deepCopy());
        return d;
    }

    private void publishDisplay(P p, ObjectNode d) {
        bus.publish(p.origin(), "plugins.display", d);
    }

    private void fail(P p, String entry, String reason, String error) {
        String e = error == null ? "" : error.length() > 2000 ? error.substring(0, 2000) + "…" : error;
        p.lastError = e;
        bus.publish(
                p.origin(),
                "plugins.failed",
                Json.object()
                        .put("plugin", p.name())
                        .put("entry", entry)
                        .put("reason", reason)
                        .put("error", e));
        p.failuresInARow.incrementAndGet();
        if (p.failuresInARow.get() >= settings().failuresToDisable() && p.on) {
            toggle(p, false, "host", p.failuresInARow.get() + " failed runs in a row: " + e);
            p.status = "failed";
        }
    }

    /** Spec 128: a limit counted for a plugin, within the last minute; true and counted when there is room. */
    private static boolean within(Deque<Long> times, int perMinute) {
        long now = System.currentTimeMillis();
        synchronized (times) {
            while (!times.isEmpty() && times.peekFirst() < now - 60_000) {
                times.removeFirst();
            }
            if (times.size() >= perMinute) {
                return false;
            }
            times.addLast(now);
            return true;
        }
    }

    private void limited(P p, String limit) {
        long now = System.currentTimeMillis();
        synchronized (p.limitedAt) {
            Long at = p.limitedAt.get(limit);
            if (at != null && at > now - 60_000) {
                return;
            }
            p.limitedAt.put(limit, now);
        }
        bus.publish(
                p.origin(),
                "plugins.limited",
                Json.object().put("plugin", p.name()).put("limit", limit));
    }

    /** The limits on one call (P-06): per run, per minute, and emitted events per minute. */
    private String take(P p, Operation op) {
        if (p.callsThisRun >= settings().apiCallsPerRun()) {
            limited(p, "apiCallsPerRun");
            return "plugin " + p.name() + " made its " + settings().apiCallsPerRun()
                    + " api calls for this run (plugins.apiCallsPerRun)";
        }
        if (!within(p.callTimes, settings().apiCallsPerMinute())) {
            limited(p, "apiCallsPerMinute");
            return "plugin " + p.name() + " made its " + settings().apiCallsPerMinute()
                    + " api calls for this minute (plugins.apiCallsPerMinute)";
        }
        if (op.api().equals("emit") && !within(p.eventTimes, settings().eventsPerMinute())) {
            limited(p, "eventsPerMinute");
            return "plugin " + p.name() + " emitted its " + settings().eventsPerMinute()
                    + " events for this minute (plugins.eventsPerMinute)";
        }
        p.callsThisRun++;
        return null;
    }

    // --- Questions (held as a background subagent's, D-072) -------------------------------------------

    private Prompter.Answer await(P p, Operation op, Prompter real) {
        if (p == null) {
            return Prompter.Answer.UNATTENDED;
        }
        p.asked.incrementAndGet();
        Prompter.Answer a = hold ? held(p, op, real) : Prompter.Answer.UNATTENDED;
        if (a != Prompter.Answer.ONCE && a != Prompter.Answer.ALWAYS) {
            p.refusedQuestions.incrementAndGet();
        }
        return a;
    }

    private Prompter.Answer held(P p, Operation op, Prompter real) {
        p.answerNow = false;
        p.webAnswer = null;
        p.lastAnswered = null;
        p.waitingOp = op;
        bus.publish(
                p.origin(),
                "subagent.waiting",
                Json.object().put("api", op.api()).put("summary", op.summary()));
        Duration limit = questionWait != null ? questionWait : settings.agent().backgroundQuestionWait();
        long deadline = System.nanoTime() + limit.toNanos();
        String outcome;
        try {
            synchronized (attention) {
                while (!p.answerNow && p.webAnswer == null && p.on && !closed && System.nanoTime() < deadline) {
                    attention.wait(Math.max(1, Math.min(1000, (deadline - System.nanoTime()) / 1_000_000)));
                }
                outcome = p.webAnswer != null && p.on
                        ? "answered"
                        : p.answerNow ? "asked" : !p.on || closed ? "stopped" : "timeout";
                p.asking = outcome.equals("asked");
                p.lastAnswered = switch (outcome) {
                    case "answered" -> "browser: " + word(p.webAnswer);
                    case "asked" -> "terminal";
                    default -> outcome;
                };
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            outcome = "stopped";
        } finally {
            p.waitingOp = null;
        }
        bus.publish(p.origin(), "subagent.wait_ended", Json.object().put("outcome", outcome));
        if (outcome.equals("answered")) {
            Prompter.Answer a = p.webAnswer;
            p.webAnswer = null;
            AnsweredBy.set("browser");
            return a;
        }
        if (!outcome.equals("asked")) {
            return Prompter.Answer.UNATTENDED;
        }
        try {
            return real.ask(op);
        } finally {
            p.asking = false;
            p.answerNow = false;
            CompletableFuture<Void> f = p.answered;
            p.answered = null;
            if (f != null) {
                f.complete(null);
            }
        }
    }

    private static String word(Prompter.Answer a) {
        return a == Prompter.Answer.ONCE ? "yes" : a == Prompter.Answer.ALWAYS ? "always" : "no";
    }

    /** The plugins holding a question, by agent name ({@code plugin-NAME}). */
    List<String> held() {
        return plugins.values().stream()
                .filter(p -> p.waitingOp != null && !p.answerNow && !p.asking && p.webAnswer == null)
                .map(P::agent)
                .toList();
    }

    java.util.SequencedMap<String, Operation> heldQuestions() {
        java.util.SequencedMap<String, Operation> m = new LinkedHashMap<>();
        for (P p : plugins.values()) {
            Operation op = p.waitingOp;
            if (op != null && !p.answerNow && !p.asking && p.webAnswer == null) {
                m.put(p.agent(), op);
            }
        }
        return m;
    }

    private P byAgent(String agent) {
        return agent != null && agent.startsWith("plugin-") ? plugins.get(agent.substring("plugin-".length())) : null;
    }

    boolean owns(String agent) {
        return byAgent(agent) != null;
    }

    /**
     * Security review of spec 128: a question the egress proxy asks for this plugin's connection. As its other questions: none
     * once it is off, in plan mode or silenced; else held, yes or no only, and a refusal counts.
     */
    Prompter.Answer networkQuestion(String agent, Operation op, Prompter real) {
        P p = byAgent(agent);
        if (p == null
                || !p.on
                || engine != null && engine.mode() == dev.jharness.security.PermissionMode.PLAN
                || p.refusedQuestions.get() >= MAX_REFUSED_QUESTIONS) {
            return Prompter.Answer.DENY;
        }
        var d = op.detail() == null ? Json.object() : op.detail().deepCopy();
        d.put("yesNoOnly", true);
        Operation asked = new Operation(op.api(), op.kind(), op.summary(), d);
        Prompter.Answer a = dev.jharness.security.Caller.as(agent, () -> await(p, asked, real));
        return a == Prompter.Answer.ALWAYS ? Prompter.Answer.ONCE : a;
    }

    /** {@code /answer plugin-NAME}: asks its held question now through the real prompter and returns once answered. */
    boolean answer(String agent) {
        P p = byAgent(agent);
        if (p == null || p.waitingOp == null) {
            return false;
        }
        CompletableFuture<Void> f = new CompletableFuture<>();
        p.answered = f;
        synchronized (attention) {
            p.answerNow = true;
            attention.notifyAll();
        }
        try {
            while (!f.isDone() && (p.waitingOp != null || p.asking)) {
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

    /** The browser's answer: null if it took it, else why not. "Always" is taken as yes: no rule is saved (P-13). */
    String answerWith(String agent, Prompter.Answer a) {
        P p = byAgent(agent);
        if (p == null) {
            return agent + " isn't waiting for an answer.";
        }
        synchronized (attention) {
            String no = refusal(p);
            if (no != null) {
                return no;
            }
            p.webAnswer = a == Prompter.Answer.ALWAYS ? Prompter.Answer.ONCE : a;
            attention.notifyAll();
        }
        return null;
    }

    String refusal(String agent) {
        P p = byAgent(agent);
        if (p == null) {
            return agent + " isn't waiting for an answer.";
        }
        synchronized (attention) {
            return refusal(p);
        }
    }

    private static String refusal(P p) {
        if (p.webAnswer != null) {
            return "Already answered in the browser: " + word(p.webAnswer) + ".";
        }
        if (p.waitingOp != null && (p.answerNow || p.asking)) {
            return p.agent() + "'s question is being asked in the terminal; answer it there.";
        }
        if (p.waitingOp == null) {
            String last = p.lastAnswered;
            if (last != null && last.startsWith("browser: ")) {
                return "Already answered in the browser: " + last.substring("browser: ".length()) + ".";
            }
            if ("terminal".equals(last)) {
                return "Already answered in the terminal.";
            }
            return p.agent() + " isn't waiting for an answer.";
        }
        return null;
    }

    // --- The user's side ----------------------------------------------------------------------

    /** What picking an action did: a {@code send} action's text for the input, or a {@code run} action queued. */
    record Picked(String kind, String text) {}

    /**
     * The user picks action {@code id} of plugin {@code name} (AC-08). A {@code send} action returns its text, which the
     * caller puts in the input; nothing is sent. A {@code run} action queues {@code onAction}.
     */
    Picked pick(String name, String id, String by) {
        P p = plugins.get(name);
        if (p == null) {
            throw new IllegalArgumentException("No plugin " + name + ".");
        }
        ObjectNode action = null;
        synchronized (p.lock) {
            for (JsonNode a : p.actionList) {
                if (a.path("id").asText().equals(id)) {
                    action = (ObjectNode) a.deepCopy();
                }
            }
        }
        if (action == null) {
            throw new IllegalArgumentException("Plugin " + name + " offers no action " + id + ".");
        }
        String kind = action.path("kind").asText("run");
        String outcome;
        Picked picked;
        if (!p.on) {
            outcome = "off";
            picked = null;
        } else if (kind.equals("send")) {
            outcome = "filled";
            picked = new Picked("send", action.path("send").asText());
        } else if (!p.hasAction) {
            outcome = "no onAction";
            picked = null;
        } else {
            synchronized (p.lock) {
                p.actions.addLast(id);
                p.lock.notifyAll();
            }
            outcome = "queued";
            picked = new Picked("run", "");
        }
        bus.publish(
                p.origin(),
                "plugins.action",
                Json.object()
                        .put("plugin", name)
                        .put("action", id)
                        .put("kind", kind)
                        .put("by", by)
                        .put("outcome", outcome));
        if (picked == null) {
            throw new IllegalStateException(
                    outcome.equals("off")
                            ? "Plugin " + name + " is off; /plugins on " + name + " turns it on."
                            : "Plugin " + name + " has no onAction.");
        }
        return picked;
    }

    /** {@code /plugins on|off NAME} (P-10). */
    void toggle(String name, boolean on, String by) {
        P p = plugins.get(name);
        if (p == null) {
            throw new IllegalArgumentException("No plugin " + name + ".");
        }
        toggle(p, on, by, on ? "turned on" : "turned off");
    }

    private void toggle(P p, boolean on, String by, String reason) {
        synchronized (p.lock) {
            p.on = on;
            p.status = on ? "on" : "off";
            if (on) {
                p.failuresInARow.set(0);
                p.refusedQuestions.set(0);
                p.pendingInit = p.hasInit;
            } else {
                p.queue.clear();
                p.actions.clear();
                p.dropped = 0;
                p.pendingInit = false;
            }
            p.lock.notifyAll();
        }
        synchronized (attention) {
            attention.notifyAll();
        }
        bus.publish(
                p.origin(),
                "plugins.toggled",
                Json.object()
                        .put("plugin", p.name())
                        .put("on", on)
                        .put("by", by)
                        .put("reason", reason));
    }

    /** One plugin, for {@code /plugins} and the browser. */
    record Info(
            String name,
            String scope,
            String description,
            String status,
            List<String> tools,
            List<String> events,
            int runs,
            int allowed,
            int asked,
            int refused,
            List<JsonNode> calls,
            String waiting,
            String line,
            List<JsonNode> rows,
            List<JsonNode> actions,
            String error) {}

    List<Info> list() {
        List<Info> out = new ArrayList<>();
        for (P p : plugins.values()) {
            List<JsonNode> calls;
            synchronized (p.recent) {
                calls = List.copyOf(p.recent);
            }
            List<JsonNode> rows = new ArrayList<>();
            List<JsonNode> acts = new ArrayList<>();
            String line;
            synchronized (p.lock) {
                p.display.path("rows").forEach(rows::add);
                p.actionList.forEach(acts::add);
                line = p.display.path("line").asText("");
            }
            Operation w = p.waitingOp;
            out.add(new Info(
                    p.name(),
                    p.plugin.scope(),
                    p.plugin.manifest().description(),
                    p.status,
                    List.copyOf(p.plugin.manifest().tools()),
                    p.plugin.manifest().events(),
                    p.runs.get(),
                    p.allowed.get(),
                    p.asked.get(),
                    p.refused.get(),
                    calls,
                    w == null ? null : w.api() + ": " + w.summary(),
                    line,
                    rows,
                    acts,
                    p.lastError));
        }
        return out;
    }

    Map<String, String> errors() {
        return Map.copyOf(errors);
    }

    /** Tests (spec 183): whether every plugin is idle now: nothing running, queued or waiting to be shown. */
    boolean idle() {
        return plugins.values().stream().allMatch(P::idle);
    }

    /** Tests (spec 183): the plugins' threads, to see when they wait on a simulated clock. */
    List<Thread> threads() {
        return plugins.values().stream().map(p -> p.thread).toList();
    }

    /** Tests: waits until every plugin has run what it was given and shown its display. */
    boolean awaitIdle(Duration max) throws InterruptedException {
        long end = System.nanoTime() + max.toNanos();
        while (System.nanoTime() < end) {
            if (plugins.values().stream().allMatch(P::idle)) {
                Thread.sleep(50);
                if (plugins.values().stream().allMatch(P::idle)) {
                    return true;
                }
            }
            Thread.sleep(20);
        }
        return false;
    }

    @Override
    public void close() {
        closed = true;
        synchronized (attention) {
            attention.notifyAll();
        }
        for (P p : plugins.values()) {
            synchronized (p.lock) {
                p.lock.notifyAll();
            }
            p.thread.interrupt();
            p.isolate.cancel();
        }
        for (P p : plugins.values()) {
            try {
                p.thread.join(2000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            p.isolate.close();
        }
    }
}
