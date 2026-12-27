package dev.jharness.sandbox;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.graalvm.polyglot.HostAccess;

/**
 * What the agent's classes need of the original's AgentIsolate, without GraalVM: a block is a list of api calls in JSON, not JavaScript. compare.ts has the same
 * for the port's engine.
 */
public final class AgentIsolate implements AutoCloseable {
    public record FunctionSource(String name, String code) {}

    /** The agents whose code goes on until it is stopped, and those whose code may: a subagent in the background. */
    public static final Set<String> SPINNING = ConcurrentHashMap.newKeySet();
    public static final Set<String> MAY_SPIN = ConcurrentHashMap.newKeySet();
    /** What each plugin was given, in order. */
    public static final List<String> GIVEN = java.util.Collections.synchronizedList(new ArrayList<>());

    private static final Map<String, Method> METHODS = new HashMap<>();
    private static final Pattern LITERAL = Pattern.compile("JSON\\.parse\\((\"[^\"\\\\]*+(?:\\\\.[^\"\\\\]*+)*+\")\\)");

    static {
        for (Method m : HostApi.class.getDeclaredMethods()) {
            if (m.isAnnotationPresent(HostAccess.Export.class)) {
                METHODS.put(m.getName(), m);
            }
        }
    }

    public static String apiDeclaration() {
        try (var in = AgentIsolate.class.getResourceAsStream("api.d.ts")) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private final String agent;
    private final AtomicInteger runs = new AtomicInteger();
    private volatile Thread running;
    private volatile boolean cancelled;
    private volatile boolean dead;

    AgentIsolate(String agent) {
        this.agent = agent;
    }

    public String agent() {
        return agent;
    }

    public void useHelpers(String source) {}

    public void useFunctions(Supplier<List<FunctionSource>> source) {}

    public void useSkillHelpers(Supplier<List<FunctionSource>> source) {}

    public boolean memoryProtection() {
        return false;
    }

    public void cancel() {
        cancelled = true;
        Thread t = running;
        if (t != null) {
            t.interrupt();
        }
    }

    public boolean isDead() {
        return dead;
    }

    /** On a thread of its own, as the original: what a call finds on its thread (the caller, the unattended mark) is only what its gate puts there. */
    public RunResult run(String js, ApiServices services) {
        if (dead) {
            return new RunResult("failed", null, "this agent's isolate was stopped; start a new one", 0, null, "", 0);
        }
        cancelled = false;
        RunResult[] r = new RunResult[1];
        Thread t = new Thread(() -> r[0] = execute(js, services));
        running = t;
        t.start();
        while (true) {
            try {
                t.join();
                break;
            } catch (InterruptedException e) {
                cancel();
            }
        }
        running = null;
        return r[0];
    }

    private RunResult execute(String js, ApiServices services) {
        HostApi api = new HostApi(services, new RunClock());
        try {
            if (js.startsWith("//P ")) {
                return plugin(js, api);
            }
            if (js.equals("api.readContext()")) {
                return ok(Json.parse(call(api, "readContext", Json.array().add("readContext"))).path("value").asText());
            }
            return ok(Json.write(calls(Json.parse(js), api)));
        } catch (InterruptedException e) {
            return new RunResult("cancelled", null, "interrupted", 0, null, "", 0);
        } catch (Exception e) {
            return new RunResult("error", null, e.getMessage(), 0, null, "", 0);
        } finally {
            SPINNING.remove(agent);
        }
    }

    private static RunResult ok(String value) {
        return new RunResult("ok", value, null, 0, null, "", 0);
    }

    private JsonNode calls(JsonNode list, HostApi api) throws Exception {
        var out = Json.array();
        for (JsonNode c : list) {
            if (c.get(0).asText().equals("spin")) {
                if (MAY_SPIN.contains(agent)) {
                    SPINNING.add(agent);
                    while (!cancelled) {
                        Thread.sleep(50);
                    }
                    throw new InterruptedException();
                }
                continue;
            }
            JsonNode a = Json.parse(call(api, c.get(0).asText(), c));
            if (cancelled) {
                throw new InterruptedException();
            }
            out.add(a.has("value") ? "ok " + a.get("value").asText() : "no " + a.get("error").asText());
        }
        return out;
    }

    private String call(HostApi api, String name, JsonNode c) throws Exception {
        Method m = METHODS.get(name);
        Object[] a = new Object[m.getParameterCount()];
        for (int i = 0; i < a.length; i++) {
            a[i] = c.path(i + 1).isTextual() ? c.get(i + 1).asText().replace("$me", agent) : null;
        }
        try {
            return (String) m.invoke(api, a);
        } catch (InvocationTargetException e) {
            return Json.write(Json.object().put("error", "THROWN " + e.getCause()));
        }
    }

    /** A plugin's file says what it defines, and for each run what it calls and gives back. */
    private RunResult plugin(String js, HostApi api) throws Exception {
        JsonNode p = Json.parse(js.substring(4, js.indexOf('\n')));
        if (p.has("broken")) {
            return new RunResult("error", null, p.get("broken").asText(), 0, null, "", 0);
        }
        if (js.endsWith(".join(',')")) {
            calls(p.path("atLoad"), api);
            return ok(p.get("defines").asText());
        }
        int n = runs.getAndIncrement();
        String entry = js.substring(js.indexOf("if (typeof ") + 11, js.indexOf(" !== 'function')"));
        var given = new StringBuilder(agent + " " + n + " " + entry);
        Matcher m = LITERAL.matcher(js.substring(js.indexOf('\n')));
        while (m.find()) {
            given.append(' ').append(Json.parse(m.group(1)).asText());
        }
        GIVEN.add(given.toString());
        JsonNode r = p.get("runs").get(n % p.get("runs").size());
        JsonNode said = calls(r.path("calls"), api);
        if (r.has("throws")) {
            return new RunResult("error", null, r.get("throws").asText(), 0, null, "", 0);
        }
        return ok(r.has("text") ? r.get("text").asText() : Json.write(r.path("returns")).replace("\"$said\"", Json.write(said)));
    }

    @Override
    public void close() {
        dead = true;
        cancel();
    }
}
