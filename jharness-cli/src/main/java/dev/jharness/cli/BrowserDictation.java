package dev.jharness.cli;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.web.Control.Refused;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.Base64;
import java.util.Set;
import java.util.function.BiConsumer;
import java.util.function.Function;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Spec 145, D-180: dictation from the control link. The page records, resamples to 16 kHz mono 16-bit and posts a chunk a
 * second; each chunk goes into a {@link LiveTranscriber}, and the answer carries the live text. One recording at a time per
 * session; at most 5 minutes of audio; audio can't arrive faster than it is spoken; a recording nobody sends to for 30
 * seconds expires. Events as the terminal's ({@code dictation.started}, {@code completed}, {@code failed}, agent
 * {@code dictation}) with {@code source: browser}; never the text.
 */
final class BrowserDictation {

    /** The most audio in one recording: as the terminal's. */
    static final long MAX_BYTES = (long) Recorder.MAX_SECONDS * LiveTranscriber.BYTES_PER_SECOND;
    /** How far audio may run ahead of the clock (network bunching). */
    static final long AHEAD_MS = 5_000;
    /** A recording nobody sends to for this long has expired. */
    static final long IDLE_MS = 30_000;
    /** How long stop waits for the last pass. */
    static final Duration STOP_TIMEOUT = Duration.ofMinutes(2);
    /** Reasons the page may give for a cancel; anything else is {@code cancelled}. */
    static final Set<String> CANCEL_REASONS =
            Set.of("cancelled", "no-permission", "no-device", "device-lost", "insecure");

    private final Supplier<DictationException> missing;
    private final Function<java.util.function.Consumer<LiveTranscriber.Update>, LiveTranscriber> transcribers;
    private final BiConsumer<String, ObjectNode> publish;
    private final LongSupplier clock;
    private final SecureRandom random = new SecureRandom();

    private Recording active;

    private static final class Recording {
        final String id;
        final long started;
        final LiveTranscriber live;
        long nextSeq;
        long bytes;
        long lastSeen;
        boolean stopping;

        Recording(String id, long started, LiveTranscriber live) {
            this.id = id;
            this.started = started;
            this.live = live;
            this.lastSeen = started;
        }
    }

    /**
     * @param missing what is missing (whisper-cli, the model), or null
     * @param transcribers a new {@link LiveTranscriber} for a recording, given its update listener
     * @param publish emits a host event as agent {@code dictation}
     */
    BrowserDictation(
            Supplier<DictationException> missing,
            Function<java.util.function.Consumer<LiveTranscriber.Update>, LiveTranscriber> transcribers,
            BiConsumer<String, ObjectNode> publish,
            LongSupplier clock) {
        this.missing = missing;
        this.transcribers = transcribers;
        this.publish = publish;
        this.clock = clock;
    }

    /** The session's: whisper-cli from PATH and the model, through the session's sandboxed dictation runner. */
    static BrowserDictation forSession(dev.jharness.agent.Session session) {
        var store = new dev.jharness.net.models.ModelStore(dev.jharness.net.models.ModelStore.folder(session.home()));
        java.nio.file.Path ws = session.workspace().root();
        Supplier<java.util.Optional<dev.jharness.process.Executable>> whisper =
                () -> dev.jharness.process.Executables.resolve(Dictation.WHISPER, ws);
        Supplier<java.util.Optional<java.nio.file.Path>> model = () -> store.present(Dictation.MODEL)
                ? java.util.Optional.of(store.path(Dictation.MODEL))
                : java.util.Optional.empty();
        return new BrowserDictation(
                () -> Dictation.missing(whisper.get(), model.get()),
                listener -> new LiveTranscriber(
                        pcm -> Dictation.transcribe(
                                whisper.get(), model.get(), session.childTmp(), session.dictationRunner(), pcm),
                        listener),
                (type, body) -> session.bus().publish(new dev.jharness.events.Origin("dictation", 0), type, body),
                System::currentTimeMillis);
    }

    /** {@code POST /control/dictation}: {@code start}, {@code stop} or {@code cancel}. */
    String handle(String op, String id, String reason) {
        return switch (op) {
            case "start" -> start();
            case "stop" -> stop(id);
            case "cancel" -> cancel(id, reason);
            default -> throw new IllegalArgumentException("unknown dictation op " + op);
        };
    }

    synchronized String start() {
        expire();
        if (active != null) {
            throw new Refused(409, "Another recording is on (another tab or browser); stop it first.");
        }
        DictationException m = missing.get();
        if (m != null) {
            failed(m.reason);
            throw new Refused(409, m.getMessage());
        }
        byte[] b = new byte[16];
        random.nextBytes(b);
        String id = Base64.getUrlEncoder().withoutPadding().encodeToString(b);
        active = new Recording(id, clock.getAsLong(), transcribers.apply(u -> {}));
        publish.accept("dictation.started", Json.object().put("source", "browser"));
        return Json.write(Json.object().put("ok", true).put("id", id).put("maxSeconds", Recorder.MAX_SECONDS));
    }

    /** {@code POST /control/dictation/chunk}: the next chunk of audio; the answer has the live text. */
    String chunk(String id, long seq, byte[] pcm) {
        LiveTranscriber live;
        synchronized (this) {
            Recording r = find(id);
            if (r.stopping) {
                throw new Refused(409, "This recording is stopping.");
            }
            if (seq != r.nextSeq) {
                throw new Refused(409, "Chunk " + seq + " came out of order; chunk " + r.nextSeq + " was next.");
            }
            if (pcm.length % 2 != 0) {
                throw new IllegalArgumentException("Audio comes in whole 16-bit samples.");
            }
            if (r.bytes + pcm.length > MAX_BYTES) {
                throw new Refused(413, "Recordings stop at " + Recorder.MAX_SECONDS / 60 + " minutes.");
            }
            long now = clock.getAsLong();
            if ((r.bytes + pcm.length) * 1000 / LiveTranscriber.BYTES_PER_SECOND > now - r.started + AHEAD_MS) {
                throw new Refused(429, "Audio is arriving faster than it can be spoken.");
            }
            r.nextSeq++;
            r.bytes += pcm.length;
            r.lastSeen = now;
            live = r.live;
        }
        try {
            live.append(pcm);
        } catch (IllegalStateException e) {
            // The engine ended between the check and the append (a failed pass): its update says why.
        }
        LiveTranscriber.Update u = live.latest();
        LiveTranscriber.Update failure = failureOf(live);
        if (failure != null) {
            synchronized (this) {
                if (active != null && active.live == live) {
                    active = null;
                }
            }
            failed(failure.reason());
            throw new Refused(409, "Dictation stopped: " + failure.message());
        }
        return json(id, u, live.seconds());
    }

    String stop(String id) {
        Recording r;
        synchronized (this) {
            r = find(id);
            r.stopping = true;
        }
        long t0 = clock.getAsLong();
        LiveTranscriber.Update u = r.live.finish(STOP_TIMEOUT);
        synchronized (this) {
            if (active == r) {
                active = null;
            }
        }
        if (u.failed()) {
            failed(u.reason());
            throw new Refused(409, u.message());
        }
        double seconds = r.live.seconds();
        publish.accept(
                "dictation.completed",
                Json.object()
                        .put("source", "browser")
                        .put("audioSeconds", Math.round(seconds * 10) / 10.0)
                        .put("chars", u.finalText().length())
                        .put("durationMs", clock.getAsLong() - t0));
        return json(id, u, seconds);
    }

    synchronized String cancel(String id, String reason) {
        if (active != null && active.id.equals(id)) {
            Recording r = active;
            active = null;
            r.live.cancel();
            failed(reason != null && CANCEL_REASONS.contains(reason) ? reason : "cancelled");
        } else if (id == null && reason != null && CANCEL_REASONS.contains(reason)) {
            // A recording that never started (the microphone was refused before the start reached here): said all the
            // same.
            failed(reason);
        }
        return Json.write(Json.object().put("ok", true).put("done", true));
    }

    /** Whether a recording is on; for tests and the terminal. */
    synchronized boolean recording() {
        expire();
        return active != null;
    }

    private Recording find(String id) {
        expire();
        if (id == null || active == null || !active.id.equals(id)) {
            throw new Refused(404, "This recording is unknown or has ended.");
        }
        return active;
    }

    /** Drops a recording nobody sent to for {@link #IDLE_MS}: a closed tab, a lost network. */
    private void expire() {
        if (active != null && !active.stopping && clock.getAsLong() - active.lastSeen > IDLE_MS) {
            Recording r = active;
            active = null;
            r.live.cancel();
            failed("expired");
        }
    }

    private static LiveTranscriber.Update failureOf(LiveTranscriber live) {
        if (!live.closed()) {
            return null;
        }
        LiveTranscriber.Update u = live.finish(Duration.ofSeconds(1));
        return u.failed() ? u : null;
    }

    private void failed(String reason) {
        publish.accept(
                "dictation.failed", Json.object().put("source", "browser").put("reason", reason));
    }

    private static String json(String id, LiveTranscriber.Update u, double seconds) {
        return Json.write(Json.object()
                .put("ok", true)
                .put("id", id)
                .put("final", u.finalText())
                .put("draft", u.draft())
                .put("done", u.done())
                .put("seconds", Math.round(seconds * 10) / 10.0));
    }
}
