package dev.jharness.cli;

import dev.jharness.agent.Session;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/**
 * The status line under the input (spec 042, D-080): refreshed after the events that change it, at most every
 * {@link #MIN_GAP_MS}, never for streamed chunks. A refresh reads {@link StatusState}, runs the user's script if
 * there is one, and hands the text to the painter, which draws it without racing other output.
 */
final class StatusLine implements AutoCloseable {

    static final long MIN_GAP_MS = 250;

    private final Session session;
    private final List<String> items;
    private volatile StatusScript script;
    private final Consumer<String> painter;
    private final Consumer<String> notice;
    final StatusState state = new StatusState();
    private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor(
            Thread.ofPlatform().name("jharness-status").daemon(true).factory());
    /** Spec 078: one paint at a time, each from a render made under it, so an older line never paints over a newer one. */
    private final Object paintLock = new Object();

    private boolean scheduled;
    private long lastDraw;
    private String lastFailure;
    private volatile boolean closed;

    /**
     * @param painter draws one line of text (already escaped)
     * @param notice prints a one-off line above the prompt, for a script failure
     */
    StatusLine(
            Session session,
            List<String> items,
            StatusScript script,
            Consumer<String> painter,
            Consumer<String> notice) {
        this.session = session;
        this.items = List.copyOf(items);
        this.script = script;
        this.painter = painter;
        this.notice = notice;
        state.profile = session.profile();
        state.provider = session.loop().provider().provider();
        state.model = session.loop().provider().model();
        var c = session.loop().context();
        state.contextTokens = c.tokens();
        state.contextWindow = c.window();
        state.compactAt = c.threshold();
        state.priceTier = c.priceTier();
        java.nio.file.Path root = session.workspace().root();
        java.nio.file.Path rootName = root.getFileName();
        state.workspace = rootName == null ? root.toString() : rootName.toString();
        var head = session.gitHead();
        state.branch = head == null ? null : head.name();
        state.detached = head != null && head.detached();
        state.mode = session.permissionMode();
        state.plan = state.mode.equals("plan");
        // A resumed session's earlier runs count toward the cost (spec 049); read once, before any turn of this run.
        try {
            Usage u = Usage.ofLog(session.logPath());
            state.cost = u.total.cost;
            state.priced = u.total.priced();
        } catch (java.io.IOException | RuntimeException e) {
            // The cost starts at zero.
        }
        var ready = Json.object().put("from", script != null ? "script" : "default");
        var a = ready.putArray("items");
        items.forEach(a::add);
        session.bus().publish(Origin.main(0), "statusline.ready", ready);
        // Spec 078: while a main turn runs, the seconds it has taken are redrawn each second.
        var _ = timer.scheduleAtFixedRate(
                () -> {
                    if (state.busy()) {
                        request();
                    }
                },
                1,
                1,
                TimeUnit.SECONDS);
    }

    /** From the TUI's event handler: updates the values and asks for a refresh when they changed. */
    void onEvent(Event e) {
        if (e.type().startsWith("statusline.")) {
            return;
        }
        if (state.apply(e)) {
            request();
        }
    }

    /** Asks for a refresh: now, or when {@link #MIN_GAP_MS} has passed since the last one. */
    synchronized void request() {
        if (scheduled || closed) {
            return;
        }
        scheduled = true;
        long wait = Math.max(0, lastDraw + MIN_GAP_MS - System.currentTimeMillis());
        var _ = timer.schedule(this::refresh, wait, TimeUnit.MILLISECONDS);
    }

    /** A refresh on the caller's thread, before the prompt shows, so the line is current when the user types. */
    void refreshNow() {
        synchronized (this) {
            lastDraw = System.currentTimeMillis();
        }
        if (!closed) {
            try {
                paint();
            } catch (RuntimeException e) {
                // As in refresh().
            }
        }
    }

    private void refresh() {
        synchronized (this) {
            scheduled = false;
            lastDraw = System.currentTimeMillis();
        }
        if (closed) {
            return;
        }
        try {
            paint();
        } catch (RuntimeException e) {
            // A failed draw must never end the session; the next refresh draws again.
        }
    }

    private void paint() {
        synchronized (paintLock) {
            if (!closed) {
                painter.accept(render());
            }
        }
    }

    /**
     * Spec 115: the built-in line with {@code items}, as plain text (not escaped for a terminal), for the browser's header.
     * The status script, if any, is the terminal's only.
     */
    String plain(List<String> items) {
        String mode = session.permissionMode();
        synchronized (state) {
            state.mode = mode;
            state.plan = mode.equals("plan");
        }
        return state.line(items);
    }

    /** The line: the script's, or the built-in one when there is no script or it failed. */
    String render() {
        String mode = session.permissionMode();
        synchronized (state) {
            state.mode = mode;
            state.plan = mode.equals("plan");
        }
        String line = TerminalSafe.escape(state.line(items));
        StatusScript sc = script;
        if (sc == null || sc.off() && lastFailure != null) {
            return line;
        }
        StatusScript.Outcome o = sc.run(state.snapshot(items));
        if (o.ok()) {
            lastFailure = null;
            return o.line();
        }
        String key = o.reason() + ": " + o.error();
        if (!key.equals(lastFailure)) {
            lastFailure = key;
            session.bus()
                    .publish(
                            Origin.main(state.turn),
                            "statusline.failed",
                            Json.object().put("reason", o.reason()).put("error", o.error()));
            notice.accept(
                    "Status line script failed (" + o.reason() + "): " + o.error() + "; showing the default line");
        }
        return line;
    }

    /** Spec 175: the script's text, or null when the built-in line shows. */
    String scriptSource() {
        StatusScript s = script;
        return s == null ? null : s.source();
    }

    /** Spec 175: another script (or none) from now on; the old one's isolate closes and the line is drawn again. */
    void useScript(StatusScript next) {
        StatusScript old;
        synchronized (paintLock) {
            old = script;
            script = next;
            lastFailure = null;
        }
        if (old != null) {
            old.close();
        }
        refreshNow();
    }

    @Override
    public void close() {
        closed = true;
        timer.shutdownNow();
        StatusScript sc = script;
        if (sc != null) {
            sc.close();
        }
    }
}
