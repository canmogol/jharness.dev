package dev.jharness.cli;

import java.util.HashMap;
import java.util.Map;

/**
 * Spec 176 (D-212): {@code /follow all} shows main and every subagent in one stream. Main's reply streams as on the main
 * view; each subagent's reply prints a whole line at a time, tagged with the agent ({@code [sub-1]}, {@code [jack]}), so
 * two agents' text never mixes inside a line. Each subagent has its own Markdown state, so its code fences don't open or
 * close main's. Called only under the {@link Tui}'s lock, from {@link EventPrinter}.
 */
final class FollowAll {

    /** The {@link Tui#following} value while every agent is followed. */
    static final String ALL = "all";

    private final Tui tui;
    private final Map<String, StringBuilder> pending = new HashMap<>();
    private final Map<String, Styler> stylers = new HashMap<>();

    FollowAll(Tui tui) {
        this.tui = tui;
    }

    /** The tag a subagent's lines start with: its custom agent's name when it has one (spec 152), else {@code sub-N}. */
    static String tag(String agent) {
        String named = Talking.nameOf(Completion.current, agent);
        return "[" + (named != null ? named : agent) + "]";
    }

    private Styler styler(String agent) {
        return stylers.computeIfAbsent(agent, a -> {
            Styler s = new Styler(tui.styler.color(), tui.styler.truecolor()).unnumbered();
            if (tui.styler.theme() != null) {
                s.theme(tui.styler.theme());
            }
            s.width(() -> tui.terminal.getColumns() > 1 ? tui.terminal.getColumns() : 80);
            return s;
        });
    }

    /** A chunk of {@code agent}'s reply: its whole lines print, tagged; the rest waits for its newline. */
    void stream(String agent, String delta) {
        StringBuilder p = pending.computeIfAbsent(agent, a -> new StringBuilder());
        p.append(delta);
        int nl;
        boolean printed = false;
        while ((nl = p.indexOf("\n")) >= 0) {
            printed |= line(agent, p.substring(0, nl));
            p.delete(0, nl + 1);
        }
        if (printed) {
            tui.out.flush();
        }
    }

    /** Prints {@code agent}'s partial reply line, if any, as a whole line. @return whether it printed one */
    boolean flush(String agent) {
        StringBuilder p = pending.get(agent);
        if (p == null || p.isEmpty()) {
            return false;
        }
        String rest = p.toString();
        p.setLength(0);
        boolean printed = line(agent, rest);
        tui.out.flush();
        return printed;
    }

    /** A reply of {@code agent} ended: its next one starts outside any code block. */
    void replyEnded(String agent) {
        flush(agent);
        Styler s = stylers.get(agent);
        if (s != null) {
            s.reset();
        }
    }

    /** The watch ended: every partial line prints, and the agents' state goes. */
    void stop() {
        pending.keySet().forEach(this::flush);
        pending.clear();
        stylers.clear();
    }

    private boolean line(String agent, String text) {
        Styler s = styler(agent);
        s.hideRunCode(tui.events.equals("none"));
        String shown = s.replyLine(text);
        if (shown == null) {
            return false;
        }
        if (tui.lineOpen) {
            // Main's partial line is on the screen: this one starts on its own.
            tui.raw.println();
            tui.lineOpen = false;
        }
        tui.raw.println(tui.styler.step(tag(agent)) + " " + shown);
        return true;
    }
}
