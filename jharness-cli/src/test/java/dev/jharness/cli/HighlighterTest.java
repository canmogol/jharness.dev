package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.Engine;
import org.graalvm.polyglot.Source;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Spec 127: the TUI's {@link Highlighter} and the browser view's {@code highlight.js} (run in GraalJS with the fake DOM)
 * give the tokens of {@code highlight-vectors.json}, and agree on hostile and oversized input.
 */
class HighlighterTest {

    static Engine engine;
    static Context js;
    static JsonNode vectors;

    @BeforeAll
    static void load() throws IOException {
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        js.eval(Source.create("js", resource(HighlighterTest.class, "fake-dom.js")));
        js.eval(Source.create("js", resource(dev.jharness.web.SessionViewer.class, "highlight.js")));
        js.eval(Source.create("js", resource(dev.jharness.web.SessionViewer.class, "markdown.js")));
        js.eval(
                "js",
                "function tokensJson(text, lang) { return JSON.stringify(JHarnessHighlight.tokens(text, lang)); }");
        vectors = Json.parse(resource(HighlighterTest.class, "highlight-vectors.json"));
    }

    @AfterAll
    static void close() {
        js.close();
        engine.close();
    }

    private static String resource(Class<?> near, String name) throws IOException {
        try (InputStream in = near.getResourceAsStream(name)) {
            assertNotNull(in, name);
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static String javaTokens(String text, String lang) {
        StringBuilder b = new StringBuilder("[");
        for (Highlighter.Token t : Highlighter.tokens(text, lang)) {
            b.append(b.length() > 1 ? "," : "")
                    .append("[")
                    .append(t.start())
                    .append(",")
                    .append(t.end())
                    .append(",\"")
                    .append(t.type())
                    .append("\"]");
        }
        return b.append("]").toString();
    }

    private static String jsTokens(String text, String lang) {
        return js.getBindings("js").getMember("tokensJson").execute(text, lang).asString();
    }

    /** AC-02: both scanners give each vector's tokens. */
    @Test
    void sharedVectors() {
        assertTrue(vectors.size() >= 20, "vectors: " + vectors.size());
        for (JsonNode v : vectors) {
            String want = Json.parse(v.get("tokens").toString()).toString();
            String text = v.get("text").asText();
            String lang = v.get("lang").asText();
            String name = v.get("name").asText();
            assertEquals(want, javaTokens(text, lang), "Java: " + name);
            assertEquals(want, jsTokens(text, lang), "JavaScript: " + name);
        }
    }

    /** AC-02: line by line, with the state carried, gives what the whole text gives; the TUI scans a streamed reply so. */
    @Test
    void linesGiveWhatTheWholeTextGives() {
        for (JsonNode v : vectors) {
            String text = v.get("text").asText();
            String lang = Highlighter.lang(v.get("lang").asText());
            if (lang == null) {
                continue;
            }
            List<Highlighter.Token> got = new ArrayList<>();
            int mode = Highlighter.NORMAL;
            int at = 0;
            for (String line : text.split("\n", -1)) {
                mode = Highlighter.line(line, lang, mode, at, got);
                at += line.length() + 1;
            }
            assertEquals(
                    Highlighter.tokens(text, v.get("lang").asText()),
                    got,
                    v.get("name").asText());
        }
    }

    /**
     * AC-03: input built to make a backtracking matcher slow (unclosed quotes and comments, long runs of escapes) takes linear
     * time in both, and only the first {@link Highlighter#MAX_CHARS} characters are highlighted, the line that crosses them and
     * everything after it plain.
     */
    @Test
    void boundedAndLinear() {
        String[] hostile = {
            "\"\\".repeat(9_000),
            "/*/".repeat(6_000),
            "'''\"\"\"`".repeat(2_500),
            "a(".repeat(9_000),
            "1e+".repeat(6_000),
            " ".repeat(19_000) + "x(",
            "#".repeat(19_000)
        };
        for (String lang : List.of("js", "java", "python", "sh", "json", "diff")) {
            for (String h : hostile) {
                long t0 = System.nanoTime();
                String java = javaTokens(h, lang);
                String script = jsTokens(h, lang);
                assertEquals(java, script, lang + " " + h.substring(0, 6));
                assertTrue(System.nanoTime() - t0 < 5_000_000_000L, "slow: " + lang + " " + h.substring(0, 6));
            }
        }
        String line = "let x = 1;\n";
        String big = line.repeat(Highlighter.MAX_CHARS / line.length() + 50);
        List<Highlighter.Token> tokens = Highlighter.tokens(big, "js");
        assertFalse(tokens.isEmpty());
        assertTrue(tokens.getLast().end() <= Highlighter.MAX_CHARS, "nothing past the cap");
        assertTrue(tokens.getLast().start() > Highlighter.MAX_CHARS - 2 * line.length(), "every line up to the cap");
        assertEquals(javaTokens(big, "js"), jsTokens(big, "js"));
        assertEquals(
                "[]",
                javaTokens("x".repeat(Highlighter.MAX_CHARS + 1) + " let", "js"),
                "one line past the cap stays plain");
    }

    /** AC-04: a fenced block in a known language shows as spans whose text is the code's; markup in it stays text. */
    @Test
    void browserSpansAreText() {
        String html = js.getBindings("js")
                .getMember("md")
                .execute("```js\nconst s = \"<img src=x onerror=alert(1)>\"; // hi\n```")
                .asString();
        assertEquals(
                "<pre class=\"code\" lang=\"js\"><code><span class=\"tok-keyword\">const</span> s = "
                        + "<span class=\"tok-string\">\"&lt;img src=x onerror=alert(1)&gt;\"</span>; <span class=\"tok-comment\">// hi</span></code></pre>",
                html);
        assertEquals(
                "<pre class=\"code\" lang=\"rust\"><code>let x = 1;</code></pre>",
                js.getBindings("js")
                        .getMember("md")
                        .execute("```rust\nlet x = 1;\n```")
                        .asString(),
                "another language stays plain");
        assertEquals(
                "<pre class=\"code\"><code>let x = 1;</code></pre>",
                js.getBindings("js")
                        .getMember("md")
                        .execute("```\nlet x = 1;\n```")
                        .asString(),
                "an unlabelled block stays plain");
    }
}
