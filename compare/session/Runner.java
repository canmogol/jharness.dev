package dev.jharness.cli;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import picocli.CommandLine;

/** The original's whole program, once for each line of arguments (a JSON list) on stdin; answers with a line of its exit code and output. */
public final class Runner {
    public static void main(String[] none) throws Exception {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        PrintStream answers = System.out;
        System.setOut(System.err);
        for (String line; (line = in.readLine()) != null; ) {
            JsonNode q = Json.parse(line);
            String[] args = new String[q.size()];
            for (int i = 0; i < args.length; i++) {
                args[i] = q.get(i).asText();
            }
            var out = new ByteArrayOutputStream();
            var err = new ByteArrayOutputStream();
            // Each run is a program of its own: it knows nothing of what a model's server told the last one about its context.
            for (String provider : new String[] {"AnthropicProvider", "OpenAiCompatibleProvider"}) {
                var forget = Class.forName("dev.jharness.llm." + provider).getDeclaredMethod("forgetReported");
                forget.setAccessible(true);
                forget.invoke(null);
            }
            Main m = new Main();
            m.out = new PrintStream(out, true, StandardCharsets.UTF_8);
            m.err = new PrintStream(err, true, StandardCharsets.UTF_8);
            int code = Main.run(m, Map.of(), CommandLine.Help.Ansi.OFF, args);
            answers.write((Json.object()
                                    .put("code", code)
                                    .put("out", out.toString(StandardCharsets.UTF_8))
                                    .put("err", err.toString(StandardCharsets.UTF_8))
                                    .toString()
                            + "\n")
                    .getBytes(StandardCharsets.UTF_8));
            answers.flush();
        }
        System.exit(0);
    }
}
