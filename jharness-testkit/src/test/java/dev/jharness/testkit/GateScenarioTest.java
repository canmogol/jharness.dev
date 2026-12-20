package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** The P1 gate scenario with recorded replies (AC-08): search, read, fix, commit, finish. */
class GateScenarioTest {

    @TempDir
    Path tmp;

    @Test
    void fixesTheSeededBugAndCommits() throws Exception {
        Path repo = SampleRepo.create(tmp.resolve("repo"));
        ReplayProvider[] replay = new ReplayProvider[1];
        TurnResult r;
        Path log;
        // ask mode (the default) with a user who approves each question once.
        java.util.List<String> asked = new java.util.ArrayList<>();
        dev.jharness.security.Prompter user = op -> {
            asked.add(op.api() + " " + op.summary());
            return dev.jharness.security.Prompter.Answer.ONCE;
        };
        try (Session s = Session.open(
                tmp.resolve("home"), repo, Settings.defaults(), Session.Access.prompter(user), (bus, turns) -> {
                    replay[0] = ReplayProvider.ofReplies(SampleRepo.gateReplies(), bus, turns);
                    return replay[0];
                })) {
            r = s.loop().turn(SampleRepo.TASK, d -> {});
            log = s.logPath();
            List<String> results = replay[0].requests().stream()
                    .skip(1)
                    .map(q -> q.messages().getLast().content())
                    .toList();
            assertTrue(results.get(0).contains(SampleRepo.CALCULATOR), results.get(0));
            assertTrue(results.get(1).contains(SampleRepo.BUGGY_LINE));
            assertTrue(results.get(2).contains("+        " + SampleRepo.FIXED_LINE), results.get(2));
            assertTrue(results.get(3).contains("committed"), results.get(3));
        }
        assertEquals("done", r.stopReason());
        assertEquals(3, asked.size(), "edit, git add and git commit ask; reads don't: " + asked);
        assertEquals(4, r.steps());
        assertTrue(SampleRepo.fixed(repo));
        assertEquals("Fix Calculator.add to add", SampleRepo.log(repo).getFirst());
        var events = SessionLog.read(log);
        assertTrue(
                events.stream()
                        .anyMatch(e -> e.get("type").asText().equals("process.completed")
                                && e.toString().contains("Fix Calculator.add")),
                "the commit is in the session log");
    }

    /** Gate attempt 1 (spec 008 AC-04): edit and commit in one reply; the commit block must not be lost silently. */
    @Test
    void editAndCommitInOneReplyGetsTheCommitSentNext() throws Exception {
        Path repo = SampleRepo.create(tmp.resolve("repo"));
        String commit = "```js\napi.git({op: \"add\", paths: [\"" + SampleRepo.CALCULATOR + "\"]});\n"
                + "const c = JSON.parse(api.git({op: \"commit\", message: \"Fix Calculator.add to return the correct sum\"}));\n"
                + "c.exitCode === 0 ? \"committed\" : c.output\n```";
        List<String> replies = List.of(
                "```js\napi.readFile(\"" + SampleRepo.CALCULATOR + "\")\n```",
                "Fixing it:\n```js\napi.editFile(\"" + SampleRepo.CALCULATOR + "\", \"" + SampleRepo.BUGGY_LINE
                        + "\", \"" + SampleRepo.FIXED_LINE + "\");\n```\n\nCommit the fix:\n\n" + commit,
                "The commit didn't run yet:\n" + commit,
                "Fixed and committed.");
        ReplayProvider[] replay = new ReplayProvider[1];
        TurnResult r;
        try (Session s = Session.open(
                tmp.resolve("home"),
                repo,
                Settings.defaults(),
                Session.Access.prompter(op -> dev.jharness.security.Prompter.Answer.ONCE),
                (bus, turns) -> {
                    replay[0] = ReplayProvider.ofReplies(replies, bus, turns);
                    return replay[0];
                })) {
            r = s.loop().turn(SampleRepo.TASK, d -> {});
            String afterEdit = replay[0].requests().get(2).messages().getLast().content();
            assertTrue(
                    afterEdit.contains("Note: your reply had 1 more js block(s) after the first; they did not run."),
                    afterEdit);
            String afterCommit =
                    replay[0].requests().get(3).messages().getLast().content();
            assertTrue(afterCommit.contains("committed"), afterCommit);
        }
        assertEquals("done", r.stopReason());
        assertEquals(3, r.steps());
        assertTrue(SampleRepo.fixed(repo));
        assertEquals(
                "Fix Calculator.add to return the correct sum",
                SampleRepo.log(repo).getFirst());
    }
}
