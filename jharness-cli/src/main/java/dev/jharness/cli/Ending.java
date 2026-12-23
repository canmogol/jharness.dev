package dev.jharness.cli;

import dev.jharness.agent.Opening;
import dev.jharness.agent.Session;
import java.io.IOException;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.jline.utils.Signals;

/**
 * Spec 228: a session that a signal ends (its terminal window closed, {@code kill}, a shutdown) goes the way of one the user
 * ends: the turn and the session's processes stop, its temp folder goes and the terminal gets its settings back. A shutdown
 * hook can't do it: the hooks run at once, JLine's among them, which closes the terminal, and the program ends when they
 * have, wherever the main thread is. So the handler asks the main thread to finish, and ends the program itself when that
 * takes too long.
 */
final class Ending {

    /** How long the main thread has to finish; then the session is closed from here. */
    static final Duration FINISH = Duration.ofSeconds(8);
    /** How long that close has; then the program ends as it is. */
    static final Duration CLOSE = Duration.ofSeconds(4);

    private static final int INTERRUPTED = 130;
    private static final Duration NUDGE = Duration.ofMillis(100);

    private final Supplier<Session> session;
    private final Opening opening;
    private final Runnable nudge;
    private final Consumer<Integer> exit;
    private final Duration finish;
    private final Duration close;
    private final CountDownLatch done = new CountDownLatch(1);
    private final AtomicInteger code = new AtomicInteger();

    /**
     * @param session the open session, null while it opens
     * @param opening breaks that off
     * @param nudge ends what the main thread waits for at the terminal; called again until the main thread has finished
     */
    Ending(Supplier<Session> session, Opening opening, Runnable nudge) {
        this(session, opening, nudge, System::exit, FINISH, CLOSE);
    }

    Ending(
            Supplier<Session> session,
            Opening opening,
            Runnable nudge,
            Consumer<Integer> exit,
            Duration finish,
            Duration close) {
        this.session = session;
        this.opening = opening;
        this.nudge = nudge;
        this.exit = exit;
        this.finish = finish;
        this.close = close;
    }

    /**
     * Takes the signals {@code names}, with their numbers, from now on; one the program was started to ignore
     * ({@code nohup}) stays ignored.
     */
    void on(Map<String, Integer> names) {
        names.forEach((name, number) -> {
            Object before = Signals.register(name, () -> end(128 + number));
            if (before != null && before.equals(ignored())) {
                Signals.unregister(name, before);
            }
        });
    }

    /** The handler that stands for an ignored signal; by name, as the compiler warns of any use of its class. */
    private static Object ignored() {
        try {
            return Class.forName("sun.misc.SignalHandler").getField("SIG_IGN").get(null);
        } catch (ReflectiveOperationException e) {
            return null;
        }
    }

    /** The exit code the signal that ended the session gives, 128 and its number as in a shell; 0 without one. */
    int code() {
        return code.get();
    }

    /** The main thread is through with the session and the terminal. */
    void finished() {
        done.countDown();
    }

    void end(int exitCode) {
        if (!code.compareAndSet(0, exitCode)) {
            // A closing window's hangup comes from the system and again from its shell; only a second Ctrl+C is a user
            // who
            // doesn't want to wait.
            if (exitCode == INTERRUPTED) {
                exit.accept(exitCode);
            }
            return;
        }
        Thread.ofPlatform().name("jharness-ending").daemon().start(() -> run(exitCode));
    }

    private void run(int exitCode) {
        try {
            Thread stop =
                    Thread.ofPlatform().name("jharness-ending-stop").daemon().start(this::stopWork);
            if (!done.await(finish.toMillis(), TimeUnit.MILLISECONDS)) {
                stop.interrupt();
                Thread closing = Thread.ofPlatform()
                        .name("jharness-ending-close")
                        .daemon()
                        .start(this::close);
                closing.join(close.toMillis());
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            exit.accept(exitCode);
        }
    }

    /** The session may still be opening, and the main thread may start to wait right after a nudge: so, again and again. */
    private void stopWork() {
        boolean stopped = false;
        try {
            while (done.getCount() > 0) {
                Session s = session.get();
                nudge.run();
                if (s == null) {
                    opening.end();
                } else {
                    if (!stopped) {
                        stopped = true;
                        s.stopWork();
                    }
                    s.stopCommands();
                }
                if (done.await(NUDGE.toMillis(), TimeUnit.MILLISECONDS)) {
                    return;
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private void close() {
        Session s = session.get();
        if (s != null) {
            try {
                s.close();
            } catch (IOException | RuntimeException e) {
                // The program ends either way.
            }
        } else {
            opening.close();
        }
    }
}
