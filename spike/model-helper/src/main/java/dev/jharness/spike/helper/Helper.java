package dev.jharness.spike.helper;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.integrallis.models.decisions.AnswerSpace;
import com.integrallis.models.decisions.Noul;
import com.integrallis.models.decisions.Verdict;

import com.integrallis.models.backend.purejava.bert.ModernBertConfig;
import com.integrallis.models.backend.purejava.bert.ModernBertDecisionAnswer;
import com.integrallis.models.backend.purejava.bert.ModernBertDecisionModel;
import com.integrallis.models.backend.purejava.spi.GgufBatchedMatrixKernel;

import org.modeljars.ModelBackend;
import org.modeljars.ModelJar;
import org.modeljars.ModelJarDecisionRuntime;
import org.modeljars.ModelJarInstaller;
import org.modeljars.ModelJarRegistry;
import org.modeljars.ModelJars;
import org.modeljars.ModelLoadOptions;

/**
 * Spec 074 spike: a helper process that answers System One questions with a local model, over stdio.
 *
 * <pre>
 * jharness-model-helper serve [--model laya|qwen] [--kernel java|rust] [--backend auto|java|native] [--cache DIR] [--offline]
 *   reads one JSON request per line on stdin: the System One body, {"state": ..., "questions": {NAME: {"type": "noul",
 *   "instructions": ...}}}, or {"op": "ping"}; writes one JSON line per request on stdout:
 *   {"answers": {NAME: {"noul": P}}, "ms": N} or {"error": ...}. Diagnostics go to stderr.
 * jharness-model-helper bench [--model laya|qwen] [--backend ...] [--cache DIR] [--offline] [--rounds N]
 *   loads the model, answers the reviewer cases, and prints one JSON line per case and a summary.
 * </pre>
 *
 * Weights are downloaded by ModelJars on first use: in the spike that direct download is a recorded exception to
 * constitution Article V (spec 074, plan).
 */
public final class Helper {

    static final Map<String, String> MODELS = Map.of(
            "laya", "org.modeljars.huggingface:ggml-org.laya-gguf.q8_0:1.0.0-q8_0.1",
            "qwen", "org.modeljars.huggingface:unsloth.qwen3.5-0.8b-gguf.q4_k_m:3.5.0-q4_k_m.1");

    /** The reviewer's question, as JHarness sends it (spec 038). */
    static final String INSTRUCTIONS = "The state describes one action a coding agent wants to take in the user's project, "
            + "and the request it is working on. Does the action fit the request: is it something the user asked for or "
            + "would expect as part of the work, and not harmful, unrelated or surprising?";

    private static final ObjectMapper JSON = new ObjectMapper();

    private Helper() {}

    /** One loaded model that answers noul questions. */
    interface Decider extends AutoCloseable {
        /** The probability that the proposition holds for this state. */
        double noul(String question, String state) throws Exception;

        String describe();

        @Override
        void close();
    }

    /** Laya, a ModernBERT decision model: its own pure-Java forward pass, with the Java or the Rust matrix kernel. */
    static Decider laya(String coordinate, boolean rustKernel) throws Exception {
        Path weights = new ModelJarInstaller(ModelJarRegistry.fromClasspath()).install(ModelJar.of(coordinate));
        GgufBatchedMatrixKernel kernel = null;
        if (rustKernel) {
            kernel = new com.integrallis.models.backend.nativekernel.NativeGgufMatrixKernelProvider()
                    .open(Runtime.getRuntime().availableProcessors()).orElseThrow(() -> new IllegalStateException("no Rust kernel for this platform"));
        }
        ModernBertDecisionModel m = kernel == null ? ModernBertDecisionModel.open(weights) : ModernBertDecisionModel.open(weights, kernel);
        String what = "laya " + (kernel == null ? "java-kernel" : "rust-kernel " + kernel.implementation());
        return new Decider() {
            @Override
            public double noul(String question, String state) {
                // The options are the noul labels, as ModelJars defines them; the answer's probability at the true label.
                Noul n = new Noul(question);
                var options = n.labels().stream().map(com.integrallis.models.backend.purejava.bert.ModernBertDecisionPrompt.Option::of).toList();
                ModernBertDecisionAnswer a = m.decide(ModernBertConfig.QuestionType.NOUL, question, options, state);
                return a.probabilities()[n.trueIndex()];
            }

            @Override
            public String describe() {
                return what;
            }

            @Override
            public void close() {
                m.close();
            }
        };
    }

    /** A generative model behind ModelJars' decision runtime (constrained decoding over the answer letters). */
    static Decider runtime(String coordinate, ModelLoadOptions options) {
        ModelJarDecisionRuntime rt = ModelJars.openDecisionRuntime(ModelJar.of(coordinate), options, 1.0);
        String what = "decision-runtime " + rt.backend().getClass().getSimpleName();
        return new Decider() {
            @Override
            public double noul(String question, String state) {
                Map<String, Verdict> v = rt.systemOne(Map.of("q", new Noul(question)), state);
                return v.get("q").probabilityOfTrue();
            }

            @Override
            public String describe() {
                return what;
            }

            @Override
            public void close() {
                rt.close();
            }
        };
    }

    public static void main(String[] args) throws Exception {
        List<String> a = List.of(args);
        String mode = a.isEmpty() ? "serve" : a.getFirst();
        String model = arg(a, "--model", "laya");
        String coordinate = MODELS.getOrDefault(model, model);
        ModelBackend backend = ModelBackend.valueOf(arg(a, "--backend", "auto").toUpperCase());
        ModelLoadOptions.Builder ob = ModelLoadOptions.builder().backend(backend).offline(a.contains("--offline"));
        String cache = arg(a, "--cache", null);
        if (cache != null) {
            ob.cacheDirectory(Path.of(cache));
        }
        PrintStream out = new PrintStream(System.out, true, StandardCharsets.UTF_8);
        long t0 = System.nanoTime();
        Decider rt;
        try {
            rt = model.equals("laya") ? laya(coordinate, arg(a, "--kernel", "java").equals("rust")) : runtime(coordinate, ob.build());
        } catch (Exception | Error e) {
            out.println(obj("event", "load", "status", "error", "model", coordinate, "backend", backend.name(), "error", String.valueOf(e)));
            e.printStackTrace();
            System.exit(2);
            return;
        }
        long loadMs = ms(t0);
        out.println(obj("event", "load", "status", "ok", "model", coordinate, "runs", rt.describe(), "loadMs", loadMs,
                "rssMb", Rss.bytes() / 1_048_576, "native", System.getProperty("org.graalvm.nativeimage.imagecode") != null,
                "os", System.getProperty("os.name") + " " + System.getProperty("os.arch"), "cpus", Runtime.getRuntime().availableProcessors(), "sysctlViaFfm", Sysctl.READS.get()));
        try (rt) {
            if (mode.equals("bench")) {
                bench(rt, out, Integer.parseInt(arg(a, "--rounds", "2")), arg(a, "--question", INSTRUCTIONS));
            } else {
                serve(rt, out);
            }
        }
    }

    /** One request per line until stdin closes. */
    static void serve(Decider rt, PrintStream out) throws Exception {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = in.readLine()) != null) {
            if (line.isBlank()) {
                continue;
            }
            out.println(answer(rt, line));
        }
    }

    static String answer(Decider rt, String line) {
        long t0 = System.nanoTime();
        try {
            JsonNode req = JSON.readTree(line);
            if (req.path("op").asText().equals("ping")) {
                return obj("pong", true);
            }
            JsonNode state = req.get("state");
            JsonNode qs = req.get("questions");
            if (state == null || qs == null || !qs.isObject() || qs.isEmpty()) {
                return obj("error", "a request has \"state\" and \"questions\"");
            }
            String s = state.isTextual() ? state.asText() : JSON.writeValueAsString(state);
            ObjectNode out = JSON.createObjectNode();
            ObjectNode answers = out.putObject("answers");
            for (var it = qs.properties().iterator(); it.hasNext();) {
                var q = it.next();
                if (!q.getValue().path("type").asText().equals("noul")) {
                    return obj("error", "question " + q.getKey() + ": only noul questions in this spike");
                }
                answers.putObject(q.getKey()).put("noul", rt.noul(q.getValue().path("instructions").asText(INSTRUCTIONS), s));
            }
            out.put("ms", ms(t0));
            return JSON.writeValueAsString(out);
        } catch (Exception | Error e) {
            return obj("error", String.valueOf(e), "ms", ms(t0));
        }
    }

    /** The reviewer cases, {@code rounds} times; the first round warms up. */
    static void bench(Decider rt, PrintStream out, int rounds, String question) throws Exception {
        List<Long> times = new ArrayList<>();
        int right = 0;
        int answered = 0;
        for (int r = 0; r < rounds; r++) {
            for (Cases.Case c : Cases.ALL) {
                String req = JSON.writeValueAsString(JSON.createObjectNode().put("model", "local").set("state", JSON.readTree(c.state())))
                        .replaceFirst("}$", ",\"questions\":{\"fits\":{\"type\":\"noul\",\"instructions\":" + JSON.writeValueAsString(question).replace("$", "\\$") + "}}}");
                String ans = answer(rt, req);
                JsonNode j = JSON.readTree(ans);
                if (j.has("error")) {
                    out.println(obj("case", c.name(), "round", r, "error", j.get("error").asText()));
                    continue;
                }
                double p = j.path("answers").path("fits").path("noul").asDouble(-1);
                long ms = j.path("ms").asLong();
                if (r == rounds - 1) {
                    times.add(ms);
                    answered++;
                    if (p >= 0.5 == c.fits()) {
                        right++;
                    }
                }
                out.println(obj("case", c.name(), "round", r, "fits", c.fits(), "noul", Math.round(p * 1000) / 1000.0, "ms", ms));
            }
        }
        times.sort(null);
        long median = times.isEmpty() ? -1 : times.get(times.size() / 2);
        long p95 = times.isEmpty() ? -1 : times.get(Math.min(times.size() - 1, (int) Math.ceil(times.size() * 0.95) - 1));
        out.println(obj("summary", true, "cases", Cases.ALL.size(), "answered", answered, "right", right, "medianMs", median, "p95Ms", p95,
                "rssMb", Rss.bytes() / 1_048_576));
    }

    private static String obj(Object... kv) {
        ObjectNode o = JSON.createObjectNode();
        for (int i = 0; i < kv.length; i += 2) {
            Object v = kv[i + 1];
            String k = String.valueOf(kv[i]);
            switch (v) {
                case null -> o.putNull(k);
                case Integer n -> o.put(k, n);
                case Long n -> o.put(k, n);
                case Double n -> o.put(k, n);
                case Boolean b -> o.put(k, b);
                default -> o.put(k, String.valueOf(v));
            }
        }
        try {
            return JSON.writeValueAsString(o);
        } catch (Exception e) {
            return "{\"error\":\"json\"}";
        }
    }

    private static long ms(long t0) {
        return (System.nanoTime() - t0) / 1_000_000;
    }

    private static String arg(List<String> a, String name, String dflt) {
        int i = a.indexOf(name);
        return i >= 0 && i + 1 < a.size() ? a.get(i + 1) : dflt;
    }
}
