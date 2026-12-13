package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.Writer;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.jline.utils.NonBlocking;
import org.jline.utils.NonBlockingPumpReader;
import org.junit.jupiter.api.Test;

import dev.jharness.testing.Await;

/** Spec 154 (D-190): the Esc watcher keeps the other keys, in order, for the next prompt. */
class EscWatcherTest {

    /** AC-03: text, Enter and Backspace are kept in order; Esc and an arrow's sequence are not; Esc still acts. */
    @Test
    void keepsTheKeysThatAreNotEsc() throws Exception {
        NonBlockingPumpReader r = NonBlocking.nonBlockingPumpReader();
        Writer in = r.getWriter();
        AtomicInteger escs = new AtomicInteger();
        BlockingQueue<String> handed = new ArrayBlockingQueue<>(4);
        EscWatcher w = new EscWatcher(r, escs::incrementAndGet, handed::add);
        in.write("ab\u001b[Acd\u007f\u0004e\r");
        in.flush();
        Await.until("the keys to be read", () -> escs.get() == 1 && r.available() == 0);
        in.write("\u001b");
        in.flush();
        Await.until("the second Esc", () -> escs.get() == 2);
        w.close();
        assertEquals("abcd\u007fe\r", handed.poll(5, TimeUnit.SECONDS), "Ctrl-D and the arrow's [A are not kept");
        assertNull(handed.poll(), "handed once");
    }

    /** AC-02: a pause takes the keys already typed first, so the question that reads next doesn't get them. */
    @Test
    void aPauseTakesWhatWasTypedBefore() throws Exception {
        NonBlockingPumpReader r = NonBlocking.nonBlockingPumpReader();
        Writer in = r.getWriter();
        BlockingQueue<String> handed = new ArrayBlockingQueue<>(4);
        EscWatcher w = new EscWatcher(r, () -> {}, handed::add);
        in.write("draft");
        in.flush();
        w.pause();
        assertEquals(0, r.available(), "the paused watcher took the keys");
        in.write("y\r");
        in.flush();
        // The question reads its own keys; the watcher doesn't compete for them.
        assertEquals('y', r.read(1000));
        assertEquals('\r', r.read(1000));
        w.resume();
        in.write(" two");
        in.flush();
        Await.until("the key after the answer to be read", () -> r.available() == 0);
        w.close();
        assertEquals("draft two", handed.poll(5, TimeUnit.SECONDS));
    }

    /** AC-03: no keys, nothing handed on. */
    @Test
    void nothingTypedHandsNothing() throws Exception {
        NonBlockingPumpReader r = NonBlocking.nonBlockingPumpReader();
        BlockingQueue<String> handed = new ArrayBlockingQueue<>(4);
        EscWatcher w = new EscWatcher(r, () -> {}, handed::add);
        w.close();
        assertNull(handed.poll(200, TimeUnit.MILLISECONDS));
    }

    @Test
    void keepsTextNotControlKeys() {
        assertTrue(EscWatcher.keep('a'));
        assertTrue(EscWatcher.keep('\r'));
        assertTrue(EscWatcher.keep(0x7f));
        assertTrue(EscWatcher.keep('é'));
        assertFalse(EscWatcher.keep(4), "Ctrl-D would end the prompt it is typed into");
        assertFalse(EscWatcher.keep(3));
        assertFalse(EscWatcher.keep(27));
    }
}
