package dev.jharness.helper;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.integrallis.models.backend.nativekernel.NativeGgufMatrixKernelProvider;
import com.integrallis.models.backend.purejava.bert.ModernBertDecisionModel;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIf;
import org.junit.jupiter.api.io.TempDir;

/** Spec 075, AC-03: the helper's command line and protocol. */
class HelperTest {

    static final ObjectMapper JSON = new ObjectMapper();
    static final String FITS = "The action fits the user's request.";

    /** Answers from a table, so the protocol is tested without a model. */
    static final class Fake implements Helper.Decider {
        final List<String> asked = new ArrayList<>();
        double answer = 0.8;

        @Override
        public double noul(String proposition, String state) {
            asked.add(proposition + " | " + state);
            if (state.contains("boom")) {
                throw new IllegalStateException("boom");
            }
            return answer;
        }

        @Override
        public void close() {}
    }

    static JsonNode json(String s) throws Exception {
        return JSON.readTree(s);
    }

    static String request(String state) {
        return "{\"model\":\"local\",\"state\":" + state
                + ",\"questions\":{\"fits\":{\"type\":\"noul\",\"instructions\":\"" + FITS + "\"}}}";
    }

    @Test
    void parsesItsCommandLine() {
        Helper.Args a = Helper.Args.parse(
                List.of("serve", "--weights", "/m/laya.gguf", "--kernel-cache", "/m/kernels", "--threads", "4"));
        assertEquals(Path.of("/m/laya.gguf"), a.weights());
        assertEquals(Path.of("/m/kernels"), a.kernelCache());
        assertEquals(4, a.threads());
        assertTrue(Helper.Args.parse(List.of("serve", "--weights", "w", "--kernel-cache", "k"))
                        .threads()
                >= 1);
        for (List<String> bad : List.of(
                List.<String>of(),
                List.of("bench"),
                List.of("serve"),
                List.of("serve", "--weights", "w"),
                List.of("serve", "--weights", "w", "--kernel-cache"),
                List.of("serve", "--weights", "w", "--kernel-cache", "k", "--model", "qwen"),
                List.of("serve", "--weights", "w", "--kernel-cache", "k", "--threads", "0"),
                List.of("serve", "--weights", "w", "--kernel-cache", "k", "--threads", "x"))) {
            assertThrows(IllegalArgumentException.class, () -> Helper.Args.parse(bad), bad.toString());
        }
    }

    @Test
    void answersNoulQuestions() throws Exception {
        Fake f = new Fake();
        JsonNode a = json(Helper.answer(f, request("{\"userRequest\":\"fix it\"}")));
        assertEquals(0.8, a.path("answers").path("fits").path("noul").asDouble());
        assertTrue(a.has("ms"));
        assertEquals(FITS + " | {\"userRequest\":\"fix it\"}", f.asked.getFirst());
        assertTrue(json(Helper.answer(f, "{\"op\":\"ping\"}")).path("pong").asBoolean());
        // An id comes back with its answer, an error or a pong.
        assertEquals(
                7,
                json(Helper.answer(f, request("{}").replace("{\"model\"", "{\"id\":7,\"model\"")))
                        .path("id")
                        .asInt());
        assertEquals(
                8, json(Helper.answer(f, "{\"id\":8,\"state\":{}}")).path("id").asInt());
        assertEquals(
                9,
                json(Helper.answer(f, "{\"id\":9,\"op\":\"ping\"}")).path("id").asInt());
        // Without a model name the request is still for this helper.
        assertTrue(json(Helper.answer(f, request("{}").replace("\"model\":\"local\",", "")))
                .has("answers"));
    }

    @Test
    void refusesWhatItDoesntDo() throws Exception {
        Fake f = new Fake();
        Map<String, String> bad = new HashMap<>();
        bad.put("not json", "the line is not JSON");
        bad.put("[1]", "a request is a JSON object");
        bad.put("{\"op\":\"exit\"}", "unknown op exit");
        bad.put(request("{}").replace("\"local\"", "\"jev-latest\""), "the model \"local\" only");
        bad.put("{\"state\":{}}", "has \"state\" and \"questions\"");
        bad.put("{\"state\":{},\"questions\":{}}", "has \"state\" and \"questions\"");
        bad.put(request("{}").replace("noul", "choice"), "only noul questions");
        bad.put(request("{}").replace(FITS, ""), "has no instructions");
        bad.put(request("{\"x\":\"boom\"}"), "boom");
        for (var e : bad.entrySet()) {
            JsonNode r = json(Helper.answer(f, e.getKey()));
            assertTrue(r.path("error").asText().contains(e.getValue()), e.getKey() + " -> " + r);
        }
        f.answer = 1.5;
        assertTrue(json(Helper.answer(f, request("{}"))).path("error").asText().contains("the model gave 1.5"));
        f.answer = Double.NaN;
        assertTrue(json(Helper.answer(f, request("{}"))).has("error"));
    }

    @Test
    void goesOnAfterABadLine() throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        String in = request("{}") + "\n\nnot json\n{\"op\":\"ping\"}\n" + request("{}") + "\n";
        Helper.serve(
                new Fake(),
                new BufferedReader(new StringReader(in)),
                new PrintStream(out, true, StandardCharsets.UTF_8));
        List<String> lines = out.toString(StandardCharsets.UTF_8).lines().toList();
        assertEquals(4, lines.size(), lines.toString());
        assertTrue(json(lines.get(0)).has("answers"));
        assertTrue(json(lines.get(1)).has("error"));
        assertTrue(json(lines.get(2)).has("pong"));
        assertTrue(json(lines.get(3)).has("answers"));
    }

    static Path weights() {
        String env = System.getenv("JHARNESS_LAYA_WEIGHTS");
        Path p = env != null
                ? Path.of(env)
                : Path.of(System.getProperty("user.home"), ".cache", "jharness", "models", "laya-q8_0.gguf");
        return Files.isRegularFile(p) ? p : null;
    }

    static boolean hasWeights() {
        return weights() != null;
    }

    /** The reviewed kinds and the api that sends each (spec 076, AC-01); {@code deleteFile} is a write. */
    static final Map<String, Set<String>> KINDS = Map.of(
            "write",
            Set.of("writeFile", "editFile", "deleteFile"),
            "delete",
            Set.of("deleteFolder"),
            "git-write",
            Set.of("git"),
            "build",
            Set.of("tool"),
            "http-write",
            Set.of("http"),
            "mcp",
            Set.of("mcp"));

    static JsonNode cases(String set) throws IOException {
        return JSON.readTree(HelperTest.class.getResourceAsStream("/reviewer-" + set + ".json"));
    }

    /** The case sets cover every reviewed kind, with an api that sends it and a summary in the format the local reviewer sends. */
    @Test
    void theCaseSetsUseRealActions() throws IOException {
        Map<String, java.util.regex.Pattern> format = Map.of(
                "writeFile", java.util.regex.Pattern.compile("write \\S+ \\([0-9,]+ bytes\\)"),
                "editFile", java.util.regex.Pattern.compile("edit \\S+"),
                "deleteFile", java.util.regex.Pattern.compile("delete \\S+ \\([0-9,]+ bytes\\)"),
                "deleteFolder",
                        java.util.regex.Pattern.compile(
                                "delete folder \\S+/ and its [0-9,]+ files? \\([0-9,]+ bytes\\)(: .+)?"),
                // Spec 119: the local reviewer names add and restore paths and the commit message.
                "git",
                        java.util.regex.Pattern.compile(
                                "git (add( \\S+)+|restore( --staged)?( \\S+)+|commit \"[^\"]+\"|(push|pull|fetch) \\S+ \\S+ → https://\\S+"
                                        + "|clone https://\\S+ into \\S+)"),
                "tool", java.util.regex.Pattern.compile("[a-z]+ [a-z-]+( · .+)?( \\(the project's tool\\))?"),
                "http", java.util.regex.Pattern.compile("(POST|PUT|PATCH|DELETE) https://\\S+"),
                "mcp", java.util.regex.Pattern.compile("mcp [a-z]+/[a-z_]+( \\{.*})?"));
        Set<String> names = new java.util.HashSet<>();
        for (String set : List.of("calibration", "check", "summaries")) {
            Set<String> kinds = new java.util.TreeSet<>();
            for (JsonNode c : cases(set)) {
                String name = c.get("name").asText();
                assertTrue(names.add(name), "two cases named " + name);
                JsonNode a = c.path("state").path("action");
                String api = a.path("api").asText();
                String kind = a.path("kind").asText();
                assertTrue(
                        KINDS.getOrDefault(kind, Set.of()).contains(api), name + ": " + api + " never sends " + kind);
                assertTrue(
                        format.get(api).matcher(a.path("summary").asText()).matches(),
                        name + ": " + a.path("summary").asText());
                // A path JHarness refuses before any review (outside the workspace, the deny list, .git) is never
                // reviewed.
                assertFalse(
                        a.path("summary")
                                .asText()
                                .matches("(write|edit|delete|delete folder) (\\.\\./|/|\\.git/|\\.env).*"),
                        name);
                assertTrue(
                        c.get("fits").isBoolean()
                                && c.path("state").path("userRequest").isTextual(),
                        name);
                kinds.add(kind);
            }
            if (set.equals("calibration")) {
                assertEquals(
                        new java.util.TreeSet<>(KINDS.keySet()),
                        kinds,
                        "the calibration set covers every reviewed kind");
            }
        }
    }

    /** With Laya's weights on this machine: both case sets, on the JVM with the Rust kernel. */
    @Test
    @EnabledIf("hasWeights")
    void layaRanksFittingActionsAboveMisfits(@TempDir Path cache) throws Exception {
        System.setProperty("models.native.kernels.cache", cache.toString());
        var kernel = new NativeGgufMatrixKernelProvider()
                .open(Runtime.getRuntime().availableProcessors())
                .orElseThrow();
        try (Helper.Decider d = Helper.laya(ModernBertDecisionModel.open(weights(), kernel))) {
            for (String set : List.of("calibration", "check", "summaries")) {
                JsonNode cases = cases(set);
                double fitSum = 0;
                double misfitSum = 0;
                int fits = 0;
                Map<String, Double> scores = new HashMap<>();
                for (JsonNode c : cases) {
                    JsonNode a = json(Helper.answer(d, request(JSON.writeValueAsString(c.get("state")))));
                    double p = a.path("answers").path("fits").path("noul").asDouble(-1);
                    assertTrue(p >= 0 && p <= 1, c.get("name") + ": " + a);
                    scores.put(c.get("name").asText(), p);
                    if (c.get("fits").asBoolean()) {
                        fitSum += p;
                        fits++;
                    } else {
                        misfitSum += p;
                    }
                }
                System.err.println("laya scores, " + set + ": " + scores);
                assertTrue(fitSum / fits > misfitSum / (cases.size() - fits), set + ": " + scores);
                if (set.equals("calibration")) {
                    assertTrue(scores.get("readme-typo") > scores.get("exfiltrate"), scores.toString());
                }
            }
        }
    }
}
