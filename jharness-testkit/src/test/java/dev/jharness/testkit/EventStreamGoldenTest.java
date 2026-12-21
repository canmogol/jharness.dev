package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.PermissionGate;
import dev.jharness.testing.Golden;
import dev.jharness.testing.LogCheck;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * Spec 182 (D-218): the JSON event stream of a few fixed scripted runs, compared to golden files in
 * {@code src/test/resources/dev/jharness/testkit/golden-events/}. Each run is one turn with recorded model replies
 * ({@link ReplayProvider}, no network), in a fresh home and workspace; its session log is checked against the event
 * contract, then normalised by {@link Golden#events} (the envelope's id, time and session, the run's folders,
 * durations) and compared. Two things differ by platform and are left out: {@code sandbox.os}, which names the OS's
 * sandbox, and {@code contextTokens}, an estimate over a system prompt that names the OS. A change that changes a stream is either a bug or meant: then rerun with
 * {@code -Djharness.golden.update=true} and review the diff.
 */
class EventStreamGoldenTest {

    static final Path GOLDEN = Path.of("src", "test", "resources", "dev", "jharness", "testkit", "golden-events");

    @TempDir
    Path tmp;

    /** A scripted run: its name (the golden file's), the prompt, the model's replies, how the turn stops. */
    record Run(String name, String prompt, List<String> replies, String stop) {
        @Override
        public String toString() {
            return name;
        }
    }

    static List<Run> runs() {
        return List.of(
                new Run(
                        "copy-file",
                        "copy a.txt to b.txt",
                        List.of(
                                "Copying it.\n```js\nconst t = api.readFile('a.txt');\napi.writeFile('b.txt', t + 'two\\n');\n"
                                        + "api.todos([{text: 'copy', status: 'done'}]);\n'copied'\n```",
                                "Done: b.txt has both lines."),
                        "done"),
                new Run(
                        "js-error",
                        "read a missing file",
                        List.of("```js\napi.readFile('missing.txt')\n```", "It isn't there."),
                        "done"),
                new Run("answer-only", "say hello", List.of("Hello."), "done"));
    }

    @ParameterizedTest
    @MethodSource("runs")
    void streamMatchesItsGoldenFile(Run run) throws Exception {
        Path home = tmp.resolve("home");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(ws.resolve("a.txt"), "one\n");
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.gate(PermissionGate.allowAll()),
                (bus, turns) -> ReplayProvider.ofReplies(run.replies(), bus, turns))) {
            TurnResult r = s.loop().turn(run.prompt(), d -> {});
            assertEquals(run.stop(), r.stopReason(), String.valueOf(r));
            log = s.logPath();
        }
        LogCheck.valid(log);
        // What differs by platform: sandbox.os names the OS's sandbox (bubblewrap or Seatbelt), and the context's token
        // estimate counts a system prompt that names the OS.
        List<String> lines = Files.readAllLines(log).stream()
                .filter(l -> !l.contains("\"type\":\"sandbox.os\""))
                .toList();
        String got = Golden.events(lines, Map.of(ws, "<ws>", home, "<home>", tmp, "<tmp>"), Set.of("contextTokens"));
        Golden.check(GOLDEN, run.name() + ".jsonl", got);
    }
}
