package dev.jharness.agent;

import dev.jharness.config.ConfigException;
import dev.jharness.config.Environment;
import dev.jharness.config.ModelProfile;
import dev.jharness.config.ModelProfiles;
import dev.jharness.config.Secrets;
import dev.jharness.config.Settings;
import dev.jharness.events.BodyLog;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ModelProvider;
import dev.jharness.llm.ModelProviders;
import dev.jharness.net.EgressProxy;
import dev.jharness.net.NetworkRules;
import dev.jharness.net.Rule;
import dev.jharness.net.RulesFile;
import dev.jharness.net.http.HttpClients;
import dev.jharness.process.BuildOperations;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executable;
import dev.jharness.process.Executables;
import dev.jharness.process.GitOperations;
import dev.jharness.process.ProcessRunner;
import dev.jharness.process.Search;
import dev.jharness.process.ToolDefinitions;
import dev.jharness.sandbox.AgentIsolate;
import dev.jharness.sandbox.ApiServices;
import dev.jharness.sandbox.Checkpoints;
import dev.jharness.sandbox.IsolateManager;
import dev.jharness.sandbox.RunResult;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.LinkedFiles;
import dev.jharness.security.PermissionEngine;
import dev.jharness.security.PermissionGate;
import dev.jharness.security.PermissionMode;
import dev.jharness.security.ProjectRules;
import dev.jharness.security.Prompter;
import dev.jharness.security.Workspace;
import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;

/** Wires one session together: bus and log, workspace, tools, the main agent's isolate, provider and loop. */
public final class Session implements AutoCloseable {

    private final EventBus bus;
    private final SessionLog log;
    private final AgentIsolate isolate;
    private final AgentLoop loop;
    private final Workspace workspace;
    private final TurnCounter turns;
    private final Settings settings;
    private EgressProxy proxy;
    private SessionTemp temp;
    private volatile Secrets secrets;
    /** Spec 183: what the session's timed waits read; the real clock but in tests. */
    private volatile dev.jharness.events.HostClock clock = dev.jharness.events.HostClock.SYSTEM;
    /** Spec 206: the model body log, written only for profiles that log bodies. */
    private BodyLog bodies;
    /** The secrets the MCP servers were started with, which a reload starts new or changed servers with too. */
    private volatile java.util.function.Function<String, String> childSecrets = n -> null;

    private String profile;
    private AgentDefinition agent;
    private volatile ToolDefinitions tools;
    private HookRunner hooks;
    /** Spec 175: the MCP servers' settings as last started, and whether the project's tools may load. */
    private volatile dev.jharness.config.McpSettings mcpSettings = dev.jharness.config.McpSettings.defaults();
    /** The folders the session's MCP and language servers may write, which no tool reads back. */
    private volatile List<ToolDefinitions.Writes> serverWrites = List.of();

    private boolean projectTools;
    /** Spec 175: why no plugin loads in this session, or null when they may. */
    private String pluginsOff;
    /** Spec 128: the session's plugins; null when none may load. */
    private PluginRunner plugins;

    private volatile ApiServices services;
    private PlanState plans;
    private dev.jharness.mcp.McpServers mcp;
    private dev.jharness.lsp.LanguageServers lsp;
    private dev.jharness.net.review.DecisionReviewer reviewer;
    /** The local reviewer's model process (spec 075), or null. */
    private dev.jharness.process.ModelHelper modelHelper;
    /** Spec 111: runs whisper-cli for dictation; its events carry the agent name {@code dictation}, not the turn's. */
    private ProcessRunner dictationRunner;

    private Path childTmp;
    /** Why the local reviewer can't run (no weights, no helper), or null. */
    private String reviewerMissing;

    /**
     * Finds {@code jharness-model-helper} for a workspace (spec 075). Next to the running binary; tests point it at a
     * fake helper, since on the JVM the running program is {@code java}.
     */
    static volatile java.util.function.Function<Path, Optional<Executable>> modelHelperLocator =
            Executables::modelHelper;

    private volatile CommandRunner commands;
    /** Spec 079: the functions the model writes. */
    private FunctionLibrary functions;
    /** Spec 122: the skills. */
    private SkillLibrary skills;
    /** Spec 082: the session's read-only mounts. */
    private MountStore mounts;

    private SubagentRunner subagents;
    private Path home;
    private boolean trusted;
    private StartNotices startNotices;

    /** Keeps each {@code session.log_notice} until the screen takes them; later ones reach it as events. */
    private static final class StartNotices implements java.util.function.Consumer<dev.jharness.events.Event> {
        private List<String> kept = new java.util.ArrayList<>();

        @Override
        public synchronized void accept(dev.jharness.events.Event e) {
            if (kept != null && e.type().equals("session.log_notice")) {
                kept.add(e.body().path("notice").asText());
            }
        }

        synchronized List<String> take() {
            List<String> l = kept == null ? List.of() : List.copyOf(kept);
            kept = null;
            return l;
        }
    }

    /**
     * Subscribes a screen and returns the notices published while this session opened, for it to print. Every notice is
     * either in the list or goes to {@code screen}, never both.
     */
    public List<String> showOn(java.util.function.Consumer<dev.jharness.events.Event> screen) {
        return bus.subscribeAfter(startNotices::take, screen);
    }

    /** The notices published while this session opened, for whoever shows it to print; empty the second time. */
    public List<String> takeStartNotices() {
        return startNotices.take();
    }

    private volatile InstructionFiles.Loaded instructions;
    private PromptParts promptParts;
    private FilePolicy files;
    private PermissionEngine engine;
    private SessionState.Resume resumed;
    private String startMode;

    private Session(
            EventBus bus,
            SessionLog log,
            AgentIsolate isolate,
            AgentLoop loop,
            Workspace workspace,
            TurnCounter turns,
            Settings settings) {
        this.bus = bus;
        this.log = log;
        this.isolate = isolate;
        this.loop = loop;
        this.workspace = workspace;
        this.turns = turns;
        this.settings = settings;
    }

    /**
     * How the session decides permissions: the permission engine from settings with a prompter (the
     * normal case), or a fixed gate (tests).
     */
    public record Access(
            PermissionGate gate,
            Prompter prompter,
            boolean trusted,
            AgentDefinition agent,
            boolean projectTools,
            boolean interactive,
            SessionState.Resume resume,
            boolean plugins,
            dev.jharness.events.HostClock clock,
            Opening opening) {
        public Access(
                PermissionGate gate,
                Prompter prompter,
                boolean trusted,
                AgentDefinition agent,
                boolean projectTools,
                boolean interactive,
                SessionState.Resume resume,
                boolean plugins) {
            this(
                    gate,
                    prompter,
                    trusted,
                    agent,
                    projectTools,
                    interactive,
                    resume,
                    plugins,
                    dev.jharness.events.HostClock.SYSTEM,
                    new Opening());
        }

        public Access(
                PermissionGate gate,
                Prompter prompter,
                boolean trusted,
                AgentDefinition agent,
                boolean projectTools,
                boolean interactive,
                SessionState.Resume resume) {
            this(gate, prompter, trusted, agent, projectTools, interactive, resume, false);
        }

        public static Access prompter(Prompter p) {
            return new Access(null, p, false, null, true, false, null);
        }

        public static Access gate(PermissionGate g) {
            return new Access(g, null, false, null, true, false, null);
        }

        /** Spec 128: whether plugins load (the terminal UI, unless {@code --no-plugins}; never {@code -p}). */
        public Access plugins(boolean p) {
            return new Access(gate, prompter, trusted, agent, projectTools, interactive, resume, p, clock, opening);
        }

        /** Whether the project is trusted (D-011); recorded in {@code session.started}. */
        public Access trusted(boolean t) {
            return new Access(gate, prompter, t, agent, projectTools, interactive, resume, plugins, clock, opening);
        }

        /** The custom agent to run as (spec 025), or null for the built-in one. */
        public Access agent(AgentDefinition a) {
            return new Access(gate, prompter, trusted, a, projectTools, interactive, resume, plugins, clock, opening);
        }

        /** Whether a trusted project's own tools count; false when the user didn't confirm their changes (D-066). */
        public Access projectTools(boolean use) {
            return new Access(gate, prompter, trusted, agent, use, interactive, resume, plugins, clock, opening);
        }

        /** A person can switch to a subagent to answer a held question (the terminal UI, spec 033). */
        public Access interactive(boolean i) {
            return new Access(gate, prompter, trusted, agent, projectTools, i, resume, plugins, clock, opening);
        }

        /**
         * Spec 183 (D-219): the clock the session's timed waits read (the main model's retry back-off, the plugins' display
         * gap); {@link dev.jharness.events.HostClock#SYSTEM} but in tests, which pass a simulated one.
         */
        public Access clock(dev.jharness.events.HostClock c) {
            return new Access(gate, prompter, trusted, agent, projectTools, interactive, resume, plugins, c, opening);
        }

        /** Spec 228: what the opening makes is kept in {@code o}, through which another thread can break it off. */
        public Access opening(Opening o) {
            return new Access(gate, prompter, trusted, agent, projectTools, interactive, resume, plugins, clock, o);
        }

        /** Start from a saved session (spec 043): continue it, or fork a new one from it; null for a new session. */
        public Access resume(SessionState.Resume r) {
            return new Access(gate, prompter, trusted, agent, projectTools, interactive, r, plugins, clock, opening);
        }
    }

    /** Spec 183 (D-219): the clock the session's timed waits read, from {@link Access#clock}; the terminal UI's waiting line reads it too. */
    public dev.jharness.events.HostClock clock() {
        return clock;
    }

    /** Opens a session with the provider for {@code profileName} (null = the default profile). */
    public static Session open(Path home, Path workspace, Settings settings, String profileName, Access access)
            throws ConfigException, IOException {
        ModelProfile p = settings.models().resolve(profileName);
        Secrets secrets = Secrets.load(home, Environment::get);
        Session s = open(
                home,
                workspace,
                settings,
                access,
                (bus, turns, bodies) ->
                        ModelProviders.create(p, bus, turns, secrets, null, bodies, access.clock(), settings.offline()),
                p.name());
        s.secrets = secrets;
        s.profile = p.name();
        s.subagents.profile(p.name());
        return s;
    }

    /** Builds the provider once the bus exists; tests pass a replay provider. */
    public interface ProviderFactory {
        ModelProvider create(EventBus bus, TurnCounter turns) throws IOException;
    }

    public static Session open(
            Path home, Path workspacePath, Settings settings, Access access, ProviderFactory providers)
            throws IOException, ConfigException {
        return open(home, workspacePath, settings, access, (bus, turns, bodies) -> providers.create(bus, turns), null);
    }

    /** Spec 206: builds the provider with the session's body log, which it uses only when its profile logs bodies. */
    private interface LoggedProviderFactory {
        ModelProvider create(EventBus bus, TurnCounter turns, BodyLog bodies) throws IOException;
    }

    /** @param profileName the profile the session starts on, for its instruction files (spec 144); null for the top-level list */
    private static Session open(
            Path home,
            Path workspacePath,
            Settings settings,
            Access access,
            LoggedProviderFactory providers,
            String profileName)
            throws IOException, ConfigException {
        Opening opening = access.opening();
        try {
            opening.begin();
            Session s = build(home, workspacePath, settings, access, providers, profileName, opening);
            opening.finish();
            return s;
        } catch (IOException | ConfigException | RuntimeException | Error e) {
            boolean ended = opening.ended();
            opening.close();
            if (ended) {
                // Whatever the broken-off step made of it.
                Opening.Ended x = new Opening.Ended();
                x.addSuppressed(e);
                throw x;
            }
            throw e;
        }
    }

    private static Session build(
            Path home,
            Path workspacePath,
            Settings settings,
            Access access,
            LoggedProviderFactory providers,
            String profileName,
            Opening opening)
            throws IOException, ConfigException {
        Workspace ws = new Workspace(workspacePath);
        // Before anything starts, so a missing secret leaves nothing running (spec 017).
        Secrets loaded = Secrets.load(home, Environment::get);
        Map<String, String> tokens = gitTokens(settings, loaded);
        dev.jharness.net.forge.Forges forges = forges(settings);
        String reviewerKey = reviewerKey(settings, loaded);
        SessionState.Resume resume = access.resume();
        String id;
        if (resume != null && !resume.fork()) {
            // --resume goes on in the same session: its log, its id, its checkpoint folder (spec 043).
            id = resume.state().session();
        } else {
            id = EventBus.newSessionId();
            while (Files.exists(SessionLog.pathFor(home, ws.root(), id))) {
                id = EventBus.newSessionId();
            }
        }
        EventBus bus = new EventBus(id);
        SessionLog log = SessionLog.open(home, ws.root(), bus.session());
        opening.keep(log);
        bus.subscribe(log);
        // Notices published while the session opens, before a screen listens.
        StartNotices starting = new StartNotices();
        bus.subscribe(starting);
        TurnCounter turns = new TurnCounter("main");
        // Spec 163: a log that can't write (a full disk) says so on screen; published off the bus's thread, as the
        // notice
        // comes from inside a publish.
        log.onNotice(n -> Thread.ofVirtual()
                .name("jharness-log-notice")
                .start(() -> bus.publish(
                        turns.get(), "session.log_notice", Json.object().put("notice", n))));
        // Spec 206 (D-235): the model body log; its file is made only when a profile that logs sends a request.
        BodyLog bodies = BodyLog.open(home, ws.root(), bus.session());
        opening.keep(bodies);
        bodies.onNotice(n -> Thread.ofVirtual()
                .name("jharness-body-log-notice")
                .start(() -> bus.publish(
                        turns.get(), "session.log_notice", Json.object().put("notice", n))));
        bodies.secrets(tokens.values());
        if (reviewerKey != null) {
            bodies.secrets(List.of(reviewerKey));
        }
        EgressProxy proxy = startProxy(home, ws.root(), settings, access, bus, turns);
        opening.keep(() -> stopProxy(proxy));
        ModelProvider provider = providers.create(bus, turns, bodies);
        AgentDefinition agent = access.agent();
        dev.jharness.config.Themes.Resolved theme =
                dev.jharness.config.Themes.resolve(home, settings.ui().theme());
        var started = Json.object()
                .put("workspace", ws.root().toString())
                .put("provider", provider.provider())
                .put("model", provider.model())
                .put("trusted", access.trusted())
                .put("offline", settings.offline())
                .put("customAgent", agent == null ? "default" : agent.name())
                .put("theme", theme.theme().name());
        // Spec 205: the prompt cache's TTL for a Claude profile with the cache on.
        if (provider.cacheTtl() != null) {
            started.put("promptCacheTtl", provider.cacheTtl());
        }
        // Spec 206: where the bodies go, when the starting profile logs them.
        ModelProfile startProfile =
                profileName == null ? null : settings.models().all().get(profileName);
        if (startProfile != null && startProfile.logBodies()) {
            started.put("bodyLog", bodies.path().toString());
        }
        // Spec 121: the theme's colors, so the browser view can show a user's theme; checked #rrggbb values only.
        if (theme.theme().palette()) {
            started.set("themeColors", theme.theme().colorsJson());
        }
        if (agent != null) {
            started.put("agentSource", agent.source());
        }
        // Spec 137: the branch, for the status line and the browser view; git.branch says when it changes.
        GitHead.Head head = GitHead.read(ws.root());
        started.put("branch", head == null ? null : head.name()).put("detached", head != null && head.detached());
        bus.publish(turns.get(), "session.started", started);
        String links = access.trusted() ? dev.jharness.config.ProjectFolder.linkNotice(home, ws.root()) : null;
        if (links != null) {
            bus.publish(turns.get(), "session.log_notice", Json.object().put("notice", links));
        }
        // Spec 193: a secret a child gets that is too short to redact from its output is named, never shown.
        publishShortSecrets(bus, turns, shortSecrets(settings, loaded));
        // Spec 066: how much context the server loaded the model with, when the provider can ask.
        String contextNotice = provider.discoverContext();
        // <sessionDir>/tmp is the children's TMPDIR; <sessionDir>/net holds the proxy socket and Maven's settings
        // (D-049).
        SessionTemp temp = SessionTemp.create();
        opening.keep(temp);
        Path sessionDir = temp.dir();
        Path childTmp = Files.createDirectory(sessionDir.resolve("tmp"), OWNER_ONLY);
        Path netDir = Files.createDirectory(sessionDir.resolve("net"), OWNER_ONLY);
        // Spec 177: the deny list's workspace files are hidden from children too (F-02), as the wider home list is
        // (F-06).
        // Spec 197: on Linux a child's root holds the system's and its toolchain's folders, and these from the user's
        // settings.
        // What deny-listed links lead to: one list for the session's processes and its file policy.
        LinkedFiles linked = new LinkedFiles();
        ChildSandbox sandbox = ChildSandbox.detect(ChildSandbox.Policy.forSession(
                        ws.root(), childTmp, home, settings.files().deny())
                .withLinked(linked)
                .withReadable(settings.processes().readablePaths(home)));
        if (sandbox.available()) {
            var cred = proxy.credentials();
            Path sock = netDir.toRealPath().resolve("proxy.sock");
            if (sandbox.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP) {
                proxy.serveUnix(sock);
            }
            sandbox = sandbox.withProxy(
                            new ChildSandbox.ProxyRoute(
                                    proxy.address().getPort(),
                                    sock,
                                    cred.getUserName(),
                                    new String(cred.getPassword())),
                            ChildSandbox.selfBridgeCommand())
                    .withCallers(c -> new String(proxy.credentialsFor(c).getPassword()));
        }
        var os = Json.object()
                .put("mechanism", sandbox.mechanism().wire())
                .put("available", sandbox.available())
                .put("tmp", sandbox.policy().tmp().toString());
        if (!sandbox.available()) {
            os.put("reason", sandbox.reason());
        }
        bus.publish(turns.get(), "sandbox.os", os);
        // Spec 201: bubblewrap or the C library too old to bind by descriptor, said once at start.
        sandbox.descriptorBindNotice()
                .ifPresent(n -> bus.publish(
                        turns.get(), "session.log_notice", Json.object().put("notice", n)));
        ProcessRunner runner = new ProcessRunner(bus, turns, settings.timeouts().outputChars(), sandbox);
        opening.processes(runner);
        ProcessRunner dictationRunner = new ProcessRunner(
                bus,
                () -> new dev.jharness.events.Origin("dictation", 0),
                settings.timeouts().outputChars(),
                sandbox);
        Optional<Executable> git = Executables.resolve("git", ws.root());
        GitOperations gitOps = git.map(g -> new GitOperations(
                        runner,
                        g,
                        ws,
                        settings.timeouts().process(),
                        settings.timeouts().processMax(),
                        settings.offline(),
                        tokens,
                        List.of(),
                        settings.git().credentials(),
                        forges))
                .orElse(null);
        // Spec 060: before seeding, so a first start, which writes every shipped tool, reports nothing. Spec 149: it
        // also
        // replaces each unedited earlier shipped file with this version's.
        ToolDefinitions.Updates toolUpdates = ToolDefinitions.updates(home);
        ToolDefinitions.seed(home);
        ToolDefinitions tools = ToolDefinitions.load(
                home, ws.root(), access.trusted() && access.projectTools(), serverWrites(settings));
        var toolsEvent = Json.object();
        var names = toolsEvent.putArray("tools");
        tools.tools()
                .values()
                .forEach(d -> names.addObject()
                        .put("name", d.name())
                        .put("source", d.source().wire()));
        if (!tools.errors().isEmpty()) {
            var errs = toolsEvent.putObject("errors");
            tools.errors().forEach(errs::put);
        }
        toolsEvent.put("projectTools", access.trusted() && access.projectTools());
        bus.publish(turns.get(), "tools.loaded", toolsEvent);
        BuildOperations builds = new BuildOperations(
                runner,
                ws,
                settings.timeouts(),
                access.trusted(),
                tools,
                BuildOperations.findOnPath(tools, ws.root()),
                home,
                Environment.get("JAVA_HOME"),
                settings.offline());
        builds.useProcessLimits(settings.processes().max(), settings.processes().outputChars());
        List<Path> mounts = new java.util.ArrayList<>();
        for (Path m : new java.util.LinkedHashSet<>(settings.files().mounts())) {
            String tooWide = MountStore.tooWide(m, home);
            if (tooWide == null) {
                mounts.add(m);
            } else {
                bus.publish(
                        turns.get(),
                        "session.log_notice",
                        Json.object()
                                .put(
                                        "notice",
                                        "files.mounts in the settings has a folder that isn't mounted: " + tooWide));
            }
        }
        // Spec 212 (D-248): the session's home too, so its .jharness is out of reach as the user's is.
        FilePolicy files = new FilePolicy(ws, mounts, settings.files().deny(), home, linked);
        builds.useDenyList(files.denyList());
        Search search = Search.create(
                ws, runner, settings.timeouts(), files.denyList(), files::mounts, files::hiddenPlaces, files::hidden);
        // Spec 069: a custom agent's mode only makes the session stricter.
        PermissionMode mode = PermissionMode.of(settings.permissions().mode());
        if (agent != null && agent.mode() != null) {
            mode = PermissionMode.stricter(mode, PermissionMode.of(agent.mode()));
        }
        PermissionEngine engine = access.gate() != null
                ? null
                : new PermissionEngine(
                        mode,
                        ProjectRules.load(home, ws.root()),
                        dev.jharness.security.Unattended.guard(access.prompter()),
                        bus,
                        turns);
        PermissionGate gate = access.gate() != null ? access.gate() : engine;
        dev.jharness.net.review.DecisionReviewer reviewer = null;
        dev.jharness.process.ModelHelper modelHelper = null;
        String reviewerMissing = null;
        if (engine != null && settings.reviewer().enabled()) {
            var rs = settings.reviewer();
            Path rootName = ws.root().getFileName();
            String wsName = rootName == null ? ws.root().toString() : rootName.toString();
            if (rs.local()) {
                // Spec 075: Laya in jharness-model-helper, loaded in the background so the load overlaps the start.
                var store = new dev.jharness.net.models.ModelStore(dev.jharness.net.models.ModelStore.folder(home));
                var laya = dev.jharness.net.models.LocalModels.LAYA;
                Optional<Executable> helperExe = modelHelperLocator.apply(ws.root());
                if (!store.present(laya)) {
                    reviewerMissing = "Laya is not downloaded (run jharness models pull laya)";
                } else if (helperExe.isEmpty()) {
                    reviewerMissing = Executables.MODEL_HELPER
                            + " is not installed next to jharness (reinstall JHarness, or build it and copy it there: see the README)";
                } else {
                    modelHelper = dev.jharness.process.ModelHelper.of(
                            runner,
                            helperExe.get(),
                            store.path(laya),
                            dev.jharness.net.models.ModelStore.kernelCache(home),
                            store.folder(),
                            bus,
                            turns);
                }
                dev.jharness.process.ModelHelper h = modelHelper;
                String missing = reviewerMissing;
                reviewer = new dev.jharness.net.review.LocalReviewer(
                        rs,
                        new dev.jharness.net.review.LocalReviewer.Link() {
                            @Override
                            public String ask(String line, java.time.Duration timeout) throws IOException {
                                return ask(line, timeout, w -> {});
                            }

                            @Override
                            public String ask(
                                    String line, java.time.Duration timeout, java.util.function.LongConsumer waitedMs)
                                    throws IOException {
                                if (h == null) {
                                    throw new IOException(missing);
                                }
                                return h.ask(line, timeout, waitedMs);
                            }

                            @Override
                            public int requestChars() {
                                // Spec 153: the request text that fits about 3 s here, from the helper's calibration.
                                return h == null || h.budget().fixedMs() < 0
                                        ? -1
                                        : h.budget().chars();
                            }
                        },
                        bus,
                        turns,
                        wsName);
            } else {
                // Spec 206: the reviewer has no profile, so only --log-model-bodies logs its exchanges.
                reviewer = new dev.jharness.net.review.SystemOneReviewer(rs, reviewerKey, bus, turns, wsName)
                        .bodies(settings.models().allBodiesLogged() ? bodies : null);
            }
            engine.useReviewer(reviewer);
            var ready = Json.object()
                    .put("url", rs.url())
                    .put("model", rs.model())
                    .put("askBelow", rs.askBelow())
                    .put("denyBelow", rs.denyBelow())
                    .put("timeoutMs", rs.timeout().toMillis())
                    .put("onError", rs.onError())
                    .put("checks", rs.checks());
            var byKind = ready.putObject("askBelowByKind");
            rs.sortedAskBelowByKind().forEach(byKind::put);
            if (rs.local()) {
                ready.put("missing", reviewerMissing);
            }
            bus.publish(turns.get(), "reviewer.ready", ready);
            if (modelHelper != null) {
                modelHelper.start();
            }
        }
        PlanState plans = new PlanState(bus, engine, access.prompter(), agent != null && agent.mode() != null);
        Checkpoints checkpoints =
                new Checkpoints(Checkpoints.rootFor(home, ws.root(), bus.session()), ws.root(), bus, turns);
        // Spec 057: other sessions' saved files for /undo go after files.checkpointDays.
        int keepDays = settings.files().checkpointDays();
        Checkpoints.Pruned pruned =
                Checkpoints.prune(home, ws.root(), bus.session(), keepDays, java.time.Instant.now());
        if (pruned.sessions() > 0) {
            bus.publish(
                    turns.get(),
                    "checkpoints.pruned",
                    Json.object()
                            .put("sessions", pruned.sessions())
                            .put("bytes", pruned.bytes())
                            .put("days", keepDays));
        }
        var http = new dev.jharness.net.http.HttpOperations(bus, turns, settings.http(), settings.timeouts());
        if (agent != null && agent.tools() != null) {
            gate = new ToolsGate(gate, agent.name(), agent.tools());
        }
        SubagentRunner subagents = new SubagentRunner(home, ws.root(), access.trusted(), settings, loaded, bus, turns);
        // Spec 175: always there, with no server when none is set up, so /extensions reload can start one added later.
        dev.jharness.mcp.McpServers mcp =
                dev.jharness.mcp.McpServers.start(settings.mcp(), runner, ws.root(), home, loaded::apply, bus, turns);
        ApiServices base = new ApiServices(
                files, gate, bus, turns, search, gitOps, checkpoints, builds, http, null, null, null, mcp);
        HookRunner hooks = HookRunner.load(home, ws.root(), access.trusted(), settings, bus, turns, base);
        // Spec 166 (D-202): language servers check the files the agents change; they start only in a trusted project.
        dev.jharness.lsp.LanguageServers lsp = new dev.jharness.lsp.LanguageServers(
                settings.languageServers(),
                runner,
                ws.root(),
                home,
                access.trusted(),
                bus,
                turns,
                files::readsPlain,
                files::hidden);
        // Spec 180 (D-229): and api.code edits through them, for the main agent and its subagents.
        ApiServices services = new ApiServices(
                files,
                gate,
                bus,
                turns,
                search,
                gitOps,
                checkpoints,
                builds,
                http,
                subagents,
                hooks.any() ? hooks : null,
                plans,
                mcp,
                lsp.code());
        AgentIsolate isolate = new IsolateManager(settings.sandbox(), bus, turns).create("main", "main");
        opening.keep(isolate);
        // Spec 079: the saved functions, in every block of every agent as fn.
        FunctionLibrary functions = new FunctionLibrary(home, ws.root(), access.trusted(), files.denyList());
        isolate.useFunctions(functions::sources);
        subagents.useFunctions(functions);
        // Spec 122: skills; the prompt lists their names, api.skill loads one and its helpers.
        SkillLibrary skills = new SkillLibrary(home, ws.root(), access.trusted(), files.denyList(), bus, turns);
        isolate.useSkillHelpers(() -> skills.helpers("main"));
        subagents.useSkills(skills);
        RunResult ctx = isolate.run("api.readContext()", services);
        String contextJson = ctx.ok() ? ctx.value() : null;
        // Spec 144 (D-179): the profile's instruction files (AGENTS.md unless set), then JHARNESS.md; the user's own
        // file last.
        InstructionFiles.Loaded instructions =
                InstructionFiles.read(files, settings.models().instructions(profileName));
        bus.publish(
                turns.get(),
                "instructions.loaded",
                instructionsEvent(instructions).put("profile", profileName));
        String userMd = SystemPrompt.readMemory(home.resolve(".jharness").resolve("JHARNESS.md"));
        String toolsText = toolsText(builds, mcp);
        String promptTail = toolsText + functions.prompt() + skills.prompt();
        String system = SystemPrompt.build(contextJson, instructions.files(), userMd, agent) + promptTail;
        if (agent != null && agent.helpers() != null) {
            isolate.useHelpers(agent.helpers());
        }
        AgentLoop loop = new AgentLoop(
                provider,
                isolate,
                services,
                bus,
                turns,
                system,
                agent != null && agent.maxSteps() != null
                        ? agent.maxSteps()
                        : settings.agent().maxSteps(),
                settings.timeouts().outputChars());
        loop.useCheckpoints(checkpoints);
        // Spec 171: a stopped or failed main turn says where it stood.
        loop.trackStops();
        loop.useCompaction(settings.agent().autoCompact(), settings.agent().compactAt());
        // Spec 165 (D-201): instruction files of the subfolders each agent works in, with the step's result.
        FolderInstructions folderFiles = new FolderInstructions(files, settings.folderInstructions());
        Session[] self = new Session[1];
        if (folderFiles.enabled()) {
            bus.subscribe(folderFiles::onEvent);
            List<String> startList = instructions.listed();
            folderFiles.register(
                    turns.agent(),
                    () -> self[0] == null ? startList : self[0].instructions().listed());
            loop.useFolderInstructions(folderFiles);
            subagents.useFolderInstructions(folderFiles);
        }
        if (hooks.any()) {
            loop.useStopHook(hooks);
        }
        // Spec 164: checks after edits and before done; an untrusted project's never reach these settings (D-043).
        Checks checks = settings.checks().any() ? new Checks(settings.checks(), bus, turns) : null;
        loop.useChecks(checks);
        loop.useStepFeedback(new AgentLoop.StepFeedback() {
            @Override
            public void beginStep(String agent) {
                lsp.beginStep(agent);
            }

            @Override
            public String afterStep(dev.jharness.events.Origin who, int step, java.util.function.BooleanSupplier stop) {
                return lsp.afterStep(who, step, stop);
            }
        });
        subagents.bind(
                services,
                loop,
                contextJson,
                p -> InstructionFiles.read(files, settings.models().instructions(p))
                        .files(),
                userMd,
                toolsText);
        loop.useNotes(() -> {
            String plan = plans.note();
            String done = subagents.drainFinished();
            String user = plans.drainAgentNotes("main");
            return String.join(
                    "\n\n",
                    java.util.stream.Stream.of(plan, done, user)
                            .filter(x -> !x.isEmpty())
                            .toList());
        });
        loop.useStepNotes(() -> plans.drainAgentNotes("main"));
        // Spec 092: the agent that started a background process is told when it ends by itself.
        builds.onProcessExit(p -> plans.addAgentNote(
                p.agent(),
                "[Background process " + p.id() + " (" + p.summary() + ") ended by itself with exit code "
                        + p.process().exitCode() + "; api.processOutput({id: \"" + p.id() + "\"}) shows its output.]"));
        subagents.holdQuestions(access.interactive());
        if (resume != null) {
            SessionState st = resume.state();
            loop.restore(new AgentLoop.Snapshot(st.conversation(), st.turn(), st.compactedThrough(), st.firstPrompt()));
            bus.publish(
                    turns.get(),
                    "session.resumed",
                    Json.object()
                            .put("from", st.session())
                            .put("fork", resume.fork())
                            .put("turns", st.turn())
                            .put("messages", st.conversation().size())
                            .put("savedProfile", st.profile())
                            .put("savedModel", st.model()));
        }
        Session s = new Session(bus, log, isolate, loop, ws, turns, settings);
        s.clock = access.clock();
        s.bodies = bodies;
        s.instructions = instructions;
        s.folderFiles = folderFiles;
        self[0] = s;
        s.head = head;
        s.toolUpdates = toolUpdates;
        s.buildOps = builds;
        s.contextNotice = contextNotice;
        if (!toolUpdates.isEmpty()) {
            var ev = Json.object();
            var missing = ev.putArray("missing");
            toolUpdates.missing().forEach(missing::add);
            var differ = ev.putArray("differ");
            toolUpdates.differ().forEach(differ::add);
            // Spec 149: unedited shipped files replaced with this version's.
            var updated = ev.putArray("updated");
            toolUpdates.updated().forEach(updated::add);
            bus.publish(turns.get(), "tools.updates", ev);
        }
        String forkedFrom = resume == null
                ? null
                : resume.fork() ? resume.state().session() : resume.state().forkedFrom();
        loop.useStateSink(snap -> {
            try {
                new SessionState(
                                bus.session(),
                                ws.root().toString(),
                                s.profile,
                                loop.provider().model(),
                                snap.turn(),
                                snap.conversation(),
                                snap.compactedThrough(),
                                forkedFrom,
                                java.time.Instant.now().toString(),
                                snap.firstPrompt())
                        .save(home, ws.root());
            } catch (IOException e) {
                throw new java.io.UncheckedIOException(e);
            }
        });
        if (resume != null && resume.fork()) {
            // A fork has its own state file from the start, so it can be resumed before its first turn ends.
            loop.saveState();
        }
        s.agent = agent;
        s.instructions = instructions;
        s.promptParts = new PromptParts(contextJson, userMd, promptTail);
        s.tools = tools;
        s.hooks = hooks;
        s.services = services;
        s.plans = plans;
        s.mcp = mcp;
        s.lsp = lsp;
        s.reviewer = reviewer;
        s.modelHelper = modelHelper;
        s.dictationRunner = dictationRunner;
        s.childTmp = childTmp;
        s.reviewerMissing = reviewerMissing;
        s.subagents = subagents;
        subagents.bodies(bodies);
        s.home = home;
        s.theme = theme;
        s.trusted = access.trusted();
        s.startNotices = starting;
        s.files = files;
        s.engine = engine;
        s.resumed = resume;
        s.startMode = mode.wire();
        subagents.useEngine(engine);
        s.mcpSettings = settings.mcp();
        s.serverWrites = serverWrites(settings);
        s.childSecrets = loaded::apply;
        s.projectTools = access.trusted() && access.projectTools();
        s.pluginsOff = !access.plugins()
                ? "plugins are off for this session (--no-plugins, or a -p run)"
                : !settings.plugins().enabled()
                        ? "plugins are off in settings (\"plugins\": {\"enabled\": false})"
                        : null;
        if (access.plugins() && settings.plugins().enabled()) {
            // Spec 128 (D-167): plugins' calls go through the session's own gate (not a custom agent's narrowing), the
            // hooks,
            // planning and MCP; each plugin narrows it to its own tools.
            PermissionGate pg = access.gate() != null ? access.gate() : engine;
            ApiServices ps = new ApiServices(
                    files,
                    pg,
                    bus,
                    turns,
                    search,
                    gitOps,
                    checkpoints,
                    builds,
                    http,
                    null,
                    hooks.any() ? hooks : null,
                    plans,
                    mcp);
            s.plugins = PluginRunner.start(
                    home,
                    ws.root(),
                    access.trusted(),
                    settings,
                    bus,
                    turns,
                    ps,
                    engine,
                    access.interactive(),
                    access.clock());
        }
        // The proxy's questions for a plugin's or a subagent's connection go where that caller's other questions go.
        PluginRunner pr = s.plugins;
        Prompter real = access.prompter() != null ? access.prompter() : Prompter.none();
        proxy.askAs((caller, op) -> pr != null && pr.owns(caller)
                ? pr.networkQuestion(caller, op, real)
                : caller.startsWith("sub-") ? subagents.networkQuestion(caller, op, real) : real.ask(op));
        plans.useCommands(new CommandStore(
                home, ws.root(), access.trusted(), files.denyList(), s::commands, s::reloadCommands, bus, turns));
        // Spec 080: an agent's tools: the session's custom agent for main, a subagent's own for a subagent.
        AgentDefinition mainAgent = agent;
        plans.useAgents(new AgentStore(
                home,
                ws.root(),
                access.trusted(),
                files.denyList(),
                m -> {
                    try {
                        settings.models().resolve(m);
                        return true;
                    } catch (ConfigException e) {
                        return false;
                    }
                },
                who -> who.equals("main") ? (mainAgent == null ? null : mainAgent.tools()) : subagents.tools(who),
                bus,
                turns));
        // Spec 082: mounts the user or, after a yes, the model adds during the session.
        MountStore mountStore = new MountStore(home, ws.root(), access.trusted(), files, bus, turns, plans::addNote);
        plans.useMounts(mountStore);
        s.mounts = mountStore;
        plans.useFunctions(new FunctionStore(
                home,
                ws.root(),
                access.trusted(),
                files.denyList(),
                functions,
                checker(settings, bus, turns, services),
                bus,
                turns));
        s.functions = functions;
        plans.useSkills(skills, new SkillStore(home, ws.root(), access.trusted(), files.denyList(), bus, turns));
        s.skills = skills;
        s.proxy = proxy;
        s.temp = temp;
        return s;
    }

    /**
     * Spec 079: runs a function's code once, as loading it would, with every change refused and no hook, and returns
     * {@code typeof NAME}.
     */
    private static FunctionStore.Checker checker(Settings settings, EventBus bus, TurnCounter turns, ApiServices full) {
        return (name, code, gate) -> {
            // The calls go through the gate of the caller that asked to save it, never the session's.
            ApiServices quiet = new ApiServices(
                    full.files(),
                    op -> op.kind().changesState()
                            ? dev.jharness.security.Decision.deny(
                                    "a function only loads to be checked; it changes nothing")
                            : gate.decide(op),
                    full.bus(),
                    full.origin(),
                    full.search(),
                    full.git(),
                    null,
                    null,
                    full.http(),
                    null,
                    null,
                    null,
                    null);
            try (AgentIsolate iso = new IsolateManager(
                            settings.sandbox(), bus, TurnCounter.following("function-" + name, turns))
                    .create("function-" + name, "subagent")) {
                RunResult r = iso.run("(function () {\n" + code + "\n;return typeof " + name + ";\n})()", quiet);
                if (!r.ok()) {
                    throw new IllegalArgumentException(r.error() != null ? r.error() : r.status());
                }
                return r.value();
            }
        };
    }

    /** The reviewer's bearer token (spec 038); a named secret that isn't set stops start-up. */
    static String reviewerKey(Settings settings, Secrets secrets) throws ConfigException {
        var r = settings.reviewer();
        if (!r.enabled() || r.apiKeyEnv() == null) {
            return null;
        }
        String v = secrets.apply(r.apiKeyEnv());
        if (v == null || v.isBlank()) {
            throw new ConfigException("reviewer.apiKeyEnv: secret " + r.apiKeyEnv()
                    + " is not set (set it in the environment or in ~/.jharness/secrets, or turn the reviewer off)");
        }
        return v.strip();
    }

    /** The names of the secrets children get (git tokens, MCP servers' secrets) whose values are too short to redact. */
    static List<String> shortSecrets(Settings settings, Secrets secrets) {
        java.util.TreeSet<String> names =
                new java.util.TreeSet<>(settings.git().credentials().values());
        names.addAll(mcpSecretNames(settings.mcp().servers().values()));
        return tooShort(names, secrets);
    }

    private static java.util.Set<String> mcpSecretNames(
            java.util.Collection<dev.jharness.config.McpSettings.Server> servers) {
        java.util.TreeSet<String> names = new java.util.TreeSet<>();
        for (dev.jharness.config.McpSettings.Server srv : servers) {
            names.addAll(srv.secretEnv().values());
            if (srv.tokenSecret() != null) {
                names.add(srv.tokenSecret());
            }
        }
        return names;
    }

    private static List<String> tooShort(
            java.util.Collection<String> names, java.util.function.Function<String, String> secrets) {
        return names.stream()
                .filter(n -> {
                    String v = secrets.apply(n);
                    return v != null && !v.isBlank() && v.strip().length() < dev.jharness.process.Redaction.MIN_SECRET;
                })
                .toList();
    }

    /** Spec 193: {@code secrets.short}, by name only, when any. */
    private static void publishShortSecrets(EventBus bus, TurnCounter turns, List<String> names) {
        if (names.isEmpty()) {
            return;
        }
        var w = Json.object().put("minLength", dev.jharness.process.Redaction.MIN_SECRET);
        names.forEach(w.putArray("names")::add);
        bus.publish(turns.get(), "secrets.short", w);
    }

    /** The tokens for {@code git.credentials} (spec 017, AC-06); a mapped secret that isn't set stops start-up. */
    static Map<String, String> gitTokens(Settings settings, Secrets secrets) throws ConfigException {
        Map<String, String> tokens = new java.util.TreeMap<>();
        for (Map.Entry<String, String> e : settings.git().credentials().entrySet()) {
            String v = secrets.apply(e.getValue());
            if (v == null || v.isBlank()) {
                throw new ConfigException(
                        "git.credentials." + e.getKey() + ": secret " + e.getValue() + " is not set: put "
                                + e.getValue()
                                + "=<the token> in ~/.jharness/secrets (mode 0600) or in the environment, or remove the key from"
                                + " ~/.jharness/settings.json");
            }
            String token = v.strip();
            // Spec 200: a token goes into an HTTP header; one that can't be a header value would make the JDK's error
            // carry it.
            if (!token.chars().allMatch(ch -> ch > 0x20 && ch < 0x7f)) {
                throw new ConfigException("git.credentials." + e.getKey() + ": secret " + e.getValue()
                        + " has a character a token can't have:"
                        + " tokens are printable ASCII with no spaces or control characters. Put the token alone in ~/.jharness/secrets (mode 0600)"
                        + " or the environment");
            }
            tokens.put(e.getKey(), token);
        }
        return tokens;
    }

    /** Spec 172: the built-in git hosts and the user's {@code git.hosts}; a built-in host named as another kind stops start-up. */
    static dev.jharness.net.forge.Forges forges(Settings settings) throws ConfigException {
        try {
            return dev.jharness.net.forge.Forges.of(settings.git().hosts());
        } catch (IllegalArgumentException e) {
            throw new ConfigException(e.getMessage() + " in ~/.jharness/settings.json");
        }
    }

    public static Path generalNetworkRules(Path home) {
        return home.resolve(".jharness").resolve("network.rules");
    }

    public static Path projectNetworkRules(Path workspace) {
        return workspace.resolve(".jharness").resolve("network.rules");
    }

    /** Starts the egress proxy (D-025, spec 011) and points every HTTP client the session builds at it. */
    private static void stopProxy(EgressProxy proxy) {
        HttpClients.stopProxy(proxy.address());
        proxy.close();
    }

    private static EgressProxy startProxy(
            Path home, Path root, Settings settings, Access access, EventBus bus, TurnCounter turns)
            throws IOException, ConfigException {
        Path general = generalNetworkRules(home);
        Path project = projectNetworkRules(root);
        boolean offline = settings.offline();
        // Offline, only model endpoints on this machine or a private network are allowed automatically (D-055).
        List<Rule> endpoints = java.util.stream.Stream.of(
                        modelEndpoints(settings.models()),
                        mcpEndpoints(settings.mcp()),
                        reviewerEndpoint(settings.reviewer()))
                .flatMap(List::stream)
                .filter(r -> !offline || NetworkRules.local(r.target().toString()))
                .toList();
        boolean trusted = access.trusted();
        // In the home folder the project's rules are the general ones: counted once.
        boolean own = dev.jharness.config.ProjectFolder.isUsers(home, root, "network.rules");
        // Asked at each load, a reload included: behind a link only deny lines and a stricter default count.
        java.util.function.BooleanSupplier linked =
                () -> !own && dev.jharness.config.ProjectFolder.link(project) != null;
        EgressProxy p = EgressProxy.start(
                () -> new NetworkRules(
                        RulesFile.load(general),
                        own ? RulesFile.empty(project) : RulesFile.loadProject(project),
                        trusted && !linked.getAsBoolean(),
                        endpoints,
                        offline,
                        trusted),
                access.prompter(),
                bus,
                turns,
                project);
        p.rulesCountEverywhere(() -> dev.jharness.config.ProjectFolder.savesToUsers(home, root, "network.rules"));
        HttpClients.useProxy(p.address(), p.credentials(), p::credentialsFor);
        return p;
    }

    /** Every profile's endpoint is allowed automatically, so model traffic works without rule edits (D-025). */
    static List<Rule> modelEndpoints(ModelProfiles models) {
        List<Rule> l = new java.util.ArrayList<>();
        for (Map.Entry<String, ModelProfile> e : models.all().entrySet()) {
            URI u = URI.create(e.getValue().baseUrl());
            String host = u.getHost();
            if (host == null) {
                continue;
            }
            int port = u.getPort() > 0 ? u.getPort() : "https".equalsIgnoreCase(u.getScheme()) ? 443 : 80;
            String h = host.startsWith("[") ? host : host.contains(":") ? "[" + host + "]" : host;
            l.add(RulesFile.rule(Rule.Action.ALLOW, h + ":" + port, "model profile " + e.getKey()));
        }
        return List.copyOf(l);
    }

    /** The user's HTTP MCP servers are allowed automatically, like model endpoints (D-076). */
    static List<Rule> mcpEndpoints(dev.jharness.config.McpSettings mcp) {
        List<Rule> l = new java.util.ArrayList<>();
        for (var srv : mcp.servers().values()) {
            if (srv.url() == null) {
                continue;
            }
            URI u = URI.create(srv.url());
            int port = u.getPort() > 0 ? u.getPort() : "https".equalsIgnoreCase(u.getScheme()) ? 443 : 80;
            String host = u.getHost();
            String h = host.startsWith("[") ? host : host.contains(":") ? "[" + host + "]" : host;
            l.add(RulesFile.rule(Rule.Action.ALLOW, h + ":" + port, "MCP server " + srv.name()));
        }
        return List.copyOf(l);
    }

    /** The reviewer's endpoint is allowed automatically, like model endpoints (D-031). */
    static List<Rule> reviewerEndpoint(dev.jharness.config.ReviewerSettings r) {
        if (!r.enabled() || r.local()) {
            return List.of();
        }
        URI u = URI.create(r.url());
        int port = u.getPort() > 0 ? u.getPort() : "https".equalsIgnoreCase(u.getScheme()) ? 443 : 80;
        String host = u.getHost();
        String h = host.startsWith("[") ? host : host.contains(":") ? "[" + host + "]" : host;
        return List.of(RulesFile.rule(Rule.Action.ALLOW, h + ":" + port, "action reviewer"));
    }

    /** The start-up line for the reviewer, or null when it is off (spec 038, spec 075). */
    public String describeReviewer() {
        if (reviewer == null) {
            return null;
        }
        var r = reviewer.settings();
        if (r.local()) {
            if (reviewerMissing != null) {
                return "Action reviewer: " + reviewerMissing + ", so every review "
                        + (r.onError().equals("deny") ? "refuses" : "asks you");
            }
            return "Action reviewer: Laya on this machine · " + thresholds(r) + checks(r)
                    + " · nothing leaves the machine";
        }
        return String.format(
                "Action reviewer: %s at %s · %s%s%s",
                r.model(),
                r.url(),
                thresholds(r),
                checks(r),
                NetworkRules.local(URI.create(r.url()).getHost())
                        ? ""
                        : " · actions and their context are sent to this server");
    }

    /** Spec 077: whether the rule checks run before the model. */
    static String checks(dev.jharness.config.ReviewerSettings r) {
        return r.checks() ? " · rule checks on" : " · rule checks off";
    }

    /** "asks below 0.60 (0.15 for build, write), denies below 0.02" (spec 076): per-kind values grouped by value. */
    static String thresholds(dev.jharness.config.ReviewerSettings r) {
        var byValue = new java.util.TreeMap<Double, List<String>>();
        r.sortedAskBelowByKind()
                .forEach((k, v) -> byValue.computeIfAbsent(v, x -> new java.util.ArrayList<>())
                        .add(k));
        StringBuilder b = new StringBuilder(String.format(java.util.Locale.ROOT, "asks below %.2f", r.askBelow()));
        if (!byValue.isEmpty()) {
            List<String> parts = new java.util.ArrayList<>();
            byValue.forEach((v, kinds) ->
                    parts.add(String.format(java.util.Locale.ROOT, "%.2f for %s", v, String.join(", ", kinds))));
            b.append(" (").append(String.join("; ", parts)).append(')');
        }
        return b.append(String.format(java.util.Locale.ROOT, ", denies below %.2f", r.denyBelow()))
                .toString();
    }

    /** {@code /mcp}: each server, how it is reached and its tools or error. */
    public List<String> describeMcp() {
        List<String> out = new java.util.ArrayList<>();
        if (mcp == null) {
            return out;
        }
        mcp.servers().values().forEach(srv -> {
            List<String> names = new java.util.ArrayList<>();
            srv.tools().forEach(t -> names.add(t.path("name").asText()));
            out.add(srv.name() + "  " + srv.kind() + "  "
                    + (srv.error() != null ? "unavailable: " + srv.error() : String.join(", ", names)));
        });
        return out;
    }

    /** Whether the session runs in offline mode (D-033, D-055). */
    public boolean offline() {
        return settings.offline();
    }

    /** The session's egress proxy, for {@code /network}. */
    public EgressProxy proxy() {
        return proxy;
    }

    /** The profiles that {@link #switchModel} can pick from. */
    public ModelProfiles models() {
        return settings.models();
    }

    /** The current profile's name, or null when the session was opened with a provider factory (tests, replay). */
    public String profile() {
        return profile;
    }

    /** {@code /model NAME}: use another profile for the rest of the session; the conversation is kept (D-032). */
    public synchronized void switchModel(String name) throws ConfigException {
        switchModel(name, false);
    }

    /**
     * Spec 171 (D-207): {@code /model NAME} during a turn. If the main agent's request waits to be retried, the switch
     * ends the wait and the request goes to the new model at once; otherwise the next request uses it.
     *
     * @return true if the waiting request went to the new model
     */
    public synchronized boolean switchModelNow(String name) throws ConfigException {
        return switchModel(name, true);
    }

    private boolean switchModel(String name, boolean now) throws ConfigException {
        ModelProfile p = settings.models().resolve(name);
        Secrets s =
                secrets != null ? secrets : Secrets.load(Path.of(System.getProperty("user.home")), Environment::get);
        ModelProvider provider = ModelProviders.create(p, bus, turns, s, null, bodies, clock, settings.offline());
        contextNotice = provider.discoverContext();
        boolean retried = false;
        if (now) {
            retried = loop.useProviderNow(provider);
        } else {
            loop.useProvider(provider);
        }
        profile = p.name();
        subagents.profile(p.name());
        // Spec 085: the new model's context window, so the status line shows it at once rather than after the next
        // turn.
        var ctx = loop.context();
        var changed = Json.object()
                .put("profile", p.name())
                .put("provider", provider.provider())
                .put("model", provider.model())
                .put("contextWindow", ctx.window())
                .put("compactAtTokens", ctx.threshold());
        // Spec 204: the new profile's first price tier, or null, so the status line's context follows it.
        if (ctx.priceTier() > 0) {
            changed.put("priceTier", ctx.priceTier());
        } else {
            changed.putNull("priceTier");
        }
        if (provider.cacheTtl() != null) {
            changed.put("promptCacheTtl", provider.cacheTtl());
        }
        if (p.logBodies() && bodies != null) {
            // Spec 206: the new profile logs bodies.
            changed.put("bodyLog", bodies.path().toString());
        }
        if (retried) {
            changed.put("during", "retry");
        }
        bus.publish(turns.get(), "session.model_changed", changed);
        switchInstructions(p.name());
        return retried;
    }

    /** Spec 144: what the system prompt is built from besides the instruction files, kept to build it again on a switch. */
    private record PromptParts(String contextJson, String userMd, String tail) {}

    /** The build tools' and MCP servers' part of the system prompt. */
    private static String toolsText(BuildOperations builds, dev.jharness.mcp.McpServers mcp) {
        return SystemPrompt.tools(builds.list())
                + (mcp == null || !mcp.any() ? "" : SystemPrompt.mcp(dev.jharness.events.Json.write(mcp.list(null))));
    }

    /**
     * Spec 144: a profile with another instruction list gets a system prompt built again with its files, and an
     * {@code instructions.changed} event; the next request misses the prompt cache once.
     */
    private void switchInstructions(String name) {
        List<String> next = settings.models().instructions(name);
        InstructionFiles.Loaded before = instructions;
        if (promptParts == null || before == null || next.equals(before.listed())) {
            return;
        }
        InstructionFiles.Loaded now = InstructionFiles.read(files, next);
        instructions = now;
        loop.useSystem(SystemPrompt.build(promptParts.contextJson(), now.files(), promptParts.userMd(), agent)
                + promptParts.tail());
        var ev = instructionsEvent(now).put("profile", name);
        var was = ev.putArray("before");
        before.listed().forEach(was::add);
        bus.publish(turns.get(), "instructions.changed", ev);
    }

    static com.fasterxml.jackson.databind.node.ObjectNode instructionsEvent(InstructionFiles.Loaded l) {
        var ev = Json.object();
        var listed = ev.putArray("listed");
        l.listed().forEach(listed::add);
        var files = ev.putArray("files");
        l.names().forEach(files::add);
        var missing = ev.putArray("missing");
        l.missing().forEach(missing::add);
        var refused = ev.putArray("refused");
        l.refused().forEach(r -> refused.addObject().put("path", r.path()).put("reason", r.reason()));
        return ev;
    }

    /** Spec 165: the instruction files of subfolders, loaded per agent as it works in them. */
    private volatile FolderInstructions folderFiles;

    public FolderInstructions folderInstructions() {
        return folderFiles == null ? FolderInstructions.off(files) : folderFiles;
    }

    /** Spec 144: the instruction files in the system prompt now, those missing and those refused. */
    public InstructionFiles.Loaded instructions() {
        return instructions == null ? InstructionFiles.Loaded.NONE : instructions;
    }

    /** Spec 144: the one line a switch prints, {@code instructions: CLAUDE.md → docs/LOCAL-MODEL.md}. */
    public static String instructionsLine(List<String> before, List<String> after) {
        return "instructions: " + (before.isEmpty() ? "none" : String.join(", ", before)) + " \u2192 "
                + (after.isEmpty() ? "none" : String.join(", ", after));
    }

    /**
     * The slash commands (spec 035), loaded on first use; the user types them as {@code /c-NAME} (spec 069). Spec 175: read
     * again when a file in either folder changed, so a command added by hand works without a reload.
     */
    public synchronized CommandRunner commands() {
        String now = stamp(CommandRunner.userFolder(home)) + "|"
                + (trusted && dev.jharness.config.ProjectFolder.loads(home, workspace.root(), "commands")
                        ? stamp(CommandRunner.projectFolder(workspace.root()))
                        : "");
        if (commands == null || !now.equals(commandsStamp)) {
            commands = CommandRunner.load(
                    home, workspace.root(), trusted, files.denyList(), settings, bus, turns, services, runningCommands);
            commandsStamp = now;
        }
        return commands;
    }

    private String commandsStamp;

    /** The isolates of slash commands that run or load now. */
    private final java.util.Set<AgentIsolate> runningCommands = java.util.concurrent.ConcurrentHashMap.newKeySet();

    /** Stops the slash commands that run or load now; for a program that is ending, to be called until it has. */
    public void stopCommands() {
        runningCommands.forEach(AgentIsolate::cancel);
    }

    /** A folder's file names, sizes and times, so a change shows; {@code -} when there is no folder. */
    static String stamp(Path dir) {
        if (!Files.isDirectory(dir, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            return "-";
        }
        StringBuilder b = new StringBuilder();
        try (var ls = Files.list(dir)) {
            for (Path f : ls.sorted().toList()) {
                b.append(f.getFileName())
                        .append(':')
                        .append(Files.size(f))
                        .append(':')
                        .append(Files.getLastModifiedTime(f, java.nio.file.LinkOption.NOFOLLOW_LINKS)
                                .toMillis())
                        .append(';');
            }
        } catch (IOException e) {
            return "!";
        }
        return b.toString();
    }

    /** Spec 082: {@code /mount} and {@code /unmount}. */
    public MountStore mounts() {
        return mounts;
    }

    /** Spec 122: the skills, for {@code /s-NAME}, Tab and {@code /extensions skills}; null before the session opened. */
    public SkillLibrary skills() {
        return skills;
    }

    /** Spec 122: the project's skills, for the trust question. */
    public static List<String> projectSkills(Path home, Path workspace) {
        return SkillLibrary.projectSkills(home, workspace);
    }

    /** Spec 079: the saved functions, for {@code /extensions functions}. */
    public FunctionLibrary functions() {
        return functions;
    }

    /** Spec 069: after {@code api.saveCommand} or {@code api.deleteCommand}, the next use reads the files again. */
    synchronized void reloadCommands() {
        commands = null;
    }

    /**
     * {@code /mode NAME} and Shift+Tab (spec 069): switches the session's permission mode at once.
     *
     * @return false when it already was that mode
     * @throws IllegalStateException when a custom agent sets the mode, or the session has a fixed gate
     */
    public boolean mode(String name, String by) {
        return plans.mode(PermissionMode.of(name), by);
    }

    /** The permission mode now: {@code ask}, {@code accept-edits}, {@code plan} or {@code auto} (spec 042, spec 069). */
    public String permissionMode() {
        PermissionEngine e = engine;
        return e == null ? startMode : e.mode().name().toLowerCase(Locale.ROOT).replace('_', '-');
    }

    /** Whether plan mode is on (spec 036). */
    public boolean planMode() {
        return plans.planMode();
    }

    /** {@code /plan}: turns plan mode on or off; returns the new state. */
    public boolean togglePlanMode() {
        return plans.toggle();
    }

    /**
     * {@code /clear} (spec 064): empties the main agent's conversation and its todo list. Files, the session, its log,
     * plan mode and subagents stay.
     *
     * @return the number of messages removed
     */
    public int clear() {
        int n = loop.clear();
        plans.clearTodos("main");
        if (skills != null) {
            skills.forget("main");
        }
        return n;
    }

    /**
     * Spec 091: {@code /todos AGENT add TEXT}, {@code done N} or {@code remove N}: changes the agent's todo list and tells the
     * agent. The agent is {@code main} or a subagent of this session, running or finished.
     *
     * @return what changed
     * @throws IllegalArgumentException for an unknown agent or a bad action
     */
    public String changeTodos(String agent, String action, String arg) {
        if (!agent.equals("main")
                && subagents().stream().noneMatch(a -> a.name().equals(agent))) {
            throw new IllegalArgumentException("no agent " + agent + " in this session");
        }
        return plans.userTodo(agent, action, arg);
    }

    /** Spec 092: runs the session's tools; null in sessions without them. */
    private volatile BuildOperations buildOps;

    /** {@code /processes} (spec 092): the session's background processes, oldest first. */
    public List<BuildOperations.Started> backgroundProcesses() {
        BuildOperations b = buildOps;
        return b == null ? List.of() : b.started();
    }

    /** {@code /processes stop ID}: stops one; throws for an unknown id. */
    public void stopProcess(String id) {
        BuildOperations b = buildOps;
        if (b == null) {
            throw new IllegalArgumentException("no background process " + id);
        }
        try {
            b.stopProcess(id);
        } catch (dev.jharness.process.OperationException e) {
            throw new IllegalArgumentException(e.getMessage());
        }
    }

    /** {@code /processes stop all}: the ids it stopped. */
    public List<String> stopProcesses() {
        BuildOperations b = buildOps;
        return b == null ? List.of() : b.stopAll();
    }

    /** {@code /todos}: an agent's todo list as {@code [status, text]} pairs. */
    public List<String[]> todos(String agent) {
        List<String[]> out = new java.util.ArrayList<>();
        plans.list(agent)
                .forEach(i -> out.add(
                        new String[] {i.get("status").asText(), i.get("text").asText()}));
        return out;
    }

    /** The project's hook files, for the trust question (spec 034). */
    public static List<String> projectHooks(Path home, Path workspace) {
        return HookRunner.projectHooks(home, workspace);
    }

    /** Spec 081: one kind of extension for {@code /extensions}: name, description and where, then what didn't load. */
    public record Extensions(List<List<String>> rows, List<String> errors) {}

    /**
     * Spec 081: the rows of {@code /extensions KIND}: agents, commands, functions, skills (spec 122), plugins (spec 128), hooks or mcp. Agents have four columns
     * (name, description, model, where; spec 088), the others three.
     */
    public Extensions extensions(String kind) {
        List<List<String>> rows = new java.util.ArrayList<>();
        List<String> errors = new java.util.ArrayList<>();
        switch (kind) {
            case "agents" -> {
                String current = agent == null ? null : agent.name();
                // Spec 088: the model each one runs on; one without its own runs on the session's.
                String inherited = profile == null ? "the session's" : "the session's (" + profile + ")";
                rows.add(List.of(
                        "default",
                        "the built-in agent",
                        profile == null ? "the session's" : profile,
                        current == null ? "built in, running now" : "built in"));
                for (AgentDefinition.Found f :
                        AgentDefinition.find(home, workspace.root(), trusted, files.denyList())) {
                    if (f.ignored()) {
                        errors.add(f.name() + " (project): ignored, the project isn't trusted");
                        continue;
                    }
                    if (f.denied()) {
                        errors.add(f.name() + " (" + f.source() + "): " + DeniedDefinitions.WHY);
                        continue;
                    }
                    try {
                        AgentDefinition d = AgentDefinition.read(f);
                        rows.add(List.of(
                                d.name(),
                                d.description(),
                                d.model() != null ? d.model() : inherited,
                                f.source() + (d.name().equals(current) ? ", running now" : "")));
                    } catch (ConfigException e) {
                        errors.add(f.name() + " (" + f.source() + "): " + e.getMessage());
                    }
                }
            }
            case "commands" -> {
                CommandRunner r = commands();
                r.commands()
                        .values()
                        .forEach(c -> rows.add(List.of(
                                "/c-" + c.name(),
                                c.description().isEmpty() ? "(" + c.kind() + ")" : c.description(),
                                c.source())));
                r.allErrors().forEach((f, e) -> errors.add(f + ": " + e));
            }
            case "functions" -> {
                if (functions != null) {
                    functions
                            .functions()
                            .values()
                            .forEach(f -> rows.add(List.of(f.call(), f.description(), f.shown())));
                    functions.allErrors().forEach((f, e) -> errors.add(f + ": " + e));
                }
            }
            case "skills" -> {
                if (skills != null) {
                    skills.skills()
                            .values()
                            .forEach(k -> rows.add(List.of("/s-" + k.name(), k.description(), k.shown())));
                    skills.allErrors().forEach((f, e) -> errors.add(f + ": " + e));
                }
            }
            case "plugins" -> {
                plugins().forEach(p -> rows.add(List.of(p.name(), p.description(), p.scope())));
                pluginErrors().forEach((f, e) -> errors.add(f + ": " + e));
                if (pluginsOff != null) {
                    errors.add(capital(pluginsOff) + ".");
                }
            }
            case "hooks" -> {
                for (HookRunner.Hook h : hooks.hooks()) {
                    rows.add(List.of(h.name(), String.join(", ", h.functions()), h.source()));
                }
                hooks.errors().forEach((f, e) -> errors.add(f + ": " + e));
            }
            case "mcp" -> {
                if (mcp != null) {
                    mcp.servers().values().forEach(srv -> {
                        if (srv.error() != null) {
                            errors.add(srv.name() + ": unavailable: " + srv.error());
                            return;
                        }
                        List<String> names = new java.util.ArrayList<>();
                        srv.tools().forEach(t -> names.add(t.path("name").asText()));
                        rows.add(List.of(srv.name(), String.join(", ", names), srv.kind()));
                    });
                }
            }
            case "git" -> {
                // Spec 134: the keys and secret names from the user's settings, as read at start; never a token.
                // Spec 172: and where its pull requests go, for a host with an adapter.
                dev.jharness.net.forge.Forges forges =
                        dev.jharness.net.forge.Forges.of(settings.git().hosts());
                new java.util.TreeMap<>(settings.git().credentials()).forEach((key, secret) -> {
                    String host = key.split("/", 2)[0];
                    dev.jharness.net.forge.Forge f = forges.forHost(host);
                    String api = "";
                    if (f != null) {
                        java.net.URI u = f.api(new dev.jharness.net.forge.ForgeRepo(host, List.of("o", "r")));
                        api = "; " + f.noun() + "s: " + u.getAuthority() + (u.getPath() == null ? "" : u.getPath());
                    }
                    rows.add(List.of(key, secret, "git: https://" + key + "/…" + api));
                });
            }
            default -> throw new IllegalArgumentException("no extension kind " + kind);
        }
        return new Extensions(rows, errors);
    }

    /** Spec 081: one file of an extension, shown whole: its name, its code block's language and its text. */
    public record ExtensionFile(String name, String lang, String text) {}

    /**
     * Spec 081: one extension for {@code /extensions KIND NAME}: its title (the signature for a function), whole description,
     * path, files, and for an MCP server its tools as rows of name and description.
     */
    public record ExtensionDetail(
            String title, String description, String path, List<ExtensionFile> files, List<List<String>> tools) {}

    /** Spec 081: the names {@code /extensions KIND NAME} takes, for Tab. */
    public List<String> extensionNames(String kind) {
        List<String> out = new java.util.ArrayList<>();
        switch (kind) {
            case "agents" ->
                AgentDefinition.find(home, workspace.root(), trusted, files.denyList()).stream()
                        .filter(AgentDefinition.Found::loads)
                        .forEach(f -> out.add(f.name()));
            case "commands" -> out.addAll(commands().commands().keySet());
            case "functions" -> {
                if (functions != null) {
                    out.addAll(functions.functions().keySet());
                }
            }
            case "skills" -> {
                if (skills != null) {
                    out.addAll(skills.skills().keySet());
                }
            }
            case "hooks" -> hooks.hooks().forEach(h -> out.add(h.name()));
            case "plugins" -> plugins().forEach(p -> out.add(p.name()));
            case "mcp" -> {
                if (mcp != null) {
                    out.addAll(mcp.servers().keySet());
                }
            }
            default -> {
                // No names.
            }
        }
        return out.stream().sorted().toList();
    }

    /** Spec 081: {@code /extensions KIND NAME}; null when there is no such extension. */
    public ExtensionDetail extension(String kind, String name) {
        switch (kind) {
            case "functions" -> {
                String n = name.startsWith("fn.") ? name.substring(3) : name;
                int paren = n.indexOf('(');
                if (paren > 0) {
                    n = n.substring(0, paren);
                }
                var f = functions == null ? null : functions.functions().get(n);
                return f == null
                        ? null
                        : new ExtensionDetail(
                                f.call(),
                                f.description(),
                                f.shown(),
                                List.of(new ExtensionFile(f.name() + ".js", "js", f.code())),
                                List.of());
            }
            case "commands" -> {
                var c = commands()
                        .get(
                                name.startsWith("/c-")
                                        ? name.substring(3)
                                        : name.startsWith("c-") ? name.substring(2) : name);
                if (c == null) {
                    return null;
                }
                return new ExtensionDetail(
                        "/c-" + c.name(),
                        c.description().isEmpty() ? "(" + c.kind() + ")" : c.description(),
                        (c.source().equals("user") ? "~/.jharness/commands/" : ".jharness/commands/")
                                + c.file().getFileName(),
                        List.of(new ExtensionFile(c.file().getFileName().toString(), c.kind(), readQuietly(c.file()))),
                        List.of());
            }
            case "agents" -> {
                for (AgentDefinition.Found f :
                        AgentDefinition.find(home, workspace.root(), trusted, files.denyList())) {
                    if (!f.name().equals(name) || !f.loads()) {
                        continue;
                    }
                    List<ExtensionFile> files = new java.util.ArrayList<>();
                    for (String[] x :
                            new String[][] {{"agent.json", "json"}, {"prompt.md", "markdown"}, {"helpers.js", "js"}}) {
                        java.nio.file.Path p = f.dir().resolve(x[0]);
                        if (java.nio.file.Files.isRegularFile(p, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                            files.add(new ExtensionFile(x[0], x[1], readQuietly(p)));
                        }
                    }
                    String description;
                    try {
                        description = AgentDefinition.read(f).description();
                    } catch (ConfigException e) {
                        description = "invalid: " + e.getMessage();
                    }
                    return new ExtensionDetail(
                            f.name(),
                            description,
                            (f.source().equals("user") ? "~/.jharness/agents/" : ".jharness/agents/") + f.name() + "/",
                            files,
                            List.of());
                }
                return null;
            }
            case "skills" -> {
                var k = skills == null
                        ? null
                        : skills.skills()
                                .get(
                                        name.startsWith("/s-")
                                                ? name.substring(3)
                                                : name.startsWith("s-") ? name.substring(2) : name);
                if (k == null) {
                    return null;
                }
                List<ExtensionFile> files = new java.util.ArrayList<>();
                for (String[] x : new String[][] {{"SKILL.md", "markdown"}, {"helpers.js", "js"}}) {
                    java.nio.file.Path p = k.dir().resolve(x[0]);
                    if (java.nio.file.Files.isRegularFile(p, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                        files.add(new ExtensionFile(x[0], x[1], readQuietly(p)));
                    }
                }
                return new ExtensionDetail("/s-" + k.name(), k.description(), k.shown(), files, List.of());
            }
            case "hooks" -> {
                for (HookRunner.Hook h : hooks.hooks()) {
                    if (h.name().equals(name)) {
                        return new ExtensionDetail(
                                h.name(),
                                "runs on " + String.join(", ", h.functions()),
                                (h.source().equals("user") ? "~/.jharness/hooks/" : ".jharness/hooks/")
                                        + h.file().getFileName(),
                                List.of(new ExtensionFile(h.file().getFileName().toString(), "js", h.code())),
                                List.of());
                    }
                }
                return null;
            }
            case "plugins" -> {
                if (plugins == null) {
                    return null;
                }
                for (PluginRunner.Info i : plugins.list()) {
                    if (i.name().equals(name)) {
                        java.nio.file.Path dir = (i.scope().equals("user")
                                        ? PluginLibrary.userFolder(home)
                                        : PluginLibrary.projectFolder(workspace.root()))
                                .resolve(name);
                        List<ExtensionFile> files = new java.util.ArrayList<>();
                        for (String[] x : new String[][] {{"plugin.json", "json"}, {"plugin.js", "js"}}) {
                            files.add(new ExtensionFile(x[0], x[1], readQuietly(dir.resolve(x[0]))));
                        }
                        return new ExtensionDetail(
                                name,
                                i.description(),
                                (i.scope().equals("user") ? "~/.jharness/plugins/" : ".jharness/plugins/") + name + "/",
                                files,
                                List.of());
                    }
                }
                return null;
            }
            case "mcp" -> {
                var srv = mcp == null ? null : mcp.servers().get(name);
                if (srv == null) {
                    return null;
                }
                List<List<String>> tools = new java.util.ArrayList<>();
                srv.tools()
                        .forEach(t -> tools.add(List.of(
                                t.path("name").asText(), t.path("description").asText(""))));
                return new ExtensionDetail(
                        srv.name(),
                        srv.error() != null ? "unavailable: " + srv.error() : srv.kind() + " server",
                        "mcp in ~/.jharness/settings.json",
                        List.of(),
                        tools);
            }
            default -> {
                return null;
            }
        }
    }

    private static String readQuietly(java.nio.file.Path p) {
        try {
            return java.nio.file.Files.readString(p, java.nio.charset.StandardCharsets.UTF_8);
        } catch (java.io.IOException e) {
            return "(can't be read: " + e.getMessage() + ")";
        }
    }

    /** {@code /hooks} (spec 034): each loaded hook as "name (source): functions", then the files that failed. */
    public List<String> describeHooks() {
        List<String> out = new java.util.ArrayList<>();
        for (HookRunner.Hook h : hooks.hooks()) {
            out.add(h.name() + "  " + h.source() + "  " + String.join(", ", h.functions()));
        }
        hooks.errors().forEach((f, e) -> out.add(f + "  broken: " + e));
        return out;
    }

    /**
     * Spec 167 (D-203): the rules {@code /hook-from-rule} lists: those in the instruction files in the prompt now, then in
     * {@code ~/.jharness/JHARNESS.md}.
     */
    public List<HookFromRule.Rule> instructionRules() {
        List<InstructionFiles.File> fs =
                new java.util.ArrayList<>(instructions().files());
        String userMd = promptParts == null ? null : promptParts.userMd();
        if (userMd != null && !userMd.isBlank()) {
            fs.add(new InstructionFiles.File("~/.jharness/JHARNESS.md", userMd));
        }
        return HookFromRule.rules(fs);
    }

    /** Spec 167: why a drafted hook can't go to the project's hooks here (an untrusted project loads none), or null. */
    public String projectHookProblem() {
        return trusted
                ? null
                : "this project isn't trusted, so its hooks never load; leave out --project to save it to your own hooks";
    }

    /**
     * Spec 167: reads the model's reply to {@link HookFromRule#prompt}, tests the hook it drafted in a hook's sandbox (each
     * of its api calls refused) and says where it would be saved. Publishes {@code hook.proposed}, {@code hook.tested} and,
     * when it can't be saved, {@code hook.declined}. Writes nothing.
     */
    public HookFromRule.Draft draftHook(String rule, String file, String reply, boolean forProject) {
        // In the home folder a hook for the project is one for every project, and is named so.
        boolean project =
                forProject && !dev.jharness.config.ProjectFolder.savesToUsers(home, workspace.root(), "hooks");
        HookFromRule.Reply r = HookFromRule.parse(reply);
        String scope = project ? "project" : "user";
        var proposed = Json.object().put("rule", rule).put("file", file).put("scope", scope);
        if (r.cannot() != null || r.problem() != null) {
            proposed.put("hookable", r.cannot() == null);
            proposed.put("reason", r.cannot() != null ? r.cannot() : r.problem());
            bus.publish(turns.get(), "hook.proposed", proposed);
            hookDeclined(rule, r.cannot() != null ? "model" : "reply", r.cannot() != null ? r.cannot() : r.problem());
            return new HookFromRule.Draft(
                    rule,
                    null,
                    null,
                    scope,
                    null,
                    null,
                    List.of(),
                    r.cannot(),
                    r.problem() == null ? null : "the model's reply: " + r.problem());
        }
        Path dir = project ? HookRunner.projectFolder(workspace.root()) : HookRunner.userFolder(home);
        String name = r.name();
        for (int i = 2;
                Files.exists(dir.resolve(name + ".js"), java.nio.file.LinkOption.NOFOLLOW_LINKS) && i < 100;
                i++) {
            // A hook of that name is there already; the new one never replaces it.
            name = r.name() + "-" + i;
        }
        String shown = (project ? ".jharness/hooks/" : "~/.jharness/hooks/") + name + ".js";
        proposed.put("hookable", true)
                .put("name", name)
                .put("path", shown)
                .put("cases", r.cases().size())
                .put("chars", r.source().length());
        bus.publish(turns.get(), "hook.proposed", proposed);
        TurnCounter ht = TurnCounter.following("hook-" + name, turns);
        ApiServices refused = new ApiServices(
                services.files(),
                op -> dev.jharness.security.Decision.deny("a hook being tested can't call the api"),
                bus,
                ht,
                services.search(),
                services.git(),
                null,
                null,
                null,
                null,
                null,
                null,
                null);
        List<HookFromRule.CaseResult> results;
        String problem = null;
        try (AgentIsolate iso = new IsolateManager(settings.sandbox(), bus, ht).create("hook-" + name, "subagent")) {
            results = HookFromRule.test(name, r.source(), r.cases(), iso, refused);
        } catch (IOException | RuntimeException e) {
            results = List.of();
            problem = "the hook doesn't load: "
                    + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
        }
        long passed = results.stream().filter(HookFromRule.CaseResult::passed).count();
        var tested = Json.object()
                .put("name", name)
                .put("passed", passed)
                .put("failed", r.cases().size() - passed);
        var cs = tested.putArray("cases");
        for (HookFromRule.CaseResult c : results) {
            var o = cs.addObject()
                    .put("expect", c.c().expect())
                    .put("api", c.c().api())
                    .put("outcome", c.outcome())
                    .put("passed", c.passed());
            o.set("detail", c.c().detail());
            if (c.reason() != null) {
                o.put("reason", c.reason());
            }
        }
        if (problem != null) {
            tested.put("error", problem);
        } else if (passed < r.cases().size()) {
            problem = (r.cases().size() - passed) + " of " + r.cases().size() + " cases failed";
        }
        bus.publish(turns.get(), "hook.tested", tested);
        if (problem != null) {
            hookDeclined(rule, "tests", problem);
        }
        return new HookFromRule.Draft(
                rule, name, r.source(), scope, dir.resolve(name + ".js"), shown, results, null, problem);
    }

    /** Spec 167: the question before a drafted hook is saved: the whole file, yes or no. */
    public dev.jharness.security.Operation hookQuestion(HookFromRule.Draft d) {
        return new dev.jharness.security.Operation(
                "saveHook",
                dev.jharness.security.Operation.Kind.CONFIG,
                "save hook " + d.name() + " to " + d.shown(),
                Json.object()
                        .put("name", d.name())
                        .put("scope", d.scope())
                        .put("file", d.shown())
                        .put("text", d.source()));
    }

    /**
     * Spec 167: saves a tested hook after the user's yes, never over a file: {@code hook.saved}, or {@code hook.declined}
     * for a no, an untrusted project or a folder that isn't safe to write. Hooks load only at start (spec 175).
     *
     * @return what to tell the user
     */
    public String saveHook(HookFromRule.Draft d, boolean yes) {
        if (!d.ready()) {
            return "Nothing to save.";
        }
        if (!yes) {
            hookDeclined(d.rule(), "user", "the user said no");
            return "Not saved; nothing was written.";
        }
        String trouble = d.scope().equals("project") ? projectHookProblem() : null;
        if (trouble != null) {
            hookDeclined(d.rule(), "trust", trouble);
            return "Not saved: " + trouble + ".";
        }
        try {
            writeHook(d.path(), d.source(), d.scope().equals("user"));
        } catch (IOException | UnsupportedOperationException e) {
            String why = d.shown() + ": "
                    + (e instanceof java.nio.file.FileAlreadyExistsException
                            ? "a file is there already"
                            : e.getMessage());
            hookDeclined(d.rule(), "error", why);
            return "Not saved: " + why + ".";
        }
        bus.publish(
                turns.get(),
                "hook.saved",
                Json.object()
                        .put("name", d.name())
                        .put("scope", d.scope())
                        .put("path", d.shown())
                        .put("rule", d.rule()));
        return "Saved " + d.shown() + ". Hooks load only at start, so restart jharness to use it.";
    }

    private void hookDeclined(String rule, String by, String reason) {
        bus.publish(
                turns.get(),
                "hook.declined",
                Json.object().put("rule", rule).put("by", by).put("reason", reason));
    }

    /**
     * Writes a new hook file: its folders made when missing and never links, the user's folder not writable by others
     * (the loader refuses such files), the file created new (0600 for the user's, 0644 for a project's).
     */
    static void writeHook(Path file, String text, boolean user) throws IOException {
        Path hooksDir = file.getParent();
        Path base = hooksDir == null ? null : hooksDir.getParent();
        if (base == null) {
            throw new IOException("no hooks folder for " + file);
        }
        for (Path d : List.of(base, hooksDir)) {
            if (Files.isSymbolicLink(d)) {
                throw new IOException(d.getFileName() + " is a link; JHarness writes hooks only into a real folder");
            }
            if (!Files.exists(d, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                Files.createDirectory(d);
            } else if (!Files.isDirectory(d, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                throw new IOException(d.getFileName() + " isn't a folder");
            }
        }
        boolean posix = Files.getFileStore(hooksDir).supportsFileAttributeView("posix");
        if (user
                && posix
                && Files.getPosixFilePermissions(hooksDir, java.nio.file.LinkOption.NOFOLLOW_LINKS)
                        .contains(java.nio.file.attribute.PosixFilePermission.OTHERS_WRITE)) {
            throw new IOException("others can write " + hooksDir + "; run chmod o-w on it");
        }
        if (posix) {
            // Created with its mode from the start, so a user's hook is never readable by others, not even briefly.
            Files.createFile(file, java.nio.file.attribute.PosixFilePermissions.asFileAttribute(hookMode(user)));
            Files.writeString(
                    file,
                    text,
                    java.nio.charset.StandardCharsets.UTF_8,
                    java.nio.file.StandardOpenOption.WRITE,
                    java.nio.file.StandardOpenOption.TRUNCATE_EXISTING,
                    java.nio.file.LinkOption.NOFOLLOW_LINKS);
            Files.setPosixFilePermissions(file, hookMode(user));
        } else {
            Files.writeString(
                    file,
                    text,
                    java.nio.charset.StandardCharsets.UTF_8,
                    java.nio.file.StandardOpenOption.CREATE_NEW,
                    java.nio.file.StandardOpenOption.WRITE,
                    java.nio.file.LinkOption.NOFOLLOW_LINKS);
        }
    }

    /** A hook file's mode: the user's only to them; a project's readable by all, like the project's other files. */
    private static java.util.Set<java.nio.file.attribute.PosixFilePermission> hookMode(boolean user) {
        return java.nio.file.attribute.PosixFilePermissions.fromString(user ? "rw-------" : "rw-r--r--");
    }

    /** The session's tools (spec 028): the user's and, when used, the project's. */
    public ToolDefinitions tools() {
        return tools;
    }

    /** The custom agent this session runs as, or null for the built-in one (spec 025). */
    public AgentDefinition agent() {
        return agent;
    }

    /** Tests: the session's subagent runner. */
    SubagentRunner runner() {
        return subagents;
    }

    /** {@code /agents}: this session's subagents, oldest first (spec 027). */
    public List<Subagent> subagents() {
        return subagents.list().stream()
                .map(i -> new Subagent(
                        i.name(),
                        i.task(),
                        i.customAgent(),
                        i.model(),
                        i.background(),
                        i.status(),
                        i.steps(),
                        i.durationMs(),
                        i.open(),
                        i.mode(),
                        i.current(),
                        i.replyLine(),
                        i.modelId()))
                .toList();
    }

    /**
     * One subagent for {@code /agents}; {@code status} is {@code running} or how it ended. Spec 131: {@code current} is what a
     * running one did last (its latest api call, or the question it waits on), {@code replyLine} its last reply's first line;
     * both one line of at most 200 characters, without control characters, or empty. Spec 140: {@code model} is the profile it
     * runs with and {@code modelId} the model id its provider calls, both resolved at its start.
     */
    public record Subagent(
            String name,
            String task,
            String customAgent,
            String model,
            boolean background,
            String status,
            int steps,
            long durationMs,
            boolean open,
            String mode,
            String current,
            String replyLine,
            String modelId) {

        /** Without a current step or reply line. */
        public Subagent(
                String name,
                String task,
                String customAgent,
                String model,
                boolean background,
                String status,
                int steps,
                long durationMs,
                boolean open,
                String mode) {
            this(name, task, customAgent, model, background, status, steps, durationMs, open, mode, "", "", model);
        }
    }

    /** {@code /switch NAME} then a message (spec 032): a turn in that subagent's conversation. */
    public TurnResult talk(String name, String message, java.util.function.Consumer<String> onDelta) {
        return subagents.talk(name, message, onDelta);
    }

    /** Tests: a subagent's loop. */
    AgentLoop subagentLoop(String name) {
        return subagents.loop(name);
    }

    /** Esc while talking to a subagent: stops its turn. */
    public void interruptSubagent(String name) {
        subagents.interrupt(name);
    }

    /** The subagent whose questions reach the user, or null (spec 032). */
    public void attend(String name) {
        subagents.attend(name);
    }

    /** The prompt of a turn that background subagents' replies start (spec 054); the replies come before it. */
    public static final String AUTO_PROMPT =
            "[No message from the user: this turn started because background subagents finished. "
                    + "Their replies are above. Tell the user briefly what came back, and go on if the task needs more.]";

    /** Whether a background subagent finished and its reply hasn't reached the main agent yet (spec 054). */
    public boolean deliveryPending() {
        return subagents.deliveryPending();
    }

    /**
     * A main turn with the replies of the background subagents that finished (spec 054), or null when there are none.
     */
    public TurnResult deliveryTurn(java.util.function.Consumer<String> onDelta) {
        if (!subagents.deliveryPending()) {
            return null;
        }
        mainTurns.incrementAndGet();
        try {
            return loop.autoTurn(AUTO_PROMPT, onDelta);
        } finally {
            turnEnded();
        }
    }

    /** Headless runs: waits until a background subagent's reply is ready (true) or none is running (false). */
    public boolean awaitFinished() throws InterruptedException {
        return subagents.awaitFinished();
    }

    /**
     * {@code /a-NAME TASK} (spec 072): starts the custom agent {@code agent} as a background subagent on {@code task}; its
     * reply goes to the user only.
     *
     * @return the subagent's name, such as {@code sub-3}
     * @throws IllegalArgumentException for an unknown agent or a full set of running subagents
     */
    public String startAgent(String agent, String task) throws Exception {
        return subagents.startForUser(agent, task);
    }

    /** Spec 072: a finished subagent's reply, or null while it runs. */
    public String subagentReply(String name) {
        return subagents.reply(name);
    }

    /** Spec 072: the custom agents the user can start, by name, each with its description. */
    public java.util.SequencedMap<String, String> customAgents() {
        var out = new java.util.LinkedHashMap<String, String>();
        for (AgentDefinition.Found f : AgentDefinition.find(home, workspace.root(), trusted, files.denyList())) {
            if (!f.loads() || out.containsKey(f.name())) {
                continue;
            }
            try {
                out.put(
                        f.name(),
                        AgentDefinition.resolve(home, workspace.root(), trusted, f.name(), files.denyList())
                                .description());
            } catch (dev.jharness.config.ConfigException e) {
                // An invalid agent can't start; /extensions agents says why.
            }
        }
        return out;
    }

    /** Called on the subagent's thread when a background subagent finishes (spec 054); null for none. */
    public void onSubagentFinished(Runnable r) {
        subagents.onFinished(r);
    }

    /** Publishes a host event in the main agent's current turn (spec 055: the TUI's held questions). */
    public void publish(String type, com.fasterxml.jackson.databind.node.ObjectNode body) {
        bus.publish(turns.get(), type, body);
    }

    /** The background subagents holding a question for the user, oldest first. */
    public List<String> heldSubagents() {
        // Spec 128: plugins' held questions too, as plugin-NAME.
        return plugins == null
                ? subagents.held()
                : java.util.stream.Stream.concat(subagents.held().stream(), plugins.held().stream())
                        .toList();
    }

    /**
     * {@code /answer NAME} (spec 054): asks that subagent's held question now and returns once it was answered; the
     * user stays in the main chat. False if it holds none.
     */
    public boolean answer(String name) {
        return plugins != null && plugins.owns(name) ? plugins.answer(name) : subagents.answer(name);
    }

    /**
     * Spec 099: the browser's answer to a subagent's held question. Spec 120: null if it took it, else why not (answered
     * already, and how; asked in the terminal; none).
     */
    public String answerSubagent(String name, dev.jharness.security.Prompter.Answer a) {
        return plugins != null && plugins.owns(name) ? plugins.answerWith(name, a) : subagents.answerWith(name, a);
    }

    /** Spec 120: why {@code name}'s held question can't take the browser's answer now (answered already, and how), or null. */
    public String subagentAnswerRefusal(String name) {
        return plugins != null && plugins.owns(name) ? plugins.refusal(name) : subagents.refusal(name);
    }

    /** Spec 099: each subagent's held question in full, oldest first. */
    public java.util.SequencedMap<String, dev.jharness.security.Operation> heldQuestions() {
        var m = subagents.heldQuestions();
        if (plugins != null) {
            m.putAll(plugins.heldQuestions());
        }
        return m;
    }

    // --- Changing extensions while running (spec 175, D-211) ---------------------------------------

    /** Main turns running now; a reload that changes what a turn uses waits for them to end. */
    private final java.util.concurrent.atomic.AtomicInteger mainTurns = new java.util.concurrent.atomic.AtomicInteger();
    /** The reload waiting for the main turn to end, or null. */
    private Runnable pendingReload;
    /**
     * Where reloads of MCP servers, tools and instruction files run: one long-lived thread, since a stdio server started on a
     * thread that ends would end with it (bubblewrap's {@code --die-with-parent}). Volatile, so that closing needn't wait
     * for the session's lock.
     */
    private volatile java.util.concurrent.ExecutorService reloader;

    private void turnEnded() {
        Runnable r = null;
        synchronized (this) {
            if (mainTurns.decrementAndGet() == 0 && pendingReload != null) {
                r = pendingReload;
                pendingReload = null;
            }
        }
        if (r != null) {
            reloader().execute(r);
        }
    }

    private synchronized java.util.concurrent.ExecutorService reloader() {
        if (reloader == null) {
            reloader = java.util.concurrent.Executors.newSingleThreadExecutor(
                    Thread.ofPlatform().name("jharness-reload").daemon(true).factory());
        }
        return reloader;
    }

    /** Why no plugin loads in this session ({@code --no-plugins}, {@code -p}, settings), or null when they may. */
    public String pluginsOff() {
        return pluginsOff;
    }

    /** Spec 175: plugin folders on disk that differ from what runs: new, changed, removed, broken, or held back by trust. */
    public List<ExtensionChange> pluginChanges() {
        return plugins == null ? List.of() : plugins.pending(home, workspace.root(), trusted);
    }

    /** {@link #pluginChanges} without the broken folders {@link #pluginErrors} already names with the same error. */
    public List<ExtensionChange> pluginNotes() {
        Map<String, String> errs = pluginErrors();
        return pluginChanges().stream()
                .filter(c -> !(c.what().equals("broken")
                        && c.detail().equals(errs.get(PluginLibrary.Plugin.shown(c.scope(), c.name())))))
                .toList();
    }

    /**
     * {@code /plugins reload} (spec 175, AC-01): reads both plugin folders again, under the trust the session started with.
     *
     * @throws IllegalStateException when plugins are off for the session; the message says why
     */
    public List<ExtensionChange> reloadPlugins(String by) {
        if (plugins == null) {
            throw new IllegalStateException(
                    capital(pluginsOff == null ? "plugins are off for this session" : pluginsOff) + "; nothing loads.");
        }
        return plugins.reload(home, workspace.root(), trusted, by);
    }

    /**
     * Spec 175 (AC-02): why plugin {@code name}, which isn't running, isn't loaded and what loads it; null when no folder of
     * that name is on disk.
     */
    public String pluginNotLoaded(String name) {
        boolean user = Files.isDirectory(
                PluginLibrary.userFolder(home).resolve(name), java.nio.file.LinkOption.NOFOLLOW_LINKS);
        boolean project = dev.jharness.config.ProjectFolder.loads(home, workspace.root(), "plugins")
                && Files.isDirectory(
                        PluginLibrary.projectFolder(workspace.root()).resolve(name),
                        java.nio.file.LinkOption.NOFOLLOW_LINKS);
        if (!user && !project) {
            return null;
        }
        String shown = PluginLibrary.Plugin.shown(user ? "user" : "project", name);
        if (plugins == null) {
            return "Plugin " + name + " (" + shown + ") isn't loaded: "
                    + (pluginsOff == null ? "plugins are off for this session" : pluginsOff) + ".";
        }
        if (settings.plugins().disabled().contains(name)) {
            return "Plugin " + name + " (" + shown
                    + ") isn't loaded: it is in \"plugins\": {\"disabled\": [...]} in your settings.";
        }
        for (ExtensionChange c : pluginChanges()) {
            if (c.name().equals(name) && !c.what().equals("changed")) {
                return c.pending();
            }
        }
        if (!user && !trusted) {
            return new ExtensionChange("plugins", name, "project", "untrusted", "").pending();
        }
        return null;
    }

    /**
     * Spec 175 (AC-03): what differs between disk and the session for one kind: {@code plugins}, {@code hooks},
     * {@code mcp}, {@code tools} or {@code instructions}; empty for kinds that pick up changes by themselves.
     */
    public List<ExtensionChange> extensionChanges(String kind) {
        try {
            return switch (kind) {
                case "plugins" -> pluginNotes();
                case "hooks" -> hookChanges();
                case "mcp" -> mcpChanges(Settings.userMcp(home));
                case "tools" -> toolChanges().changes();
                case "instructions" -> instructionChanges(readInstructions()).changes();
                default -> List.of();
            };
        } catch (ConfigException e) {
            return List.of(new ExtensionChange("mcp", "servers", "", "broken", e.getMessage()));
        }
    }

    /** The kinds {@link #extensionChanges} looks at, in the order {@code /extensions} shows them. */
    public static final List<String> RELOADED_KINDS = List.of("plugins", "hooks", "mcp", "tools", "instructions");

    /** Hooks load only at start (spec 034); a hook file added, changed or removed since is named, with the restart it needs. */
    private List<ExtensionChange> hookChanges() {
        Map<String, String> disk = new java.util.TreeMap<>();
        readHookFiles(HookRunner.userFolder(home), "user", disk);
        if (trusted && dev.jharness.config.ProjectFolder.loads(home, workspace.root(), "hooks")) {
            readHookFiles(HookRunner.projectFolder(workspace.root()), "project", disk);
        }
        Map<String, String> loaded = new java.util.TreeMap<>();
        for (HookRunner.Hook h : hooks.hooks()) {
            loaded.put(h.source() + ":" + h.name(), h.code());
        }
        Map<String, String> broken = hooks.errors();
        List<ExtensionChange> out = new java.util.ArrayList<>();
        disk.forEach((key, code) -> {
            String scope = key.substring(0, key.indexOf(':'));
            String name = key.substring(key.indexOf(':') + 1);
            String shown = (scope.equals("user") ? "~/.jharness/hooks/" : ".jharness/hooks/") + name + ".js";
            if (loaded.containsKey(key) ? !loaded.get(key).equals(code) : !broken.containsKey(shown)) {
                out.add(new ExtensionChange("hooks", name, scope, "start-only", ""));
            }
        });
        loaded.keySet().stream()
                .filter(k -> !disk.containsKey(k))
                .forEach(k -> out.add(new ExtensionChange(
                        "hooks", k.substring(k.indexOf(':') + 1), k.substring(0, k.indexOf(':')), "start-only", "")));
        return out;
    }

    private static void readHookFiles(Path dir, String scope, Map<String, String> into) {
        if (!Files.isDirectory(dir, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            return;
        }
        try (var ls = Files.list(dir)) {
            for (Path f : ls.filter(p -> String.valueOf(p.getFileName()).endsWith(".js"))
                    .sorted()
                    .toList()) {
                String fn = String.valueOf(f.getFileName());
                try {
                    // Only what would load is opened: a link could lead to a pipe or a device.
                    boolean plain = Files.isRegularFile(f, java.nio.file.LinkOption.NOFOLLOW_LINKS)
                            && Files.size(f) <= HookRunner.MAX_FILE_BYTES;
                    into.put(
                            scope + ":" + fn.substring(0, fn.length() - 3),
                            plain ? Files.readString(f, java.nio.charset.StandardCharsets.UTF_8) : "");
                } catch (IOException | RuntimeException e) {
                    into.put(scope + ":" + fn.substring(0, fn.length() - 3), "");
                }
            }
        } catch (IOException e) {
            // No hooks to compare.
        }
    }

    /** MCP servers whose settings in {@code ~/.jharness/settings.json} differ from those started. */
    private List<ExtensionChange> mcpChanges(dev.jharness.config.McpSettings next) {
        dev.jharness.config.McpSettings before = mcpSettings;
        List<ExtensionChange> out = new java.util.ArrayList<>();
        for (var cfg : next.servers().values()) {
            var old = before.servers().get(cfg.name());
            if (old == null || !old.equals(cfg)) {
                out.add(new ExtensionChange("mcp", cfg.name(), "", old == null ? "added" : "changed", ""));
            }
        }
        before.servers().keySet().stream()
                .filter(n -> !next.servers().containsKey(n))
                .forEach(n -> out.add(new ExtensionChange("mcp", n, "", "removed", "")));
        return out;
    }

    /** The tool definitions read again, and how they differ; {@code next} is null when they must not be used. */
    private record ToolReload(ToolDefinitions next, List<ExtensionChange> changes) {}

    /** The folders the MCP and language servers in {@code settings} may write. */
    static List<ToolDefinitions.Writes> serverWrites(dev.jharness.config.Settings settings) {
        return ToolDefinitions.serverWrites(settings.mcp(), settings.languageServers());
    }

    /**
     * Puts {@code next} in use as checked against the children running at that moment, in one step; a child started
     * before holds its folders by then, and one started after runs the checked definitions (BuildOperations refuses a
     * run prepared from replaced ones).
     */
    private void useCheckedTools(ToolDefinitions next, List<ExtensionChange> done) {
        // Checked against the children running now and put in use as one step.
        ToolDefinitions again = buildOps.useTools(next, held -> {
            List<ToolDefinitions.Writes> w = new java.util.ArrayList<>(serverWrites);
            w.addAll(held);
            return next.recheck(home, workspace.root(), w);
        });
        tools = again;
        if (again != next) {
            again.errors().forEach((n, e) -> {
                if (!e.equals(next.errors().get(n))) {
                    done.add(new ExtensionChange("tools", n, "", "broken", e));
                }
            });
        }
    }

    /** The servers' writable folders and those of the background processes still running. */
    private List<ToolDefinitions.Writes> reloadWrites() {
        List<ToolDefinitions.Writes> w = new java.util.ArrayList<>(serverWrites);
        if (buildOps != null) {
            w.addAll(buildOps.runningWrites());
        }
        return w;
    }

    /**
     * The tool definitions as {@link ToolDefinitions#load} reads them now. The project's count only when they did at start,
     * and only while each is the one the user confirmed (D-066); a new or changed one keeps every tool as it is.
     */
    private ToolReload toolChanges() {
        List<ExtensionChange> out = new java.util.ArrayList<>();
        if (projectTools) {
            Map<String, String> confirmed =
                    dev.jharness.security.TrustStore.load(home).confirmedTools(workspace.root());
            List<String> unconfirmed =
                    ToolDefinitions.changed(ToolDefinitions.projectHashes(home, workspace.root()), confirmed);
            if (!unconfirmed.isEmpty()) {
                unconfirmed.forEach(n -> out.add(new ExtensionChange("tools", n, "project", "unconfirmed", "")));
                return new ToolReload(null, out);
            }
        }
        ToolDefinitions next = ToolDefinitions.load(home, workspace.root(), projectTools, reloadWrites());
        ToolDefinitions now = tools;
        for (var d : next.tools().values()) {
            var old = now.tools().get(d.name());
            if (old == null) {
                out.add(new ExtensionChange("tools", d.name(), d.source().wire(), "added", ""));
            } else if (!java.util.Objects.equals(old.hash(), d.hash()) || old.source() != d.source()) {
                out.add(new ExtensionChange("tools", d.name(), d.source().wire(), "changed", ""));
            }
        }
        next.errors().forEach((n, e) -> {
            if (!e.equals(now.errors().get(n))) {
                out.add(new ExtensionChange("tools", n, "", "broken", e));
            }
        });
        for (var d : now.tools().values()) {
            if (!next.tools().containsKey(d.name()) && !next.errors().containsKey(d.name())) {
                out.add(new ExtensionChange("tools", d.name(), d.source().wire(), "removed", ""));
            }
        }
        return new ToolReload(next, out);
    }

    /** The instruction files and the user's {@code JHARNESS.md}, read as a start reads them. */
    private record Instructions(InstructionFiles.Loaded files, String userMd) {}

    private Instructions readInstructions() {
        return new Instructions(
                InstructionFiles.read(files, settings.models().instructions(profile)),
                SystemPrompt.readMemory(home.resolve(".jharness").resolve("JHARNESS.md")));
    }

    private record InstructionReload(Instructions next, List<ExtensionChange> changes) {}

    private InstructionReload instructionChanges(Instructions next) {
        List<ExtensionChange> out = new java.util.ArrayList<>();
        Map<String, String> was = new java.util.LinkedHashMap<>();
        instructions().files().forEach(f -> was.put(f.name(), f.text()));
        Map<String, String> now = new java.util.LinkedHashMap<>();
        next.files().files().forEach(f -> now.put(f.name(), f.text()));
        now.forEach((n, t) -> {
            if (!was.containsKey(n)) {
                out.add(new ExtensionChange("instructions", n, "project", "added", ""));
            } else if (!was.get(n).equals(t)) {
                out.add(new ExtensionChange("instructions", n, "project", "changed", ""));
            }
        });
        was.keySet().stream()
                .filter(n -> !now.containsKey(n))
                .forEach(n -> out.add(new ExtensionChange("instructions", n, "project", "removed", "")));
        String userMd = promptParts == null ? null : promptParts.userMd();
        if (!java.util.Objects.equals(userMd, next.userMd())) {
            out.add(new ExtensionChange(
                    "instructions",
                    "~/.jharness/JHARNESS.md",
                    "user",
                    userMd == null ? "added" : next.userMd() == null ? "removed" : "changed",
                    ""));
        }
        return new InstructionReload(next, out);
    }

    /**
     * What {@code /extensions reload} did now, and whether the rest waits for the main turn to end. The rest (MCP servers,
     * tool definitions, instruction files and the system prompt built from them) ends with an {@code extensions.reloaded}
     * event.
     */
    public record Reload(List<ExtensionChange> now, boolean waits) {
        public Reload {
            now = List.copyOf(now);
        }
    }

    /**
     * {@code /extensions reload} (spec 175, AC-03). Plugins reload at once, as {@code /plugins reload}; hooks are only named,
     * since they load at start. MCP servers, tool definitions and instruction files reload on their own thread, after the main
     * turn when one runs, and publish {@code extensions.reloaded}.
     */
    public Reload reloadExtensions(String by) {
        List<ExtensionChange> now = new java.util.ArrayList<>();
        if (plugins != null) {
            now.addAll(plugins.reload(home, workspace.root(), trusted, by));
        }
        now.addAll(hookChanges());
        Runnable rest = () -> {
            try {
                reloadRest(by);
            } catch (RuntimeException e) {
                try {
                    bus.publish(turns.get(), "extensions.reloaded", reloadFailed(by, String.valueOf(e.getMessage())));
                } catch (RuntimeException closed) {
                    // The session closed meanwhile; nothing is left to tell.
                }
            }
        };
        boolean waits;
        synchronized (this) {
            waits = mainTurns.get() > 0;
            if (waits) {
                pendingReload = rest;
            }
        }
        if (!waits) {
            reloader().execute(rest);
        }
        return new Reload(now, waits);
    }

    /** Runs on the reload thread: MCP servers, tools, instruction files, then the system prompt if any of them changed. */
    private void reloadRest(String by) {
        List<ExtensionChange> done = new java.util.ArrayList<>();
        boolean prompt = false;
        try {
            var next = Settings.userMcp(home);
            var before = mcpSettings;
            if (!mcpChanges(next).isEmpty()) {
                // Before the new servers start, the loaded tools are checked against what they may write; one whose
                // reads lies there is dropped, even when a project tool file waits for confirmation.
                List<ToolDefinitions.Writes> w = new java.util.ArrayList<>(ToolDefinitions.serverWrites(next, null));
                serverWrites.stream()
                        .filter(x -> x.who().startsWith("the language server "))
                        .forEach(w::add);
                serverWrites = List.copyOf(w);
                ToolDefinitions checked = tools.recheck(home, workspace.root(), reloadWrites());
                if (checked != tools) {
                    checked.errors().forEach((n, e) -> {
                        if (!e.equals(tools.errors().get(n))) {
                            done.add(new ExtensionChange("tools", n, "", "broken", e));
                        }
                    });
                    useCheckedTools(checked, done);
                    prompt = true;
                }
                List<dev.jharness.config.McpSettings.Server> started = new java.util.ArrayList<>();
                for (var e : mcp.reload(before, next).entrySet()) {
                    String[] r = e.getValue();
                    done.add(new ExtensionChange(
                            "mcp", e.getKey(), "", r[1] != null ? "broken" : r[0], r[1] == null ? "" : r[1]));
                    if (!r[0].equals("removed") && next.servers().get(e.getKey()) != null) {
                        started.add(next.servers().get(e.getKey()));
                    }
                }
                // Spec 193: a new or changed server's short secrets are named as at start.
                publishShortSecrets(bus, turns, tooShort(mcpSecretNames(started), childSecrets));
                mcpSettings = next;
                prompt = true;
            }
        } catch (ConfigException e) {
            done.add(new ExtensionChange("mcp", "servers", "", "broken", e.getMessage()));
        }
        ToolReload t = toolChanges();
        done.addAll(t.changes());
        if (t.next() != null && !t.changes().isEmpty()) {
            useCheckedTools(t.next(), done);
            prompt = true;
        }
        InstructionReload ir = instructionChanges(readInstructions());
        done.addAll(ir.changes());
        String tail = toolsText(buildOps, mcp) + functions.prompt() + skills.prompt();
        boolean rebuilt = false;
        if (promptParts != null) {
            String before =
                    SystemPrompt.build(promptParts.contextJson(), instructions().files(), promptParts.userMd(), agent)
                            + promptParts.tail();
            String after = SystemPrompt.build(
                            promptParts.contextJson(),
                            ir.next().files().files(),
                            ir.next().userMd(),
                            agent)
                    + tail;
            if (prompt || !ir.changes().isEmpty() || !after.equals(before)) {
                InstructionFiles.Loaded was = instructions();
                instructions = ir.next().files();
                promptParts =
                        new PromptParts(promptParts.contextJson(), ir.next().userMd(), tail);
                loop.useSystem(after);
                subagents.usePromptText(ir.next().userMd(), toolsText(buildOps, mcp));
                rebuilt = !after.equals(before);
                if (!ir.changes().isEmpty()) {
                    var ev = instructionsEvent(instructions).put("profile", profile == null ? "" : profile);
                    var w = ev.putArray("before");
                    was.listed().forEach(w::add);
                    bus.publish(turns.get(), "instructions.changed", ev);
                }
            }
        }
        var ev = Json.object().put("by", by).put("prompt", rebuilt);
        var cs = ev.putArray("changes");
        done.forEach(c -> cs.addObject()
                .put("kind", c.kind())
                .put("name", c.name())
                .put("scope", c.scope())
                .put("what", c.what())
                .put("detail", c.detail()));
        bus.publish(turns.get(), "extensions.reloaded", ev);
    }

    private static com.fasterxml.jackson.databind.node.ObjectNode reloadFailed(String by, String error) {
        var ev = Json.object().put("by", by).put("prompt", false).put("error", error);
        ev.putArray("changes");
        return ev;
    }

    private static String capital(String s) {
        return s.isEmpty() ? s : Character.toUpperCase(s.charAt(0)) + s.substring(1);
    }

    /** Tests: the main turns counted as running. */
    java.util.concurrent.atomic.AtomicInteger mainTurnsForTest() {
        return mainTurns;
    }

    /** Tests: a main turn ended. */
    void turnEndedForTest() {
        turnEnded();
    }

    /** Tests: waits until the reload thread has run what it was given. */
    boolean awaitReload(java.time.Duration max) throws InterruptedException {
        var done = new java.util.concurrent.CountDownLatch(1);
        reloader().execute(done::countDown);
        return done.await(max.toMillis(), java.util.concurrent.TimeUnit.MILLISECONDS);
    }

    // --- Plugins (spec 128, D-167) -------------------------------------------------------------

    /** One plugin as {@code /plugins} and the browser show it. */
    public record Plugin(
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
            List<com.fasterxml.jackson.databind.JsonNode> calls,
            String waiting,
            String line,
            List<com.fasterxml.jackson.databind.JsonNode> rows,
            List<com.fasterxml.jackson.databind.JsonNode> actions,
            String error) {}

    /** The session's plugins, in name order of loading; empty when none loaded. */
    public List<Plugin> plugins() {
        if (plugins == null) {
            return List.of();
        }
        return plugins.list().stream()
                .map(i -> new Plugin(
                        i.name(),
                        i.scope(),
                        i.description(),
                        i.status(),
                        i.tools(),
                        i.events(),
                        i.runs(),
                        i.allowed(),
                        i.asked(),
                        i.refused(),
                        i.calls(),
                        i.waiting(),
                        i.line(),
                        i.rows(),
                        i.actions(),
                        i.error()))
                .toList();
    }

    /** Plugin folders that didn't load, with why. */
    public Map<String, String> pluginErrors() {
        return plugins == null ? Map.of() : plugins.errors();
    }

    /**
     * The user picks action {@code id} of plugin {@code name} (AC-08): for a {@code send} action, the text to put in the input
     * (nothing is sent); for a {@code run} action, null once {@code onAction} is queued. {@code by} is {@code terminal} or
     * {@code browser}.
     */
    public String pluginAction(String name, String id, String by) {
        if (plugins == null) {
            throw new IllegalArgumentException("No plugins are loaded.");
        }
        PluginRunner.Picked p = plugins.pick(name, id, by);
        return p.kind().equals("send") ? p.text() : null;
    }

    /** {@code /plugins on|off NAME} for this session. */
    public void pluginToggle(String name, boolean on, String by) {
        if (plugins == null) {
            throw new IllegalArgumentException("No plugins are loaded.");
        }
        plugins.toggle(name, on, by);
    }

    /** Spec 128: the project's plugins and the api methods each asks for, for the trust question; nothing runs. */
    public static List<String> projectPlugins(Path home, Path workspace) {
        return PluginLibrary.projectPlugins(home, workspace);
    }

    PluginRunner pluginRunner() {
        return plugins;
    }

    /** Waits until every plugin has run what it was given (security suites and checks); true when they have, or there are none. */
    public boolean awaitPlugins(java.time.Duration max) throws InterruptedException {
        return plugins == null || plugins.awaitIdle(max);
    }

    /** Whether the user can switch to and talk to this subagent. */
    public boolean subagentOpen(String name) {
        return subagents.isOpen(name);
    }

    /** The background subagents still running; {@code /undo} and {@code /rewind} wait for them (spec 027). */
    public List<String> runningSubagents() {
        return subagents.running();
    }

    /** {@code /stop NAME}; false if no running subagent has that name. */
    public boolean stopSubagent(String name) {
        return subagents.stop(name);
    }

    /** {@code /stop all}: the names of the subagents it stopped. */
    public List<String> stopSubagents() {
        return subagents.stopAll();
    }

    /**
     * Spec 148: {@code /close NAME} and the browser's Close: closes an idle subagent, freeing its sandbox.
     *
     * @param reason where the user closed it, such as {@code /close} or {@code browser}
     * @return the line to show
     * @throws IllegalArgumentException for an unknown, running or talked-to subagent
     */
    public String closeSubagent(String name, String reason) {
        return subagents.closeByUser(name, reason);
    }

    /** Spec 148: {@code /close idle}: the idle subagents it closed, all but the one the user talks to. */
    public List<String> closeIdleSubagents(String reason) {
        return subagents.closeIdleByUser(reason);
    }

    public EventBus bus() {
        return bus;
    }

    /** Spec 164: a duration such as {@code 2.1 s}, as check lines show it. */
    public static String seconds(long ms) {
        return Checks.seconds(ms);
    }

    /** Spec 164: {@code /checks}: the configured checks and their last results, or null when none are set. */
    public java.util.List<String> describeChecks() {
        Checks c = loop.checks();
        return c == null ? null : c.describe();
    }

    /** Spec 164: {@code /checks on|off} for this session; false when no checks are set. */
    public boolean checksOn(boolean on) {
        Checks c = loop.checks();
        if (c == null) {
            return false;
        }
        c.turn(on, "user");
        return true;
    }

    /** Spec 166: {@code /lsp}: the language servers, their state and their last diagnostics. */
    public java.util.List<String> describeLanguageServers() {
        return lsp == null ? java.util.List.of("Language servers aren't set up in this session.") : lsp.describe();
    }

    /** Spec 166: {@code /lsp on|off} for this session; off stops the running servers. */
    public void languageServersOn(boolean on) {
        if (lsp != null) {
            lsp.turn(on, "user");
        }
    }

    /**
     * Spec 214 (D-252): no agent of this session sends another model request once {@code stop} says so; each turn
     * ends with {@code stopped}. Subagents started after this call share it.
     */
    public void gateRequests(java.util.function.BooleanSupplier stop) {
        loop().useRequestGate(stop);
    }

    public AgentLoop loop() {
        return loop;
    }

    /** The files a prompt mentions with {@code @path}, read under the file policy (spec 040). */
    public Mentions.Result mentions(String prompt) {
        return Mentions.attach(prompt, files, Mentions.budget(loop.provider().contextWindow()));
    }

    /** Tab completion for an {@code @path} word (spec 040). */
    public java.util.List<String> completeMention(String word) {
        return Mentions.complete(word, files);
    }

    /** One user turn with its {@code @path} mentions attached (spec 040). */
    public TurnResult turn(String prompt, java.util.function.Consumer<String> onDelta) {
        mainTurns.incrementAndGet();
        try {
            return loop.turn(prompt, mentions(prompt), onDelta);
        } finally {
            turnEnded();
        }
    }

    public Workspace workspace() {
        return workspace;
    }

    /** Spec 137: HEAD as last read; null outside a git working tree. */
    private volatile GitHead.Head head;

    private volatile java.util.concurrent.ScheduledExecutorService branchTimer;
    /** Spec 137: its own lock, not the session's, since a check publishes and subscribers may take other locks. */
    private final Object branchLock = new Object();

    /** Spec 137: the workspace's branch or detached commit as last read, or null outside git. */
    public GitHead.Head gitHead() {
        return head;
    }

    /**
     * Spec 137: reads HEAD again and publishes {@code git.branch} when it changed; true then. Reads two small files at
     * most and starts no process, so a timer can call it often.
     */
    public boolean checkBranch() {
        synchronized (branchLock) {
            GitHead.Head now = GitHead.read(workspace.root());
            GitHead.Head before = head;
            if (java.util.Objects.equals(now, before)) {
                return false;
            }
            head = now;
            bus.publish(
                    turns.get(),
                    "git.branch",
                    Json.object()
                            .put("branch", now == null ? null : now.name())
                            .put("detached", now != null && now.detached())
                            .put("before", before == null ? null : before.name()));
            return true;
        }
    }

    /**
     * Spec 137: keeps the branch current while a person watches: every {@code every}, for a {@code git switch} run outside
     * JHarness, and right after each of the agents' {@code api.git} calls. Off in {@code -p}; stops when the session closes.
     */
    public void watchBranch(java.time.Duration every) {
        java.util.concurrent.ScheduledExecutorService timer;
        synchronized (branchLock) {
            if (branchTimer != null) {
                return;
            }
            timer = java.util.concurrent.Executors.newSingleThreadScheduledExecutor(
                    Thread.ofPlatform().name("jharness-branch").daemon(true).factory());
            branchTimer = timer;
        }
        Runnable check = () -> {
            try {
                checkBranch();
            } catch (RuntimeException e) {
                // The next check tries again.
            }
        };
        var _ = timer.scheduleWithFixedDelay(
                check, every.toMillis(), every.toMillis(), java.util.concurrent.TimeUnit.MILLISECONDS);
        // Checked on the timer's thread, not the publisher's: an event published from a subscriber would reach the
        // later subscribers before the one that caused it.
        bus.subscribe(e -> {
            if (e.type().equals("api.call") && e.body().path("api").asText().equals("git") && !timer.isShutdown()) {
                try {
                    timer.execute(check);
                } catch (java.util.concurrent.RejectedExecutionException x) {
                    // Closing.
                }
            }
        });
    }

    public Path logPath() {
        return log.path();
    }

    /** Spec 206: the model body log's path when the current profile logs bodies, else null. */
    public Path bodyLogPath() {
        String p = profile;
        ModelProfile mp =
                p == null || bodies == null ? null : settings.models().all().get(p);
        return mp != null && mp.logBodies() ? bodies.path() : null;
    }

    private volatile String contextNotice;

    /** Spec 066: a line about the model's context window for the start or /model, or null. */
    public String contextNotice() {
        return contextNotice;
    }

    private ToolDefinitions.Updates toolUpdates = new ToolDefinitions.Updates(List.of(), List.of());

    /** Shipped tools the user lacks or has changed, reported once per shipped version (spec 060). */
    public ToolDefinitions.Updates toolUpdates() {
        return toolUpdates;
    }

    /** The saved session this one resumed or forked (spec 043), or null for a new one. */
    public SessionState.Resume resumed() {
        return resumed;
    }

    /** Spec 111: the runner for dictation's whisper-cli, in the session's child sandbox. */
    public ProcessRunner dictationRunner() {
        return dictationRunner;
    }

    /** The children's private temporary folder ({@code TMPDIR}), deleted with the session. */
    public Path childTmp() {
        return childTmp;
    }

    /** The home folder whose {@code .jharness/} this session uses. */
    public Path home() {
        return home;
    }

    private dev.jharness.config.Themes.Resolved theme;

    /** Spec 121: the theme {@code ui.theme} names, or {@code default} with the reason when it is missing or broken. */
    public dev.jharness.config.Themes.Resolved theme() {
        return theme;
    }

    public Settings settings() {
        return settings;
    }

    /**
     * Stops the main agent's turn and every subagent, for good: the program is ending. {@link #close} then finds nothing
     * that starts another process.
     */
    public void stopWork() {
        loop.cancel();
        subagents.stopAll();
    }

    private final Object closing = new Object();
    private boolean closed;

    /** Closes the session once; a second caller waits until the first has. */
    @Override
    public void close() throws IOException {
        synchronized (closing) {
            if (!closed) {
                closed = true;
                closeAll();
            }
        }
    }

    private void closeAll() throws IOException {
        // Not under branchLock: a check holding it may be publishing; shutdownNow only interrupts it.
        var timer = branchTimer;
        if (timer != null) {
            timer.shutdownNow();
        }
        if (plugins != null) {
            plugins.close();
        }
        var rl = reloader;
        if (rl != null) {
            // Spec 175: a reload still running ends before the servers and the log it reports to close.
            rl.shutdownNow();
            try {
                if (!rl.awaitTermination(5, java.util.concurrent.TimeUnit.SECONDS)) {
                    bus.publish(
                            turns.get(),
                            "extensions.reloaded",
                            reloadFailed("closing", "the session closed during a reload"));
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        subagents.closeAll();
        // Spec 092: background processes end with the session, before its proxy and temp folder go.
        BuildOperations b = buildOps;
        if (b != null) {
            b.close();
        }
        if (modelHelper != null) {
            modelHelper.close();
        }
        if (hooks != null) {
            hooks.close();
        }
        if (mcp != null) {
            mcp.close();
        }
        // Spec 166: every language server stops with the session, its process tree with it.
        if (lsp != null) {
            lsp.close();
        }
        isolate.close();
        if (proxy != null) {
            stopProxy(proxy);
        }
        if (temp != null) {
            temp.close();
        }
        if (bodies != null) {
            bodies.close();
        }
        log.close();
    }

    private static final java.nio.file.attribute.FileAttribute<?> OWNER_ONLY =
            java.nio.file.attribute.PosixFilePermissions.asFileAttribute(
                    java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"));
}
