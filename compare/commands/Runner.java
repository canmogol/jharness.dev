package dev.jharness.cli;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.jline.terminal.impl.DumbTerminal;
import picocli.CommandLine;

/** The original's program, once for each line on stdin, {"args": […], "color": …, "typed": … or null}; answers with a line of its exit code and output. */
public final class Runner {
    public static void main(String[] none) throws Exception {
        OwnHome.check();
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        PrintStream answers = System.out;
        System.setOut(System.err);
        for (String line; (line = in.readLine()) != null; ) {
            JsonNode q = Json.parse(line);
            String[] args = new String[q.get("args").size()];
            for (int i = 0; i < args.length; i++) {
                args[i] = q.get("args").get(i).asText();
            }
            var out = new ByteArrayOutputStream();
            var err = new ByteArrayOutputStream();
            Main m = new Main();
            m.out = new PrintStream(out, true, StandardCharsets.UTF_8);
            m.err = new PrintStream(err, true, StandardCharsets.UTF_8);
            if (!q.get("typed").isNull()) {
                m.terminal = new DumbTerminal(
                        new ByteArrayInputStream(q.get("typed").asText().getBytes(StandardCharsets.UTF_8)), new ByteArrayOutputStream());
            }
            // A view ends as soon as it has printed what there is.
            ViewCommand.started = (v, stop) -> {
                try {
                    Thread.sleep(300);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                stop.countDown();
            };
            var ansi = q.get("color").asBoolean() ? CommandLine.Help.Ansi.ON : CommandLine.Help.Ansi.OFF;
            int code = Main.run(m, Map.of(), ansi, args);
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
