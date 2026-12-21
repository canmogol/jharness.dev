package dev.jharness.testkit;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.sandbox.AgentIsolate;
import dev.jharness.sandbox.ApiServices;
import dev.jharness.sandbox.IsolateManager;
import dev.jharness.sandbox.RunResult;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.PermissionGate;
import dev.jharness.security.Workspace;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Spec 158: isolate timings for the CI benchmarks ({@code jharness-smoke --bench N}). Creates {@code N + 1} isolates
 * one after another with the default {@code main} profile (the first is reported on its own: it pays for the first
 * engine in the process), then runs one small block {@code N + 1} times on one isolate, each in a fresh context. Prints
 * one JSON object with every time in milliseconds; {@code scripts/perf-bench.py} takes the medians.
 */
final class Bench {

    /** The block each run executes: a file read through the api and a little JSON, as an agent step does. */
    static final String BLOCK =
            "const t = api.readFile('a.txt'); JSON.stringify({n: t.length, ok: t.startsWith('hello')})";

    private Bench() {}

    static ObjectNode run(int n, Path tmp) throws IOException, dev.jharness.config.ConfigException {
        if (n < 1) {
            throw new IllegalArgumentException("--bench needs at least 1 run, got " + n);
        }
        Path root = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(root.resolve("a.txt"), "hello from the workspace\n");
        Origin o = Origin.main(1);
        EventBus bus = new EventBus(EventBus.newSessionId());
        IsolateManager isolates =
                new IsolateManager(Settings.parse("{}", "bench").sandbox(), bus, () -> o);

        List<Double> create = new ArrayList<>();
        for (int i = 0; i <= n; i++) {
            long t0 = System.nanoTime();
            AgentIsolate iso = isolates.create("main", "main");
            create.add(ms(System.nanoTime() - t0));
            iso.close();
        }

        ApiServices api = new ApiServices(
                FilePolicy.workspaceOnly(new Workspace(root)), PermissionGate.allowAll(), bus, () -> o, null, null);
        List<Double> run = new ArrayList<>();
        try (AgentIsolate iso = isolates.create("main", "main")) {
            for (int i = 0; i <= n; i++) {
                long t0 = System.nanoTime();
                RunResult r = iso.run(BLOCK, api);
                run.add(ms(System.nanoTime() - t0));
                if (!r.ok() || !r.value().contains("\"ok\":true")) {
                    throw new IllegalStateException("the bench block failed: " + r.forModel());
                }
            }
        }

        ObjectNode out = Json.object().put("bench", "isolates").put("runs", n);
        out.set("createMs", array(create));
        out.set("runMs", array(run));
        return out;
    }

    private static double ms(long nanos) {
        return Math.round(nanos / 10_000.0) / 100.0;
    }

    private static ArrayNode array(List<Double> values) {
        ArrayNode a = Json.array();
        values.forEach(a::add);
        return a;
    }
}
