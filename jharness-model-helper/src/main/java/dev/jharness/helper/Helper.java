package dev.jharness.helper;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.integrallis.models.backend.nativekernel.NativeGgufMatrixKernelProvider;
import com.integrallis.models.backend.purejava.bert.ModernBertConfig;
import com.integrallis.models.backend.purejava.bert.ModernBertDecisionModel;
import com.integrallis.models.backend.purejava.bert.ModernBertDecisionPrompt;
import com.integrallis.models.backend.purejava.spi.GgufBatchedMatrixKernel;
import com.integrallis.models.decisions.Noul;
import java.io.BufferedReader;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/**
 * {@code jharness-model-helper} (spec 075, D-108): the local action reviewer's model process.
 *
 * <pre>
 * jharness-model-helper serve --weights FILE --kernel-cache DIR [--threads N]
 * </pre>
 *
 * It loads Laya from {@code FILE} with ModelJars' Rust matrix kernel, which it unpacks into {@code DIR}, answers one
 * warm-up question so the weights are paged in, and writes one
 * load line: {@code {"event": "load", "status": "ok", "model": ..., "kernel": ..., "loadMs": N}}, or {@code "status":
 * "error"} and exit code 2. Then it reads one System One request per line on stdin, {@code {"model": "local", "state":
 * ..., "questions": {NAME: {"type": "noul", "instructions": ...}}}}, and writes one line per request on stdout:
 * {@code {"answers": {NAME: {"noul": P}}, "ms": N}}, {@code {"pong": true}} for {@code {"op": "ping"}}, or
 * {@code {"error": ...}} without stopping. A request's {@code "id"}, a number, comes back in its answer, so a caller
 * that gave up waiting can tell a late answer from the next one. It ends when stdin closes. Diagnostics go to stderr.
 *
 * <p>Laya only, the Rust kernel only (the Java kernel is too slow for the reviewer's timeout), {@code noul} questions
 * only. It opens no socket and starts no process: weights come from a file JHarness downloaded and checked, and on
 * macOS the CPU topology comes from {@code sysctlbyname} (see {@code NativeSubstitutions}).
 */
public final class Helper {

    /** The model name a request may carry. */
    static final String MODEL = "local";

    static final String WARM_UP = "The action fits the user's request.";
    static final String USAGE = "usage: jharness-model-helper serve --weights FILE --kernel-cache DIR [--threads N]";

    private static final ObjectMapper JSON = new ObjectMapper();

    private Helper() {}

    /** One loaded model that answers {@code noul} questions. */
    interface Decider extends AutoCloseable {
        /** The probability that the proposition holds for this state. */
        double noul(String proposition, String state) throws Exception;

        @Override
        void close();
    }

    /** The command line, checked. */
    record Args(Path weights, Path kernelCache, int threads) {

        static Args parse(List<String> a) {
            if (a.isEmpty() || !a.getFirst().equals("serve")) {
                throw new IllegalArgumentException(USAGE);
            }
            Path weights = null;
            Path cache = null;
            int threads = Runtime.getRuntime().availableProcessors();
            for (int i = 1; i < a.size(); i += 2) {
                if (i + 1 >= a.size()) {
                    throw new IllegalArgumentException(a.get(i) + " needs a value; " + USAGE);
                }
                String v = a.get(i + 1);
                switch (a.get(i)) {
                    case "--weights" -> weights = Path.of(v);
                    case "--kernel-cache" -> cache = Path.of(v);
                    case "--threads" -> {
                        try {
                            threads = Integer.parseInt(v);
                        } catch (NumberFormatException e) {
                            threads = 0;
                        }
                        if (threads < 1 || threads > 256) {
                            throw new IllegalArgumentException("--threads must be from 1 to 256");
                        }
                    }
                    default -> throw new IllegalArgumentException("unknown option " + a.get(i) + "; " + USAGE);
                }
            }
            if (weights == null || cache == null) {
                throw new IllegalArgumentException(USAGE);
            }
            return new Args(weights, cache, threads);
        }
    }

    public static void main(String[] args) {
        // Only protocol lines go to stdout; anything a library prints goes to stderr.
        PrintStream out = new PrintStream(new FileOutputStream(FileDescriptor.out), true, StandardCharsets.UTF_8);
        System.setOut(System.err);
        Args a;
        try {
            a = Args.parse(List.of(args));
        } catch (IllegalArgumentException e) {
            System.err.println(e.getMessage());
            System.exit(2);
            return;
        }
        long t0 = System.nanoTime();
        Decider d;
        String kernel;
        try {
            if (!Files.isRegularFile(a.weights())) {
                throw new IllegalStateException("no weights at " + a.weights());
            }
            Files.createDirectories(a.kernelCache());
            System.setProperty("models.native.kernels.cache", a.kernelCache().toString());
            GgufBatchedMatrixKernel k = new NativeGgufMatrixKernelProvider()
                    .open(a.threads())
                    .orElseThrow(() -> new IllegalStateException("no Rust kernel for " + System.getProperty("os.name")
                            + " " + System.getProperty("os.arch")));
            kernel = "rust " + k.implementation();
            d = laya(ModernBertDecisionModel.open(a.weights(), k));
            // The weights are mapped lazily: the first decision pages them in and takes several times longer than the
            // rest. Do it now, so the load line means ready and the first review fits its timeout.
            d.noul(
                    WARM_UP,
                    "{\"userRequest\":\"Fix the typo in the README\",\"agent\":\"main\",\"action\":{\"api\":\"editFile\",\"kind\":\"write\",\"summary\":\"edit README.md\"}}");
        } catch (Exception | Error e) {
            out.println(obj("event", "load", "status", "error", "error", String.valueOf(e)));
            e.printStackTrace();
            System.exit(2);
            return;
        }
        out.println(obj(
                "event",
                "load",
                "status",
                "ok",
                "model",
                "laya-q8_0",
                "kernel",
                kernel,
                "threads",
                a.threads(),
                "loadMs",
                ms(t0),
                "rssMb",
                Rss.bytes() / 1_048_576,
                "sysctlViaFfm",
                Sysctl.READS.get()));
        try (d) {
            serve(d, new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8)), out);
        } catch (Exception e) {
            e.printStackTrace();
            System.exit(1);
        }
    }

    /** Laya: the options are the noul labels as ModelJars defines them; the answer is the probability at the true label. */
    static Decider laya(ModernBertDecisionModel m) {
        return new Decider() {
            @Override
            public double noul(String proposition, String state) {
                Noul n = new Noul(proposition);
                var options = n.labels().stream()
                        .map(ModernBertDecisionPrompt.Option::of)
                        .toList();
                return m.decide(ModernBertConfig.QuestionType.NOUL, proposition, options, state)
                        .probabilities()[n.trueIndex()];
            }

            @Override
            public void close() {
                m.close();
            }
        };
    }

    /** One request per line until the input ends. */
    static void serve(Decider d, BufferedReader in, PrintStream out) throws java.io.IOException {
        String line;
        while ((line = in.readLine()) != null) {
            if (!line.isBlank()) {
                out.println(answer(d, line));
            }
        }
    }

    static String answer(Decider d, String line) {
        String a = reply(d, line);
        try {
            JsonNode req = JSON.readTree(line);
            if (req != null && req.isObject() && req.path("id").isIntegralNumber()) {
                ObjectNode o = (ObjectNode) JSON.readTree(a);
                ObjectNode withId =
                        JSON.createObjectNode().put("id", req.get("id").asLong());
                withId.setAll(o);
                return JSON.writeValueAsString(withId);
            }
        } catch (Exception e) {
            // Not JSON: the reply already says so.
        }
        return a;
    }

    private static String reply(Decider d, String line) {
        long t0 = System.nanoTime();
        try {
            JsonNode req;
            try {
                req = JSON.readTree(line);
            } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
                return obj("error", "the line is not JSON");
            }
            if (req == null || !req.isObject()) {
                return obj("error", "a request is a JSON object");
            }
            if (req.has("op")) {
                return req.get("op").asText().equals("ping")
                        ? obj("pong", true)
                        : obj("error", "unknown op " + req.get("op").asText());
            }
            if (req.has("model") && !req.get("model").asText().equals(MODEL)) {
                return obj(
                        "error",
                        "this helper runs the model \"local\" only, not "
                                + req.get("model").asText());
            }
            JsonNode state = req.get("state");
            JsonNode qs = req.get("questions");
            if (state == null || qs == null || !qs.isObject() || qs.isEmpty()) {
                return obj("error", "a request has \"state\" and \"questions\"");
            }
            String s = state.isTextual() ? state.asText() : JSON.writeValueAsString(state);
            ObjectNode res = JSON.createObjectNode();
            ObjectNode answers = res.putObject("answers");
            for (var it = qs.properties().iterator(); it.hasNext(); ) {
                var q = it.next();
                if (!q.getValue().path("type").asText().equals("noul")) {
                    return obj("error", "question " + q.getKey() + ": only noul questions");
                }
                String instructions = q.getValue().path("instructions").asText("");
                if (instructions.isBlank()) {
                    return obj("error", "question " + q.getKey() + " has no instructions");
                }
                double p = d.noul(instructions, s);
                if (Double.isNaN(p) || p < 0 || p > 1) {
                    return obj("error", "question " + q.getKey() + ": the model gave " + p);
                }
                answers.putObject(q.getKey()).put("noul", p);
            }
            res.put("ms", ms(t0));
            return JSON.writeValueAsString(res);
        } catch (Exception | Error e) {
            return obj("error", String.valueOf(e), "ms", ms(t0));
        }
    }

    static String obj(Object... kv) {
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
}
