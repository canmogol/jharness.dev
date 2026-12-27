package dev.jharness.cli;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import dev.jharness.events.Json;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import org.jline.keymap.KeyMap;
import org.jline.reader.Candidate;
import org.jline.reader.EndOfFileException;
import org.jline.reader.LineReader;
import org.jline.reader.Reference;
import org.jline.reader.UserInterruptException;
import org.jline.reader.impl.history.DefaultHistory;
import org.jline.terminal.Attributes;
import org.jline.terminal.Size;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.jline.utils.AttributedString;
import org.jline.utils.NonBlockingReader;
import org.jline.utils.Status;

/**
 * The original's line editor on made-up keys: one case (JSON) for each line of stdin. The editor takes its keys from here, so each time it waits for the next
 * one it is at rest: then its text, its cursor and what it wrote since are kept, and the next step begins.
 */
public final class Editor {

    /** Gives a step's keys, and nothing within any time once they are read. */
    static final class Steps extends NonBlockingReader {
        final StringBuilder keys = new StringBuilder();
        java.util.function.BooleanSupplier next = () -> false;

        @Override
        protected int read(long timeout, boolean isPeek) {
            while (keys.isEmpty()) {
                // A peek waits for more of a sequence; a read of 100 ms is the editor waiting for a key.
                if (isPeek) {
                    return READ_EXPIRED;
                }
                if (!next.getAsBoolean()) {
                    return EOF;
                }
            }
            char c = keys.charAt(0);
            if (!isPeek) {
                keys.deleteCharAt(0);
            }
            return c;
        }

        @Override
        public int readBuffered(char[] b, int off, int len, long timeout) {
            int c = read(timeout, false);
            if (c < 0) {
                return c;
            }
            b[off] = (char) c;
            return 1;
        }
    }

    public static void main(String[] none) throws Exception {
        PrintStream answers = System.out;
        System.setOut(System.err);
        var in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        for (String line; (line = in.readLine()) != null; ) {
            answers.write((run(Json.parse(line)).toString() + "\n").getBytes(StandardCharsets.UTF_8));
            answers.flush();
        }
        System.exit(0);
    }

    static JsonNode run(JsonNode q) throws Exception {
        var out = new ByteArrayOutputStream();
        Steps keys = new Steps();
        Attributes raw = new Attributes();
        raw.setInputFlag(Attributes.InputFlag.ICRNL, false);
        raw.setOutputFlag(Attributes.OutputFlag.OPOST, true);
        // As a real terminal has them.
        raw.setControlChar(Attributes.ControlChar.VEOF, 4);
        raw.setControlChar(Attributes.ControlChar.VINTR, 3);
        raw.setControlChar(Attributes.ControlChar.VERASE, 127);
        raw.setControlChar(Attributes.ControlChar.VKILL, 21);
        raw.setControlChar(Attributes.ControlChar.VWERASE, 23);
        raw.setControlChar(Attributes.ControlChar.VLNEXT, 22);
        raw.setOutputFlag(Attributes.OutputFlag.ONLCR, true);
        Terminal t = new ExternalTerminal(
                null, "t", "xterm-256color", new ByteArrayInputStream(new byte[0]), out, StandardCharsets.UTF_8, Terminal.SignalHandler.SIG_DFL, true, raw,
                Size.of(q.get("cols").asInt(), q.get("rows").asInt())) {
            @Override
            public NonBlockingReader reader() {
                return keys;
            }
        };
        TuiReader r = new TuiReader(t, "jharness", new HashMap<>());
        r.setHistory(new DefaultHistory());
        r.setCompleter((x, line, cands) -> {
            for (JsonNode c : q.path("candidates")) {
                cands.add(new Candidate(c.path("value").asText(), c.path("value").asText(), null, c.path("description").asText(null), null, null,
                        c.path("complete").asBoolean(), c.path("place").asInt()));
            }
        });
        r.unsetOpt(LineReader.Option.COMPLETE_MATCHER_TYPO);
        // The port sends what was typed: no !! stands for something else, and a backslash stays. Both go with this one option.
        r.setOpt(LineReader.Option.DISABLE_EVENT_EXPANSION);
        r.setVariable(LineReader.WORDCHARS, Tui.WORDCHARS);
        r.setVariable(LineReader.SECONDARY_PROMPT_PATTERN, ". ");
        r.getWidgets().put("jharness-newline", () -> {
            r.getBuffer().write("\n");
            return true;
        });
        var main = r.getKeyMaps().get(LineReader.MAIN);
        main.bind(new Reference("jharness-newline"), KeyMap.alt('\r'));
        main.bind(new Reference("jharness-newline"), KeyMap.ctrl('J'));
        main.bind(new Reference(LineReader.COMPLETE_WORD), KeyMap.ctrl('I'));
        for (JsonNode h : q.path("history")) {
            r.getHistory().add(java.time.Instant.ofEpochMilli(1), h.asText());
        }
        Status status = q.has("status") ? Status.getStatus(t) : null;
        StatusArea area = status == null ? null : new StatusArea(status);
        r.beforeResize = () -> {
            if (status != null) {
                t.writer().print("\u001b7\u001b[r\u001b8");
                t.writer().flush();
            }
        };
        r.promptOnResize = () -> q.path("prompt").asText().replace("RULE", "─".repeat(Math.max(1, t.getColumns() - 1)));
        ArrayNode did = Json.array();
        int[] at = {0};
        t.writer().print("\r\n".repeat(t.getRows()));
        t.flush();
        if (area != null) {
            area.update(rows(q.get("status")));
            t.flush();
        }
        Runnable rest = () -> {
            t.flush();
            var s = did.addObject();
            var b = r.getBuffer();
            s.put("text", b.toString()).put("cursor", b.upToCursor().length());
            s.put("bytes", Base64.getEncoder().encodeToString(out.toByteArray()));
            out.reset();
        };
        keys.next = () -> {
            rest.run();
            if (at[0] >= q.path("steps").size()) {
                return false;
            }
            JsonNode step = q.path("steps").get(at[0]++);
            if (step.has("keys")) {
                keys.keys.append(step.get("keys").asText());
            } else if (step.has("above")) {
                r.printAbove(step.get("above").asText());
            } else if (step.has("status") && area != null) {
                area.update(rows(step.get("status")));
                r.statusDrawn(status.size());
            } else if (step.has("size")) {
                t.setSize(Size.of(step.get("size").get(0).asInt(), step.get("size").get(1).asInt()));
                t.raise(Terminal.Signal.WINCH);
            }
            return true;
        };
        var o = Json.object();
        List<String> ends = new ArrayList<>();
        // The lines that the case sends, one read after the other, with one history and one kill ring.
        for (int n = 0; n < 50 && at[0] < q.path("steps").size(); n++) {
            try {
                ends.add("line " + r.readLine(q.path("prompt").asText().replace("RULE", "─".repeat(Math.max(1, t.getColumns() - 1))), null,
                        n == 0 ? q.path("initial").asText(null) : null));
            } catch (UserInterruptException e) {
                ends.add("interrupted " + e.getPartialLine());
            } catch (EndOfFileException e) {
                ends.add("end");
            } catch (RuntimeException e) {
                ends.add("failed " + e);
                break;
            }
        }
        rest.run();
        o.set("steps", did);
        ends.forEach(o.putArray("ends")::add);
        var h = o.putArray("history");
        r.getHistory().forEach(e -> h.add(e.line()));
        return o;
    }

    private static List<AttributedString> rows(JsonNode a) {
        List<AttributedString> l = new ArrayList<>();
        a.forEach(x -> l.add(new AttributedString(x.asText())));
        return l;
    }
}
