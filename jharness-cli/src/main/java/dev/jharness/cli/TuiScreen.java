package dev.jharness.cli;

import dev.jharness.agent.Session;
import java.io.IOException;
import java.util.List;
import org.jline.terminal.Attributes;
import org.jline.terminal.Terminal;
import org.jline.utils.AttributedString;
import org.jline.utils.AttributedStyle;
import org.jline.utils.Status;

/** Part of {@link Tui} (spec 105). */
final class TuiScreen {

    private final Tui tui;

    TuiScreen(Tui tui) {
        this.tui = tui;
    }

    /**
     * Spec 078: on a live terminal the screen is cleared before the banner, so "JHarness in …" and "Session log: …" are the
     * top lines and the input starts at the bottom of an empty screen. A terminal without the capability keeps its screen.
     */
    void clearScreen() {
        if (!tui.live) {
            return;
        }
        tui.out.flush();
        boolean[] cleared = {false};
        tui.toTerminal(() -> {
            cleared[0] = tui.terminal.puts(org.jline.utils.InfoCmp.Capability.clear_screen);
            tui.terminal.flush();
            StatusArea a = area;
            if (cleared[0] && a != null) {
                // Spec 151: the rows went with the screen, so the next draw writes them all again.
                a.cleared();
            }
        });
        if (cleared[0]) {
            StatusLine sl = statusLine;
            if (sl != null) {
                sl.refreshNow();
            }
        }
    }

    /** The status line (spec 042); null on dumb terminals, when {@code ui.statusLine} is off, and in {@code -p}. */
    StatusLine statusLine;

    Status status;
    /** Spec 151 (D-187): every draw of the rows goes through it, under the line reader's lock. */
    private volatile StatusArea area;

    private volatile List<AttributedString> statusLines = List.of();

    /** Spec 110: the animated waiting line, drawn above the status line; null when off or without a status area. */
    WaitingLine waiting;
    /** Spec 128: the plugins' rows under the input; null without a status area. */
    PluginRows plugins;

    private volatile java.util.concurrent.ScheduledExecutorService frames;
    private volatile String statusText = "";
    private final Object rowsLock = new Object();
    private long frame;
    private boolean waitingShown;
    /** The window's rows at the last resize, and whether the last resize made it taller (spec 123). */
    private volatile int statusRows;

    private volatile boolean taller;

    /** A status script's load failure, printed with the other start-up lines. */
    String statusProblem;

    /**
     * Spec 175: how {@code ~/.jharness/statusline.js} on disk differs from the script the status line runs; null when it
     * doesn't, or when there is no status line to run one.
     */
    dev.jharness.agent.ExtensionChange statusScriptChange(Session session) {
        StatusLine sl = statusLine;
        if (sl == null || session.settings().ui().statusLine().isEmpty()) {
            return null;
        }
        java.nio.file.Path f = StatusScript.file(session.home());
        String now;
        try {
            now = java.nio.file.Files.exists(f, java.nio.file.LinkOption.NOFOLLOW_LINKS)
                    ? java.nio.file.Files.readString(f)
                    : null;
        } catch (IOException | RuntimeException e) {
            now = "";
        }
        String was = sl.scriptSource();
        if (java.util.Objects.equals(was, now)) {
            return null;
        }
        return new dev.jharness.agent.ExtensionChange(
                "statusline",
                "~/.jharness/statusline.js",
                "user",
                was == null ? "added" : now == null ? "removed" : "changed",
                "");
    }

    /** Spec 175: {@code /extensions reload} loads the status line script again when it changed; what it did, or null. */
    dev.jharness.agent.ExtensionChange reloadStatusScript(Session session) {
        dev.jharness.agent.ExtensionChange c = statusScriptChange(session);
        if (c == null) {
            return null;
        }
        StatusScript next;
        try {
            next = StatusScript.load(session.home(), session.settings().sandbox());
        } catch (IOException | RuntimeException e) {
            String why = "~/.jharness/statusline.js " + e.getMessage();
            session.bus()
                    .publish(
                            dev.jharness.events.Origin.main(0),
                            "statusline.failed",
                            dev.jharness.events.Json.object()
                                    .put("reason", "file")
                                    .put("error", why));
            return new dev.jharness.agent.ExtensionChange(
                    "statusline", c.name(), c.scope(), "broken", String.valueOf(e.getMessage()));
        }
        statusLine.useScript(next);
        session.bus()
                .publish(
                        dev.jharness.events.Origin.main(0),
                        "statusline.reloaded",
                        dev.jharness.events.Json.object().put("from", next != null ? "script" : "default"));
        return c;
    }

    void startStatus(Session session) {
        List<String> items = session.settings().ui().statusLine();
        // Spec 068: with ui.statusLine off the status area still starts, for the row of waiting questions; its line is
        // empty.
        if (tui.terminal.getType().startsWith("dumb")) {
            return;
        }
        StatusScript script = null;
        try {
            script = items.isEmpty()
                    ? null
                    : StatusScript.load(session.home(), session.settings().sandbox());
        } catch (IOException | RuntimeException e) {
            String why = "~/.jharness/statusline.js " + e.getMessage();
            session.bus()
                    .publish(
                            dev.jharness.events.Origin.main(0),
                            "statusline.failed",
                            dev.jharness.events.Json.object()
                                    .put("reason", "file")
                                    .put("error", why));
            // Printed after the banner (spec 078), since the screen is cleared after the status line starts.
            statusProblem = TerminalSafe.escape("Status line script not used: " + why + "; showing the default line");
        }
        status = Status.getStatus(tui.terminal);
        area = new StatusArea(status);
        statusRows = tui.terminal.getSize().getRows();
        tui.reader.getWidgets().put("jharness-status", () -> {
            area.update(statusLines);
            if (tui.reader instanceof TuiReader r) {
                r.statusDrawn(status.size());
            }
            // Called from the status thread while the prompt reads, which flushes only after a key (spec 055).
            tui.terminal.flush();
            return true;
        });
        // When the prompt isn't reading, a resize is ours to handle; while it reads, JLine resizes the status itself,
        // after TuiReader's hook.
        tui.terminal.handle(Terminal.Signal.WINCH, sig -> {
            keepRoomForStatus();
            synchronized (tui) {
                if (status != null) {
                    tui.toTerminal(() -> {
                        org.jline.terminal.Size now = tui.terminal.getSize();
                        if (taller) {
                            // Spec 123 (F-01): a taller window during a turn. The status resize then clears only its
                            // new
                            // rows; the old ones, which the terminal may have moved down, are below the cursor, where
                            // output
                            // goes next.
                            TuiReader.forgetOldStatusRows(tui.terminal, status);
                            tui.terminal.writer().print("\u001b[J");
                        }
                        status.resize(now);
                    });
                }
            }
            StatusLine l = statusLine;
            if (l != null) {
                l.request();
            }
        });
        statusLine = new StatusLine(session, items, script, this::paintStatus, this::notice);
        // Spec 183 (D-219): the seconds shown read the session's clock, which a test can hold still.
        dev.jharness.events.HostClock clock = session.clock();
        statusLine.state.clock = clock::millis;
        if (session.settings().ui().waitingLine()) {
            waiting = new WaitingLine(session.settings().ui().thinking().equals("show"));
            waiting.clock = clock::millis;
        }
        // Spec 175: whenever plugins may load, so a plugin /plugins reload starts gets its row too.
        if (!session.plugins().isEmpty() || session.pluginsOff() == null) {
            PluginRows pr = new PluginRows(session.settings().ui().pluginRows());
            plugins = pr;
            // A plugin's init may have shown its line before these rows existed, and that event isn't sent again.
            var shown = new java.util.LinkedHashMap<String, String>();
            session.plugins().forEach(p -> shown.put(p.name(), p.line()));
            pr.seed(shown);
        }
        // The frames drive the waiting line (spec 110) and dictation's line (spec 111), which is always on.
        frames = java.util.concurrent.Executors.newSingleThreadScheduledExecutor(
                Thread.ofPlatform().name("jharness-waiting").daemon(true).factory());
        var _ = frames.scheduleAtFixedRate(
                this::nextFrame,
                WaitingLine.FRAME_MS,
                WaitingLine.FRAME_MS,
                java.util.concurrent.TimeUnit.MILLISECONDS);
    }

    /** Spec 110: one frame of the waiting line while it shows, and one more redraw to take it away. */
    private void nextFrame() {
        try {
            WaitingLine w = waiting;
            StatusLine sl = statusLine;
            if (sl == null) {
                return;
            }
            if (w != null) {
                w.follow(sl.state.agent);
            }
            Dictation d = tui.dictation;
            boolean on = w != null && w.active() || d != null && d.active();
            if (on || waitingShown) {
                frame++;
                waitingShown = on;
                paintRows();
            }
        } catch (RuntimeException | java.io.IOError e) {
            // A frame that can't draw is skipped; the next one tries again. Spec 123 (F-04): an I/O error when the
            // window
            // was closed, too.
        }
    }

    /**
     * Before a resize is handled (spec 058): the scroll region is reset, saving and restoring the cursor, since an old
     * region may no longer fit the screen. Spec 117 (F-10): no line feed any more. JLine 4's status makes room for itself
     * on a resize, so the line feed that once kept a row free under the prompt left an empty row between the prompt and
     * the status line after every shrink.
     */
    void keepRoomForStatus() {
        if (status == null) {
            return;
        }
        int rows = tui.terminal.getSize().getRows();
        taller = statusRows > 0 && rows > statusRows;
        statusRows = rows;
        tui.direct.print("\u001b7\u001b[r\u001b8");
        tui.direct.flush();
    }

    /**
     * At the start (spec 058): moves the cursor to the row above the status line, so the prompt starts at the bottom and
     * output pushes the screen up from there. Needs the terminal to report the cursor position; without it nothing moves.
     */
    void startAtBottom() {
        if (!tui.live) {
            return;
        }
        // The status line's first draw sets the scroll region, which can move the cursor; it goes first.
        StatusLine sl = statusLine;
        if (sl != null) {
            sl.refreshNow();
        }
        StringBuilder typed = new StringBuilder();
        Attributes saved = tui.terminal.enterRawMode();
        try {
            int row = cursorRow(typed);
            if (!typed.isEmpty()) {
                // Keys typed before the answer are read again by the first prompt, Enter included, as if typed then.
                ((TuiReader) tui.reader).runMacro(typed.toString());
            }
            int rows = tui.terminal.getRows();
            if (row < 0 || rows <= 0) {
                return;
            }
            // The last row is the status line's (or free without one); the input takes the row above it, and the thin
            // line above the input (spec 067) the row above that.
            int target = rows - 3;
            int down = target - row;
            if (down > 0) {
                // The banner ended its line, so the cursor is at the start of one.
                tui.direct.print("\n".repeat(down));
                tui.direct.flush();
            }
        } catch (RuntimeException | IOException e) {
            // A terminal that can't say where the cursor is keeps the prompt where it is.
        } finally {
            tui.terminal.setAttributes(saved);
        }
    }

    private static final java.util.regex.Pattern CPR = java.util.regex.Pattern.compile("\u001b\\[(\\d+);(\\d+)R");
    private static final java.util.regex.Pattern CPR_PART = java.util.regex.Pattern.compile("\u001b(\\[[0-9;]*)?");

    /**
     * Asks the terminal for the cursor position (DSR 6, answered {@code ESC [ row ; col R}) and waits up to 200 ms, so a
     * terminal that doesn't answer never holds up the start.
     *
     * @param typed gets every other key read meanwhile
     * @return the 0-based row, or -1 without an answer
     */
    private int cursorRow(StringBuilder typed) throws IOException {
        tui.direct.print("\u001b[6n");
        tui.direct.flush();
        var in = tui.terminal.reader();
        long end = System.nanoTime() + 200_000_000L;
        StringBuilder seq = new StringBuilder();
        while (System.nanoTime() < end) {
            int c = in.read(Math.max(1, (end - System.nanoTime()) / 1_000_000));
            if (c == org.jline.utils.NonBlockingReader.EOF) {
                break;
            }
            if (c < 0) {
                continue;
            }
            if (seq.isEmpty() && c != 27) {
                typed.appendCodePoint(c);
                continue;
            }
            seq.appendCodePoint(c);
            var m = CPR.matcher(seq);
            if (m.matches()) {
                return Integer.parseInt(m.group(1)) - 1;
            }
            if (!CPR_PART.matcher(seq).matches()) {
                // Another key sequence, such as an arrow: it is the user's.
                typed.append(seq);
                seq.setLength(0);
            }
        }
        typed.append(seq);
        return -1;
    }

    /** Draws the status line: through a widget while the prompt reads (JLine's lock), else under this TUI's lock. */
    private void paintStatus(String text) {
        statusText = text;
        paintRows();
    }

    /**
     * Draws the status area's rows: the waiting line (spec 110), the waiting questions (spec 068) and the status line.
     * One draw at a time, so the status thread and the frame thread never put an older set over a newer one.
     */
    private void paintRows() {
        synchronized (rowsLock) {
            drawRows();
        }
    }

    private void drawRows() {
        String text = statusText;
        List<AttributedString> lines = new java.util.ArrayList<>(4);
        StatusLine sl = statusLine;
        // Spec 128: the plugins' rows, right under the input; escaped, cut to the width, and never a key binding.
        PluginRows pr = plugins;
        if (pr != null) {
            for (PluginRows.Row r : pr.render(tui.terminal.getRows(), tui.terminal.getColumns())) {
                String rowText = TerminalSafe.escape(r.text());
                var b = new org.jline.utils.AttributedStringBuilder();
                if (!r.name().isEmpty()) {
                    String name = TerminalSafe.escape(r.name()) + " · ";
                    if (tui.styler.color()) {
                        b.styled(tui.styler.rowStyle("dim", AttributedStyle.DEFAULT.faint()), name);
                    } else {
                        b.append(name);
                    }
                }
                if (tui.styler.color() && r.tone().equals("error")) {
                    b.styled(
                            tui.styler.rowStyle("error", AttributedStyle.DEFAULT.foreground(AttributedStyle.RED)),
                            rowText);
                } else if (tui.styler.color() && r.tone().equals("dim")) {
                    b.styled(tui.styler.rowStyle("dim", AttributedStyle.DEFAULT.faint()), rowText);
                } else {
                    b.append(rowText);
                }
                lines.add(b.toAttributedString());
            }
        }
        // Spec 111: dictation's line goes on top: the user started it and it says how to stop it.
        Dictation d = tui.dictation;
        String dict = d == null ? null : d.render(frame, unicode(), tui.terminal.getColumns());
        if (dict != null) {
            String r = TerminalSafe.escape(dict);
            if (tui.styler.color()) {
                int sp = r.indexOf(' ');
                lines.add(new org.jline.utils.AttributedStringBuilder()
                        .styled(
                                tui.styler
                                        .rowStyle("error", AttributedStyle.DEFAULT.foreground(AttributedStyle.RED))
                                        .bold(),
                                r.substring(0, sp))
                        .append(r.substring(sp))
                        .toAttributedString());
            } else {
                lines.add(new AttributedString(r));
            }
            // Spec 147: the live text under it, final text in the text color, the draft tail dimmed.
            LiveTranscriber.Update u = d.preview();
            if (u != null) {
                int room = Dictation.previewRoom(tui.terminal.getRows());
                for (Dictation.PreviewRow row : Dictation.previewRows(
                        TerminalSafe.escape(u.finalText()),
                        TerminalSafe.escape(u.draft()),
                        tui.terminal.getColumns(),
                        room,
                        unicode())) {
                    var b = new org.jline.utils.AttributedStringBuilder();
                    String fin = row.text().substring(0, row.split());
                    String draft = row.text().substring(row.split());
                    if (tui.styler.color()) {
                        b.styled(tui.styler.rowStyle("text", AttributedStyle.DEFAULT), fin);
                        b.styled(tui.styler.rowStyle("dim", AttributedStyle.DEFAULT.faint()), draft);
                    } else {
                        b.append(fin).append(draft);
                    }
                    lines.add(b.toAttributedString());
                }
            }
        }
        // Spec 110: the waiting line goes above the row of waiting questions, which stays next to the status line.
        WaitingLine w = waiting;
        String wait = w == null || sl == null
                ? null
                : w.render(sl.state.profile, frame, unicode(), tui.terminal.getColumns());
        if (wait != null) {
            String r = TerminalSafe.escape(wait);
            if (tui.styler.color()) {
                // The spinner in cyan, the words in the normal color: easier to see than the faint status line.
                int sp = r.indexOf(' ');
                lines.add(new org.jline.utils.AttributedStringBuilder()
                        .styled(
                                tui.styler
                                        .rowStyle("step", AttributedStyle.DEFAULT.foreground(AttributedStyle.CYAN))
                                        .bold(),
                                r.substring(0, sp))
                        .append(r.substring(sp))
                        .toAttributedString());
            } else {
                lines.add(new AttributedString(r));
            }
        }
        String row = sl == null ? null : sl.state.waitingRow(tui.terminal.getColumns());
        if (row != null) {
            // Spec 068: the waiting questions, in the warning color, above the status line.
            String r = TerminalSafe.escape(row);
            lines.add(
                    tui.styler.color()
                            ? new AttributedString(
                                    r,
                                    tui.styler
                                            .rowStyle(
                                                    "warning",
                                                    AttributedStyle.DEFAULT.foreground(AttributedStyle.YELLOW))
                                            .bold())
                            : new AttributedString(r));
        }
        if (!text.isEmpty()) {
            lines.add(
                    tui.styler.color()
                            ? new AttributedString(text, tui.styler.rowStyle("dim", AttributedStyle.DEFAULT.faint()))
                            : new AttributedString(text));
        }
        statusLines = List.copyOf(lines);
        if (tui.reader.isReading()) {
            try {
                tui.reader.callWidget("jharness-status");
                return;
            } catch (IllegalStateException e) {
                // The prompt just ended; draw it the other way.
            }
        }
        // The TUI's lock, then JLine's (the order the TUI's own output takes): a prompt can't start while the rows are
        // drawn.
        synchronized (tui) {
            if (status == null) {
                return;
            }
            StatusArea a = area;
            Runnable draw = () -> {
                a.update(statusLines);
                tui.terminal.flush();
            };
            if (!(tui.reader instanceof TuiReader r)) {
                draw.run();
            } else if (!r.whenNotReading(draw)) {
                // The prompt started meanwhile: draw through it.
                try {
                    tui.reader.callWidget("jharness-status");
                } catch (IllegalStateException e) {
                    // ... and ended again: drawn now, under the lock.
                    r.whenNotReading(draw);
                }
            }
        }
    }

    /**
     * Spec 111: redraws the status area now, when dictation starts or ends, rather than at the next frame. Spec 147: on the
     * frames thread, never the caller's. A key's widget (Esc, the dictation key) calls this holding JLine's lock, and a
     * draw holds {@link #rowsLock} while it waits for JLine's lock; drawing here would wait for the rows lock under JLine's,
     * and a live pass or a frame drawing at that moment would deadlock the prompt.
     */
    void redrawRows() {
        var f = frames;
        if (statusLine == null || f == null) {
            return;
        }
        try {
            f.execute(() -> {
                frame++;
                paintRows();
            });
        } catch (java.util.concurrent.RejectedExecutionException e) {
            // The status area is closing; nothing to draw.
        }
    }

    /** For tests: the lock every draw of the rows holds. */
    Object rowsLock() {
        return rowsLock;
    }

    /** Spec 111: a dictation notice above the prompt, from the dictation thread. */
    void dictationNotice(String text) {
        notice(text);
    }

    /** Spec 097: a dim line above the prompt saying what the browser did, from its thread. */
    void browserNote(String text) {
        String line = tui.styler.dim(TerminalSafe.escape("▸ from the browser: " + text));
        if (tui.reader.isReading()) {
            tui.reader.printAbove(line);
        } else {
            synchronized (tui) {
                tui.raw.println(line);
                tui.raw.flush();
            }
        }
    }

    /** A line above the prompt, from another thread. */
    private void notice(String text) {
        // Spec 123 (F-07): wrapped at word boundaries, as the dictation notices are long.
        String line = tui.styler.error(tui.wrap(TerminalSafe.escape(text)));
        if (tui.reader.isReading()) {
            tui.reader.printAbove(line);
        } else {
            synchronized (tui) {
                tui.raw.println(line);
                tui.raw.flush();
            }
        }
    }

    /** Whether the terminal takes UTF-8, so the braille spinner and the middle dot show. */
    private boolean unicode() {
        java.nio.charset.Charset c = tui.terminal.encoding();
        return c != null && c.name().toUpperCase(java.util.Locale.ROOT).startsWith("UTF");
    }

    void stopStatus() {
        var f = frames;
        frames = null;
        waiting = null;
        if (f != null) {
            f.shutdownNow();
        }
        StatusLine l = statusLine;
        statusLine = null;
        if (l != null) {
            l.close();
        }
        synchronized (tui) {
            Status s = status;
            status = null;
            if (s != null) {
                try {
                    // Empty first, so the rows it used are cleared and the shell gets a clean screen (release test
                    // F-02).
                    tui.toTerminal(() -> {
                        // Shrinking needs no StatusArea: JLine clears the rows given back.
                        s.update(java.util.Collections.emptyList());
                        s.close();
                        tui.terminal.flush();
                    });
                } catch (java.io.IOError | IllegalStateException e) {
                    if (!Tui.terminalGone(e)) {
                        throw e;
                    }
                    // Spec 123 (release test F-04): the window was closed, which ended the prompt's input; there is no
                    // screen left to clean, and closing a window is a normal way to leave, not a crash.
                }
            }
        }
    }
}
