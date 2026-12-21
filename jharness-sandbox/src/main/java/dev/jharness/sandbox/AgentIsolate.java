package dev.jharness.sandbox;

import dev.jharness.config.SandboxSettings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.function.Supplier;
import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.Engine;
import org.graalvm.polyglot.HostAccess;
import org.graalvm.polyglot.PolyglotException;
import org.graalvm.polyglot.SandboxPolicy;
import org.graalvm.polyglot.Source;
import org.graalvm.polyglot.Value;

/**
 * One agent's isolate (D-004): one {@link Engine}, a fresh {@link Context} per run, all runs on the
 * agent's own platform thread (D-015). Limits come from the sandbox profile; the policy, host
 * access and thread count are fixed here (constitution Article III).
 */
public final class AgentIsolate implements AutoCloseable {

    static final String SOURCE_NAME = "agent.js";
    static final String HELPERS_NAME = "helpers.js";

    /** Wraps the host object: strings in, strings out, errors become JS errors. */
    private static final String SHIM = """
            (function (h) {
              const call = (name, args) => {
                const r = JSON.parse(h[name](...args));
                if (r.error !== undefined) throw new Error(r.error);
                return r.value;
              };
              const s = (v) => (v === undefined || v === null) ? undefined : (typeof v === 'string' ? v : JSON.stringify(v));
              const t = (v) => v === undefined ? undefined : String(v);
              // Spec 079: each file method also takes one request object; a field it doesn't know is an error.
              const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
              const only = (v, keys) => {
                for (const k of Object.keys(v)) {
                  if (!keys.includes(k)) throw new Error('unknown field "' + k + '"; expected ' + keys.join(', '));
                }
                return v;
              };
              const part = (v) => {
                const c = {};
                for (const k of Object.keys(v)) if (k !== 'path') c[k] = v[k];
                return Object.keys(c).length ? s(c) : undefined;
              };
              // Spec 090: a request object with options after it, as readBytes({path}, {encoding}), gets them merged; a field
              // in both with different values is an error. Other request objects take no further arguments.
              const merged = (name, v, o) => {
                if (o === undefined || o === null) return v;
                if (!obj(o)) throw new Error(name + ': the second argument must be an options object');
                for (const k of Object.keys(o)) {
                  if (k === 'path' || (k in v && v[k] !== o[k])) throw new Error(name + ': "' + k + '" is given twice; put it in one place');
                }
                return Object.assign({}, v, o);
              };
              const alone = (name, v, extra) => {
                if (extra.some((x) => x !== undefined)) throw new Error(name + ' takes its request object alone; put every field in it');
                return v;
              };
              const api = Object.freeze({
                readContext: () => call('readContext', []),
                readFile: (path, opts) => obj(path) ? ((r) => call('readFile', [t(r.path), part(r)]))(merged('readFile', path, opts))
                    : call('readFile', [t(path), s(opts)]),
                readBytes: (path, opts) => obj(path) ? ((r) => call('readBytes', [t(r.path), part(r)]))(merged('readBytes', path, opts))
                    : call('readBytes', [t(path), s(opts)]),
                writeFile: (path, content) => obj(path) ? call('writeFile', [t(only(alone('writeFile', path, [content]), ['path', 'content']).path), t(path.content)])
                    : call('writeFile', [t(path), t(content)]),
                editFile: (path, oldText, newText) => obj(path)
                    ? call('editFile', [t(only(alone('editFile', path, [oldText, newText]), ['path', 'oldText', 'newText']).path), t(path.oldText), t(path.newText)])
                    : call('editFile', [t(path), t(oldText), t(newText)]),
                deleteFile: (path) => call('deleteFile', [t(obj(path) ? only(path, ['path']).path : path)]),
                deleteFolder: (path) => call('deleteFolder', [t(obj(path) ? only(path, ['path']).path : path)]),
                moveFile: (from, to) => obj(from) ? call('moveFile', [t(only(alone('moveFile', from, [to]), ['from', 'to']).from), t(from.to)])
                    : call('moveFile', [t(from), t(to)]),
                stat: (path) => call('stat', [t(obj(path) ? only(path, ['path']).path : path)]),
                help: (name) => call('help', [t(obj(name) ? only(name, ['name']).name : name)]),
                listFiles: (q) => call('listFiles', [s(q)]),
                grep: (q) => call('grep', [s(q)]),
                git: (q) => call('git', [s(q)]),
                tool: (name, q) => call('tool', [t(name), s(q)]),
                tools: () => call('tools', []),
                processes: () => call('processes', []),
                processOutput: (q) => call('processOutput', [obj(q) ? s(only(q, ['id', 'from'])) : t(q)]),
                stopProcess: (id) => call('stopProcess', [t(obj(id) ? only(id, ['id']).id : id)]),
                mcp: (q) => call('mcp', [s(q)]),
                code: (q) => call('code', [s(q)]),
                todos: (list) => call('todos', [list === undefined ? undefined : s(list)]),
                proposePlan: (text) => call('proposePlan', [t(text)]),
                mode: () => call('mode', []),
                commands: () => call('commands', []),
                saveCommand: (q) => call('saveCommand', [s(q)]),
                deleteCommand: (q) => call('deleteCommand', [s(typeof q === 'string' ? {name: q} : q)]),
                requestMount: (q) => call('requestMount', [s(q)]),
                customAgents: () => call('customAgents', []),
                saveAgent: (q) => call('saveAgent', [s(q)]),
                deleteAgent: (q) => call('deleteAgent', [s(typeof q === 'string' ? {name: q} : q)]),
                messageAgent: (q) => call('messageAgent', [s(q)]),
                functions: () => call('functions', []),
                saveFunction: (q) => call('saveFunction', [s(q)]),
                deleteFunction: (q) => call('deleteFunction', [s(typeof q === 'string' ? {name: q} : q)]),
                skills: () => call('skills', []),
                skill: (name, opts) => obj(name) ? call('skill', [t(only(alone('skill', name, [opts]), ['name', 'file']).name), name.file === undefined ? undefined : s({file: name.file})])
                    : call('skill', [t(name), s(opts)]),
                saveSkill: (q) => call('saveSkill', [s(q)]),
                http: (q) => call('http', [s(typeof q === 'string' ? {url: q} : q)]),
                fetch: (q) => call('fetch', [s(typeof q === 'string' ? {url: q} : q)]),
                emit: (e) => call('emit', [s(e)]),
                spawnAgent: (q) => call('spawnAgent', [s(typeof q === 'string' ? {task: q} : q)]),
                models: () => call('models', []),
                // Removed in spec 054 (D-087): a turn never waits for a subagent; its reply starts a new turn.
                waitAgent: () => { throw new Error("api.waitAgent was removed: end your turn instead; a background subagent's reply"
                        + " starts a new turn of yours when it finishes, and the user answers its questions"); },
                agents: () => call('agents', []),
                stopAgent: (name) => call('stopAgent', [t(obj(name) ? only(name, ['name']).name : name)]),
              });
              const text = (v) => v === undefined ? null : (typeof v === 'string' ? v : JSON.stringify(v));
              return [api, text];
            })
            """;

    /**
     * Spec 079: the registry behind {@code fn}. Each function's file is a source of its own that evaluates to a maker; the
     * maker runs (and the file's code with it) the first time a block reads {@code fn.NAME}. A file that didn't parse is
     * kept as its error, thrown when used.
     */
    private static final String FN_REGISTRY = """
            (function () {
              const makers = {}, made = {}, failed = {};
              const fail = (k) => new Error('fn.' + k + ' failed to load: ' + failed[k]);
              return {
                define: (k, make) => { makers[k] = make; },
                broken: (k, why) => { makers[k] = null; failed[k] = String(why); },
                seal: () => {
                  const o = {};
                  for (const k of Object.keys(makers)) {
                    Object.defineProperty(o, k, { enumerable: true, get() {
                      if (failed[k] !== undefined) throw fail(k);
                      if (!(k in made)) {
                        let f;
                        try { f = makers[k](); } catch (e) { failed[k] = (e && e.message) || String(e); throw fail(k); }
                        if (typeof f !== 'function') { failed[k] = 'it declares no function ' + k; throw fail(k); }
                        made[k] = f;
                      }
                      return made[k];
                    } });
                  }
                  // A name that isn't saved says so, instead of "fn.x is not a function".
                  return new Proxy(Object.freeze(o), { get(t, k) {
                    if (typeof k === 'string' && !(k in t) && k !== 'toJSON' && k !== 'then' && k !== 'constructor') {
                      throw new Error('there is no fn.' + k + '; api.functions() lists the saved ones');
                    }
                    return Reflect.get(t, k);
                  } });
                },
              };
            })
            """;

    /** Spec 079: one saved function, by name, with its file's text. */
    public record FunctionSource(String name, String code) {}

    /** The text of {@code api.d.ts}, for the system prompt. */
    public static String apiDeclaration() {
        try (var in = AgentIsolate.class.getResourceAsStream("api.d.ts")) {
            if (in == null) {
                throw new IllegalStateException("api.d.ts is missing from the build");
            }
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    /** The shim's source, for the contract test. */
    static String shim() {
        return SHIM;
    }

    private final String agent;
    private final SandboxSettings.Profile profile;
    private final EventBus bus;
    private final Supplier<Origin> origin;
    private final Engine engine;
    private final boolean memoryProtection;
    private final ExecutorService thread;
    private volatile boolean dead;
    private volatile Context current;
    /** A custom agent's helpers.js, run before every block (spec 025), or null. */
    private volatile String helpers;
    /** Spec 079: the saved functions, read at the start of every block. */
    private volatile Supplier<java.util.List<FunctionSource>> functions = java.util.List::of;
    /** Spec 122: the helpers of the skills this agent loaded, by skill name; read at the start of every block. */
    private volatile Supplier<java.util.List<FunctionSource>> skillHelpers = java.util.List::of;

    AgentIsolate(
            String agent,
            SandboxSettings.Profile profile,
            EventBus bus,
            Supplier<Origin> origin,
            Engine engine,
            boolean memoryProtection) {
        this.agent = agent;
        this.profile = profile;
        this.bus = bus;
        this.origin = origin;
        this.engine = engine;
        this.memoryProtection = memoryProtection;
        this.thread = Executors.newSingleThreadExecutor(
                r -> Thread.ofPlatform().name("agent-" + agent).daemon().unstarted(r));
    }

    public String agent() {
        return agent;
    }

    /** Defines a custom agent's helper functions before every later block (spec 025). */
    public void useHelpers(String source) {
        this.helpers = source;
    }

    /** Spec 079: the functions every later block has as {@code fn}; read again at the start of each block. */
    public void useFunctions(Supplier<java.util.List<FunctionSource>> source) {
        this.functions = source == null ? java.util.List::of : source;
    }

    /** Spec 122: the helpers.js of each skill the agent loaded, defined after the agent's own helpers in every later block. */
    public void useSkillHelpers(Supplier<java.util.List<FunctionSource>> source) {
        this.skillHelpers = source == null ? java.util.List::of : source;
    }

    public boolean memoryProtection() {
        return memoryProtection;
    }

    /** Esc: cancels the running block, if any; the run returns {@code cancelled} (US-2.5). */
    public void cancel() {
        Context c = current;
        if (c != null) {
            try {
                c.close(true);
            } catch (RuntimeException ignored) {
                // Closing a running context from another thread may report the cancel here.
            }
        }
    }

    /** True once the watchdog had to close the engine; the manager then builds a new isolate. */
    public boolean isDead() {
        return dead;
    }

    /** Runs one block of agent JavaScript in a fresh context. Never throws for guest problems. */
    public RunResult run(String js, ApiServices services) {
        if (dead) {
            return new RunResult("failed", null, "this agent's isolate was stopped; start a new one", 0, null, "", 0);
        }
        long t0 = System.nanoTime();
        bus.publish(
                origin.get(),
                "sandbox.run_started",
                Json.object().put("profile", profile.name()).put("agent", agent));
        RunClock clock = new RunClock();
        Capture out = new Capture();
        Future<RunResult> f = thread.submit(() -> execute(js, services, clock, out, t0));
        Watchdog.Outcome w;
        try {
            w = new Watchdog(
                            profile.wallClock(),
                            profile.engineCloseAfter(),
                            profile.failAfter(),
                            step -> bus.publish(
                                    origin.get(),
                                    "sandbox.watchdog",
                                    Json.object()
                                            .put("step", step)
                                            .put(
                                                    "wallClockMs",
                                                    profile.wallClock().toMillis())))
                    .await(f, clock, new Watchdog.Target() {
                        @Override
                        public void closeContext() {
                            Context c = current;
                            if (c != null) {
                                try {
                                    c.close(true);
                                } catch (RuntimeException ignored) {
                                    // Closing a running context from another thread may report the cancel here.
                                }
                            }
                        }

                        @Override
                        public void closeEngine() {
                            dead = true;
                            try {
                                engine.close(true);
                            } catch (RuntimeException ignored) {
                                // As above.
                            }
                        }
                    });
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return finish(new RunResult("cancelled", null, "interrupted", 0, null, out.text(), ms(t0)));
        }
        RunResult r;
        if (w == Watchdog.Outcome.FAILED) {
            dead = true;
            thread.shutdownNow();
            r = new RunResult(
                    "failed",
                    null,
                    "the run did not stop after its wall clock ("
                            + profile.wallClock().toSeconds() + " s); the agent's isolate was stopped",
                    0,
                    null,
                    out.text(),
                    ms(t0));
        } else {
            try {
                r = f.get();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                r = new RunResult("cancelled", null, "interrupted", 0, null, out.text(), ms(t0));
            } catch (ExecutionException e) {
                r = new RunResult("error", null, "host error: " + e.getCause(), 0, null, out.text(), ms(t0));
            }
            if (w != Watchdog.Outcome.FINISHED && !r.status().equals("failed")) {
                r = new RunResult(
                        "cancelled",
                        null,
                        "stopped by the wall-clock watchdog after "
                                + profile.wallClock().toSeconds() + " s",
                        r.line(),
                        "wallClock",
                        r.output(),
                        r.durationMs());
            }
        }
        return finish(r);
    }

    private RunResult finish(RunResult r) {
        if (r.status().equals("limit")) {
            bus.publish(
                    origin.get(),
                    "sandbox.limit_exceeded",
                    Json.object().put("limit", r.limit()).put("message", r.error()));
        }
        var done = Json.object().put("status", r.status()).put("durationMs", r.durationMs());
        if (r.error() != null) {
            done.put("error", r.error()).put("line", r.line());
        }
        bus.publish(origin.get(), "sandbox.run_completed", done);
        return r;
    }

    private RunResult execute(String js, ApiServices services, RunClock clock, Capture out, long t0) {
        Context ctx;
        try {
            ctx = Context.newBuilder("js")
                    .engine(engine)
                    .sandbox(SandboxPolicy.UNTRUSTED)
                    .allowHostAccess(HostAccess.UNTRUSTED)
                    .in(InputStream.nullInputStream())
                    .out(out)
                    .err(out)
                    .option("sandbox.MaxThreads", "1")
                    .options(profile.contextOptions())
                    .build();
        } catch (RuntimeException e) {
            return new RunResult("failed", null, "cannot create a context: " + e.getMessage(), 0, null, "", ms(t0));
        }
        current = ctx;
        try {
            Value pair = ctx.eval(
                            Source.newBuilder("js", SHIM, "jharness-api.js").buildLiteral())
                    .execute(new HostApi(services, clock));
            ctx.getBindings("js").putMember("api", pair.getArrayElement(0));
            Value text = pair.getArrayElement(1);
            ctx.getBindings("js").putMember("fn", functions(ctx));
            String h = helpers;
            if (h != null) {
                try {
                    ctx.eval(Source.newBuilder("js", h, HELPERS_NAME).buildLiteral());
                } catch (PolyglotException e) {
                    RunResult r = fromPolyglot(e, out, t0, profile.values().get("sandbox.MaxCPUTime"));
                    return new RunResult(
                            r.status(),
                            null,
                            "in the agent's helpers.js: " + r.error(),
                            0,
                            r.limit(),
                            r.output(),
                            r.durationMs());
                }
            }
            skillHelpers(ctx, out);
            Value v = ctx.eval(Source.newBuilder("js", js, SOURCE_NAME).buildLiteral());
            Value t = text.execute(v);
            return new RunResult("ok", t.isNull() ? null : t.asString(), null, 0, null, out.text(), ms(t0));
        } catch (PolyglotException e) {
            return fromPolyglot(e, out, t0, profile.values().get("sandbox.MaxCPUTime"));
        } finally {
            current = null;
            try {
                ctx.close(true);
            } catch (RuntimeException ignored) {
                // Already closed by the watchdog.
            }
        }
    }

    /**
     * Spec 122: each loaded skill's helpers, as a source of its own. One that fails says so in the block's output and the
     * block still runs; running out of a limit still ends the block.
     */
    private void skillHelpers(Context ctx, Capture out) {
        java.util.List<FunctionSource> list;
        try {
            list = skillHelpers.get();
        } catch (RuntimeException e) {
            return;
        }
        for (FunctionSource h : list) {
            try {
                ctx.eval(Source.newBuilder("js", h.code(), "skills/" + h.name() + "/helpers.js")
                        .buildLiteral());
            } catch (PolyglotException e) {
                if (e.isResourceExhausted() || e.isCancelled() || e.isInternalError() || e.isExit()) {
                    throw e;
                }
                byte[] note = ("[the skill " + h.name() + "'s helpers.js failed: " + e.getMessage() + "]\n")
                        .getBytes(StandardCharsets.UTF_8);
                out.write(note, 0, note.length);
            }
        }
    }

    /** Spec 079: {@code fn}, with a maker per function; a file that doesn't parse becomes its error. */
    private Value functions(Context ctx) {
        Value reg = ctx.eval(
                        Source.newBuilder("js", FN_REGISTRY, "jharness-fn.js").buildLiteral())
                .execute();
        java.util.List<FunctionSource> list;
        try {
            list = functions.get();
        } catch (RuntimeException e) {
            list = java.util.List.of();
        }
        for (FunctionSource f : list) {
            String js = "(() => {\n" + f.code() + "\n;return typeof " + f.name() + " === 'function' ? " + f.name()
                    + " : undefined;\n})";
            try {
                reg.getMember("define")
                        .execute(
                                f.name(),
                                ctx.eval(Source.newBuilder("js", js, "fn/" + f.name() + ".js")
                                        .buildLiteral()));
            } catch (PolyglotException e) {
                if (e.isResourceExhausted() || e.isCancelled() || e.isInternalError()) {
                    throw e;
                }
                reg.getMember("broken").execute(f.name(), e.getMessage() == null ? "it doesn't parse" : e.getMessage());
            }
        }
        return reg.getMember("seal").execute();
    }

    private static RunResult fromPolyglot(PolyglotException e, Capture out, long t0, String cpuLimit) {
        int line = agentLine(e);
        String msg = e.getMessage() == null ? e.toString() : e.getMessage();
        if (e.isResourceExhausted()) {
            String limit = e.getMessage() == null ? null : limitName(msg);
            if (limit == null || limit.equals("unknown")) {
                // The CPU limit can trip inside the regex engine's backtracking with no message (spec 018, RUN-02).
                // Wall time is at least CPU time, so a run shorter than the limit can't have hit it.
                if (cpuLimit != null
                        && ms(t0)
                                >= dev.jharness.config.Units.parseDuration(cpuLimit)
                                        .toMillis()) {
                    limit = "sandbox.MaxCPUTime";
                    msg = "Maximum CPU time limit of " + cpuLimit + " exceeded.";
                } else {
                    limit = "unknown";
                }
            }
            return new RunResult("limit", null, msg, line, limit, out.text(), ms(t0));
        }
        if (e.isCancelled()) {
            return new RunResult("cancelled", null, msg, line, null, out.text(), ms(t0));
        }
        if (e.isHostException()) {
            return new RunResult("error", null, "host error: " + e.asHostException(), line, null, out.text(), ms(t0));
        }
        return new RunResult("error", null, msg, line, null, out.text(), ms(t0));
    }

    private static final java.util.regex.Pattern AGENT_LINE =
            java.util.regex.Pattern.compile(SOURCE_NAME.replace(".", "\\.") + ":(\\d+)");

    /**
     * The line in the agent's own code where the error happened. Under the UNTRUSTED policy the host
     * stack frames carry no guest locations, so the guest error's {@code stack} (first frame in
     * {@code agent.js}, which skips the api shim) and then the message (syntax errors) are read.
     */
    static int agentLine(PolyglotException e) {
        for (PolyglotException.StackFrame f : e.getPolyglotStackTrace()) {
            if (f.getSourceLocation() != null
                    && SOURCE_NAME.equals(f.getSourceLocation().getSource().getName())) {
                return f.getSourceLocation().getStartLine();
            }
        }
        try {
            Value g = e.getGuestObject();
            if (g != null && g.hasMembers()) {
                Value stack = g.getMember("stack");
                if (stack != null && stack.isString()) {
                    java.util.regex.Matcher m = AGENT_LINE.matcher(stack.asString());
                    if (m.find()) {
                        return Integer.parseInt(m.group(1));
                    }
                }
            }
        } catch (RuntimeException ignored) {
            // The context may already be closed (cancelled runs).
        }
        java.util.regex.Matcher m = AGENT_LINE.matcher(String.valueOf(e.getMessage()));
        return m.find() ? Integer.parseInt(m.group(1)) : 0;
    }

    static String limitName(String msg) {
        String m = msg.toLowerCase(Locale.ROOT);
        if (m.contains("cpu time")) {
            return "sandbox.MaxCPUTime";
        }
        if (m.contains("heap memory limit")) {
            return "sandbox.MaxHeapMemory";
        }
        if (m.contains("garbage-collected heap size exceeded") || m.contains("isolate")) {
            return "engine.MaxIsolateMemory";
        }
        if (m.contains("output stream") || m.contains("error stream")) {
            return m.contains("error stream") ? "sandbox.MaxErrorStreamSize" : "sandbox.MaxOutputStreamSize";
        }
        if (m.contains("ast depth")) {
            return "sandbox.MaxASTDepth";
        }
        if (m.contains("thread")) {
            return "sandbox.MaxThreads";
        }
        return "unknown";
    }

    private static long ms(long t0) {
        return (System.nanoTime() - t0) / 1_000_000;
    }

    @Override
    public void close() {
        dead = true;
        thread.shutdownNow();
        try {
            engine.close(true);
        } catch (RuntimeException ignored) {
            // Already closed.
        }
    }

    /** Console output; the stream limits in the context options cap it. */
    private static final class Capture extends ByteArrayOutputStream {
        synchronized String text() {
            return toString(StandardCharsets.UTF_8);
        }
    }
}
