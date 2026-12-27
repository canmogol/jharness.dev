package dev.jharness.cli;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.llm.ReplayProvider;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PipedInputStream;
import java.io.PipedOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.jline.terminal.Attributes;
import org.jline.terminal.Size;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;

/** The original's terminal UI with its /view open, for each line {"home", "ws", "replies", "settings"} on stdin; answers with the control link, and ends the session at the next line. */
public final class Browser {
    public static void main(String[] none) throws Exception {
        OwnHome.check();
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        PrintStream answers = System.out;
        System.setOut(System.err);
        for (String line; (line = in.readLine()) != null; ) {
            JsonNode q = Json.parse(line);
            List<String> replies = new ArrayList<>();
            q.get("replies").forEach(r -> replies.add(r.asText()));
            PipedOutputStream keys = new PipedOutputStream();
            var raw = new Attributes();
            raw.setInputFlag(Attributes.InputFlag.ICRNL, false);
            Terminal t = new ExternalTerminal(
                    null, "compare", "xterm-256color", new PipedInputStream(keys), OutputStream.nullOutputStream(), StandardCharsets.UTF_8,
                    Terminal.SignalHandler.SIG_DFL, false, raw, Size.of(200, 50));
            Tui tui = new Tui(t, null, Map.of());
            Path home = Path.of(q.get("home").asText());
            try (Session s = Session.open(
                    home, Path.of(q.get("ws").asText()), Settings.parse(q.get("settings").asText(), "t"),
                    Session.Access.prompter(tui.prompter()).trusted(true).plugins(true).interactive(true),
                    (bus, turns) -> ReplayProvider.ofReplies(replies, bus, turns))) {
                Thread ui = Thread.ofPlatform().daemon().start(() -> {
                    try {
                        tui.run(s);
                    } catch (Exception e) {
                        e.printStackTrace();
                    }
                });
                Thread.sleep(300);
                keys.write("/view\r".getBytes(StandardCharsets.UTF_8));
                keys.flush();
                while (tui.viewer() == null) {
                    Thread.sleep(20);
                }
                answers.write((tui.viewer().controlUrl() + "\n").getBytes(StandardCharsets.UTF_8));
                answers.flush();
                in.readLine();
                keys.write("/exit\r".getBytes(StandardCharsets.UTF_8));
                keys.flush();
                ui.join(20_000);
            }
            answers.write("ended\n".getBytes(StandardCharsets.UTF_8));
            answers.flush();
        }
        System.exit(0);
    }
}
