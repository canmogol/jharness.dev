package dev.jharness.cli;

import dev.jharness.agent.Session;
import org.jline.keymap.KeyMap;
import org.jline.reader.Binding;
import org.jline.reader.LineReader;
import org.jline.reader.Reference;

/** Part of {@link Tui} (spec 105). */
final class KeyWidgets {

    private final Tui tui;

    KeyWidgets(Tui tui) {
        this.tui = tui;
    }

    /** Tab on a lone {@code /} prints the help above the prompt (spec 024 AC-01); otherwise it completes as usual. */
    void slashTab() {
        var complete = tui.reader.getWidgets().get(LineReader.COMPLETE_WORD);
        tui.reader.getWidgets().put("jharness-tab", () -> {
            if (tui.reader.getBuffer().toString().strip().equals("/")) {
                tui.reader.printAbove(tui.help().stripTrailing());
                return true;
            }
            return complete.apply();
        });
        tui.reader.getKeyMaps().get(LineReader.MAIN).bind(new Reference("jharness-tab"), KeyMap.ctrl('I'));
    }

    /**
     * Alt+Enter and Ctrl-J insert a newline; Enter sends (spec 009 AC-01). Shift, Alt and Ctrl+Enter
     * also do, as {@code modifyOtherKeys} or CSI u sequences (spec 014 AC-02). Dumb terminals have no
     * raw keys, so they keep one line.
     */
    void multiLine() {
        tui.reader.getWidgets().put("jharness-newline", () -> {
            tui.reader.getBuffer().write("\n");
            return true;
        });
        KeyMap<Binding> main = tui.reader.getKeyMaps().get(LineReader.MAIN);
        main.bind(new Reference("jharness-newline"), KeyMap.alt('\r'));
        main.bind(new Reference("jharness-newline"), KeyMap.ctrl('J'));
        for (int mod = 2; mod <= 8; mod++) {
            main.bind(new Reference("jharness-newline"), "\u001b[27;" + mod + ";13~");
            main.bind(new Reference("jharness-newline"), "\u001b[13;" + mod + "u");
        }
        tui.reader.setVariable(LineReader.SECONDARY_PROMPT_PATTERN, ". ");
    }

    /**
     * Esc on the prompt stops the running main turn and denies its held question (spec 055 AC-03, AC-04). A lone Esc
     * also starts Alt keys, so JLine waits briefly to tell them apart.
     */
    void escKey() {
        tui.reader.getWidgets().put("jharness-esc", () -> {
            Dictation d = tui.dictation;
            if (d != null && d.cancel()) {
                // Spec 111: Esc while dictating cancels the dictation only.
                return true;
            }
            if (FollowAll.ALL.equals(tui.following)) {
                // Spec 176: while following all, Esc goes back to the main view; the next Esc stops a running turn. Not
                // on
                // this thread, as below: it holds JLine's lock, and the event printer holds the Tui's while printing
                // above.
                Thread.ofPlatform().daemon().name("esc").start(tui.talk::unfollowAll);
                return true;
            }
            Session s = Completion.current;
            if (tui.busy && s != null) {
                // Not on this thread: it holds JLine's lock, and stopping the isolate waits for the turn, which may be
                // printing above the prompt under that lock.
                TerminalPrompter p = tui.prompter();
                Thread.ofPlatform().daemon().name("esc").start(() -> {
                    p.cancelHeld();
                    s.loop().interrupt();
                });
            }
            return true;
        });
        tui.reader.getKeyMaps().get(LineReader.MAIN).bind(new Reference("jharness-esc"), "\u001b");
        tui.reader.setVariable(LineReader.AMBIGUOUS_BINDING, 150L);
    }

    /**
     * Shift+Tab (spec 069) cycles the permission mode: ask, accept-edits, plan, ask; from auto it goes to ask. What is typed
     * stays, and the prompt and status line show the new mode at once.
     */
    void modeKey() {
        tui.reader.getWidgets().put("jharness-mode", () -> {
            Session s = Completion.current;
            if (s == null) {
                return true;
            }
            String next = Tui.nextMode(s.permissionMode());
            // The events' own lines would go straight to the terminal, into the prompt being typed; this widget prints
            // one line above the prompt instead, after setting the new prompt, so JLine draws both in place.
            tui.quietMode = true;
            try {
                s.mode(next, "user");
            } catch (IllegalStateException e) {
                tui.reader.printAbove(tui.styler.error(TerminalSafe.escape("▸ " + e.getMessage())));
                return true;
            } finally {
                tui.quietMode = false;
            }
            if (tui.reader instanceof org.jline.reader.impl.LineReaderImpl r) {
                r.setPrompt(tui.promptText());
            }
            tui.reader.printAbove(tui.styler.dim(next.equals("plan") ? "▸ plan mode on" : "▸ mode " + next));
            StatusLine sl0 = tui.screen.statusLine;
            if (sl0 != null) {
                sl0.request();
            }
            return true;
        });
        tui.reader.getKeyMaps().get(LineReader.MAIN).bind(new Reference("jharness-mode"), "\u001b[Z");
    }

    private final java.util.concurrent.atomic.AtomicReference<String> dictated =
            new java.util.concurrent.atomic.AtomicReference<>();

    /**
     * Spec 111: Ctrl+G starts and stops dictation; the text goes in at the cursor through {@code jharness-dictated}. Spec
     * 147: {@link #useDictationKey} moves it to {@code ui.dictationKey}.
     */
    void dictationKey() {
        tui.reader.getWidgets().put("jharness-dictate", () -> {
            Dictation d = tui.dictation;
            if (d != null) {
                d.toggle();
            }
            return true;
        });
        tui.reader.getWidgets().put("jharness-dictated", () -> {
            String text = dictated.getAndSet(null);
            if (text != null) {
                var buf = tui.reader.getBuffer();
                int c = buf.cursor();
                boolean spaceBefore = c > 0 && !Character.isWhitespace(buf.atChar(c - 1));
                boolean spaceAfter = c < buf.length() && !Character.isWhitespace(buf.atChar(c));
                buf.write((spaceBefore ? " " : "") + text + (spaceAfter ? " " : ""));
                tui.reader.callWidget(LineReader.REDISPLAY);
            }
            return true;
        });
        tui.reader.getKeyMaps().get(LineReader.MAIN).bind(new Reference(DictationKey.WIDGET), KeyMap.ctrl('G'));
    }

    /**
     * Spec 147: binds dictation to {@code ui.dictationKey}, checked against the key map as it is now (every other key
     * bound). Ctrl+G then only beeps: JLine's own binding there, abort, would empty the typed line, and a key that once
     * dictated shouldn't drop what was typed. A key that can't be used leaves Ctrl+G, and the choice carries the warning.
     */
    DictationKey.Choice useDictationKey(String value) {
        KeyMap<Binding> main = tui.reader.getKeyMaps().get(LineReader.MAIN);
        DictationKey.Choice c = DictationKey.choose(value, DictationKey.taken(main));
        if (c.letter() != 'G') {
            main.bind(new Reference(LineReader.BEEP), KeyMap.ctrl('G'));
            main.bind(new Reference(DictationKey.WIDGET), c.sequence());
        }
        return c;
    }

    /**
     * Puts dictated text into the prompt from the dictation thread, under JLine's lock. Between two prompts, it waits for
     * the next one (at most 10 s); if none comes the text is printed so it isn't lost. Never sent on its own.
     */
    void insertDictated(String text) {
        dictated.set(text);
        for (int i = 0; i < 100; i++) {
            if (tui.reader.isReading()) {
                try {
                    tui.reader.callWidget("jharness-dictated");
                    return;
                } catch (IllegalStateException e) {
                    // The prompt ended between the check and the call; wait for the next one.
                }
            }
            try {
                // real time: waits for the next prompt to put the text into
                Thread.sleep(100);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
        String left = dictated.getAndSet(null);
        if (left != null) {
            tui.screen.dictationNotice("▸ dictated: " + left);
        }
    }
}
