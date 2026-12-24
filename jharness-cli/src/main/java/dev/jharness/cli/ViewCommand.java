package dev.jharness.cli;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLogs;
import dev.jharness.web.EventFeed;
import dev.jharness.web.LogTail;
import dev.jharness.web.SessionViewer;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.file.Path;
import java.time.ZoneId;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.function.Consumer;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;
import picocli.CommandLine.Parameters;
import picocli.CommandLine.ParentCommand;

/**
 * {@code jharness view [SESSION]} (spec 048, D-083): a read-only browser view of a saved or running session, from its
 * log, on {@code 127.0.0.1}. It follows the log as it grows until Ctrl-C, and prints each event in the terminal as
 * {@code jharness log SESSION} does (spec 052) unless {@code --quiet}.
 */
@Command(
        name = "view",
        mixinStandardHelpOptions = true,
        description = {
            "Show a session in the browser, read-only, on 127.0.0.1.",
            "It follows a running session's log and prints each event here too; --quiet prints only the address.",
            "Ctrl-C stops it."
        })
final class ViewCommand implements Callable<Integer> {

    @ParentCommand
    Main parent;

    @Parameters(
            arity = "0..1",
            paramLabel = "SESSION",
            description = "The session to show: an id, a unique prefix of one, \"last\" (the default), or the path of a"
                    + " session's log file.")
    String session;

    @Option(names = "--cwd", paramLabel = "DIR", description = "Workspace folder (default: the current folder).")
    Path cwd;

    @Option(names = "--port", paramLabel = "PORT", description = "Port on 127.0.0.1 (default: any free port).")
    int port;

    @Option(
            names = {"-q", "--quiet"},
            description = "Print only the address, not each event.")
    boolean quiet;

    /** Tests set the zone; null means the system's. */
    ZoneId zone;

    @Option(
            names = "--home",
            hidden = true,
            paramLabel = "DIR",
            description = "Tests only: use DIR instead of the home folder.")
    Path home;

    /** Tests only: called once the viewer listens; the command returns when the latch counts down. */
    static volatile java.util.function.BiConsumer<SessionViewer, CountDownLatch> started;

    @Override
    public Integer call() {
        PrintStream out = parent.out;
        PrintStream err = parent.err;
        if (port < 0 || port > 65535) {
            err.println("jharness view: --port must be 0 to 65535");
            return 2;
        }
        Path h = home != null ? home : parent.home != null ? parent.home : Path.of(System.getProperty("user.home"));
        Path c = cwd != null ? cwd : parent.cwd;
        Path ws = (c != null ? c : Path.of("")).toAbsolutePath().normalize();
        String unnamed = Main.unnamedFolder(h, ws);
        if (unnamed != null) {
            err.println("jharness: " + TerminalSafe.escape(unnamed));
            return 2;
        }
        Path file;
        try {
            file = SessionLogs.resolve(h, ws, session == null ? "last" : session);
        } catch (SessionLogs.LookupException | IOException | RuntimeException e) {
            err.println("jharness view: " + e.getMessage());
            return 2;
        }
        EventFeed feed = new EventFeed();
        CountDownLatch stop = new CountDownLatch(1);
        try (LogTail _ = LogTail.start(file, feed);
                SessionViewer v = SessionViewer.start(feed, port)) {
            out.println("Viewing " + TerminalSafe.escape(file.toString()));
            out.println("Open " + v.url() + " (read-only, this machine only; Ctrl-C stops)");
            out.flush();
            Thread printer = quiet ? null : printEvents(feed, out);
            var hook = started;
            if (hook != null) {
                hook.accept(v, stop);
            }
            Thread shutdown = Thread.ofPlatform().name("jharness-view-shutdown").unstarted(stop::countDown);
            Runtime.getRuntime().addShutdownHook(shutdown);
            try {
                stop.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            try {
                Runtime.getRuntime().removeShutdownHook(shutdown);
            } catch (IllegalStateException ignored) {
                // Already shutting down.
            }
            if (printer != null) {
                printer.interrupt();
            }
            return 0;
        } catch (IOException e) {
            err.println("jharness view: " + e.getMessage());
            return 2;
        }
    }

    /**
     * Prints the feed's lines, the log so far and then each new one, as {@code jharness log SESSION} formats them. The
     * feed's listener only queues a line, so a slow terminal never holds up the tail or the browsers.
     */
    private Thread printEvents(EventFeed feed, PrintStream out) {
        LinkedBlockingQueue<String> lines = new LinkedBlockingQueue<>();
        Consumer<String> listener = lines::add;
        // Spec 073: colored on a terminal, out raw (LogFormat escapes each part).
        LogFormat f = new LogFormat(zone != null ? zone : ZoneId.systemDefault(), false).colored(parent.color);
        PrintStream lineOut = parent.color ? parent.rawOut : out;
        Thread t = Thread.ofPlatform().name("jharness-view-print").daemon(true).unstarted(() -> {
            try {
                while (true) {
                    String raw = lines.take();
                    JsonNode e = null;
                    try {
                        JsonNode p = Json.parse(raw);
                        e = p.isObject() ? p : null;
                    } catch (RuntimeException ignored) {
                        // Shown as "not JSON".
                    }
                    lineOut.println(
                            e != null
                                    ? f.line(e)
                                    : "not JSON: " + TerminalSafe.escape(LogFormat.cut(raw, LogFormat.CUT)));
                    lineOut.flush();
                }
            } catch (InterruptedException done) {
                feed.detach(listener);
            }
        });
        t.start();
        feed.attach(listener);
        return t;
    }
}
