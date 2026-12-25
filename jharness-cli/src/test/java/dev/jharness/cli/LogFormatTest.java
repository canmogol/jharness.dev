package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Json;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

/** Spec 072: /agents NAME colors its lines; plain output stays plain. */
class LogFormatTest {

    private static final String ESC = "\u001b[";

    private static com.fasterxml.jackson.databind.node.ObjectNode event(String agent) {
        return Json.object()
                .put("ts", "2026-12-01T16:55:49Z")
                .put("agent", agent)
                .put("turn", 1)
                .put("type", "model.response")
                .put("status", 200)
                .put("attempt", 1)
                .put("durationMs", 3);
    }

    @Test
    void coloredLines() {
        String l = new LogFormat(ZoneOffset.UTC, false).colored(true).line(event("sub-1"));
        assertEquals(
                ESC + "2m── 2026-12-01 ──" + ESC + "0m\n" + ESC + "2m16:55:49  t1" + ESC + "0m " + ESC + "36m[sub-1]"
                        + ESC + "0m" + "  model.response  status=200 attempt=1 durationMs=3",
                l);
    }

    @Test
    void plainByDefault() {
        LogFormat f = new LogFormat(ZoneOffset.UTC, false);
        assertEquals(
                "── 2026-12-01 ──\n16:55:49  t1 [sub-1]  model.response  status=200 attempt=1 durationMs=3",
                f.line(event("sub-1")));
        assertEquals(
                "16:55:49  t1  model.response  status=200 attempt=1 durationMs=3",
                f.line(event("main")),
                "main has no tag, the day once");
        String bad = new LogFormat(ZoneOffset.UTC, false).colored(true).line(event("sub-1\u001b[31m"));
        assertFalse(bad.contains("sub-1\u001b[31m"), "the agent is escaped: " + bad);
    }

    /** Spec 221, AC-06: a run without its opening line, a reminder's number and why a turn did nothing. */
    @Test
    void codeThatDidntRunShows() {
        LogFormat f = new LogFormat(ZoneOffset.UTC, false);
        var base = Json.object()
                .put("ts", "2026-12-01T16:55:49Z")
                .put("agent", "main")
                .put("turn", 1);
        assertTrue(f.line(base.deepCopy()
                        .put("type", "loop.code")
                        .put("step", 1)
                        .put("lines", 2)
                        .put("fence", "missing"))
                .endsWith("loop.code  step=1 lines=2 fence=missing"));
        assertTrue(f.line(base.deepCopy()
                        .put("type", "loop.nudged")
                        .put("reason", "code outside a code block")
                        .put("attempt", 2))
                .endsWith("loop.nudged  reason=code outside a code block attempt=2"));
        assertTrue(f.line(base.deepCopy()
                        .put("type", "turn.completed")
                        .put("steps", 0)
                        .put("stopReason", "no_action")
                        .put("error", "the last reply's code didn't run"))
                .endsWith("turn.completed  steps=0 stopReason=no_action error=the last reply's code didn't run"));
    }

    /** Spec 186 (review R3 of PR #303): a refusal summary's hosts show in jharness log and /agents NAME. */
    @Test
    void aRefusalSummaryShowsItsHosts() {
        var e = Json.object()
                .put("ts", "2026-12-01T16:55:49Z")
                .put("agent", "main")
                .put("turn", 1)
                .put("type", "network.refused")
                .put("status", 407)
                .put(
                        "reason",
                        "80 more in a minute weren't logged one by one: the request came without proxy credentials")
                .put("suppressed", 80);
        e.putArray("hosts").add("x20.test:443").add("x21.test:443");
        String l = new LogFormat(ZoneOffset.UTC, false).line(e);
        assertTrue(l.contains("hosts=[\"x20.test:443\",\"x21.test:443\"]"), l);
    }

    /** Spec 205 (#332 review F3): a request's cache TTL and its 1-hour writes show in jharness log, after the writes. */
    @Test
    void aCompletedRequestShowsItsCacheTtl() {
        var e = Json.object()
                .put("ts", "2026-12-01T16:55:49Z")
                .put("agent", "main")
                .put("turn", 1)
                .put("type", "model.completed")
                .put("stopReason", "end_turn")
                .put("inputTokens", 2000)
                .put("outputTokens", 10)
                .put("cacheWriteTokens", 1000)
                .put("cacheWrite1hTokens", 700)
                .put("cacheTtl", "1h")
                .put("costUsd", 0.01);
        String l = new LogFormat(ZoneOffset.UTC, false).line(e);
        assertTrue(l.contains("cacheWriteTokens=1000 cacheWrite1hTokens=700 cacheTtl=1h costUsd=0.01"), l);
    }

    /** Spec 073: which events count as failures. */
    @Test
    void failures() {
        assertTrue(LogFormat.failed("model.error", Json.object()));
        assertTrue(LogFormat.failed("context.compact_failed", Json.object()));
        assertTrue(LogFormat.failed("review.failed", Json.object()));
        assertTrue(LogFormat.failed("network.blocked", Json.object()));
        assertTrue(LogFormat.failed("api.call", Json.object().put("status", "denied")));
        assertTrue(LogFormat.failed("loop.result", Json.object().put("status", "error")));
        assertTrue(LogFormat.failed("review.verdict", Json.object().put("outcome", "deny")));
        assertTrue(LogFormat.failed("subagent.wait_ended", Json.object().put("outcome", "timeout")));
        assertTrue(LogFormat.failed("subagent.completed", Json.object().put("stopReason", "error")));
        assertTrue(LogFormat.failed("permission.decided", Json.object().put("allowed", false)));
        assertFalse(LogFormat.failed("permission.decided", Json.object().put("allowed", true)));
        assertFalse(LogFormat.failed("api.call", Json.object().put("status", "ok")));
        assertFalse(LogFormat.failed("subagent.wait_ended", Json.object().put("outcome", "asked")));
        assertFalse(LogFormat.failed("turn.completed", Json.object().put("stopReason", "done")));
    }

    /** Spec 077, AC-05: a rule check's line names the call and the check. */
    @Test
    void ruleCheckLine() {
        var e = Json.object()
                .put("ts", "2026-12-01T16:55:49Z")
                .put("agent", "main")
                .put("turn", 1)
                .put("type", "review.check")
                .put("api", "git")
                .put("kind", "git-write")
                .put("check", "push")
                .put("outcome", "ask");
        assertEquals(
                "16:55:49  t1  review.check  api=git check=push outcome=ask",
                new LogFormat(ZoneOffset.UTC, false)
                        .line(e)
                        .lines()
                        .reduce((a, b) -> b)
                        .orElseThrow());
        assertFalse(LogFormat.failed("review.check", e), "asking is not a failure");
    }

    /** Spec 134, AC-08: a missing token's line names the op, target and key, never a token, and counts as a failure. */
    @Test
    void credentialsNeededLine() {
        var e = Json.object()
                .put("ts", "2026-12-10T09:12:03Z")
                .put("agent", "main")
                .put("turn", 2)
                .put("type", "git.credentials_needed")
                .put("op", "push")
                .put("target", "github.com/acme/x")
                .put("refused", false)
                .put("notice", "git push to github.com/acme/x needs a token");
        assertTrue(
                new LogFormat(ZoneOffset.UTC, false)
                        .line(e)
                        .contains("git.credentials_needed  op=push target=github.com/acme/x refused=false"),
                new LogFormat(ZoneOffset.UTC, false).line(e));
        assertTrue(LogFormat.failed("git.credentials_needed", e));
    }

    /** Spec 132, AC-02: a skipped review's line names the call and the reason. */
    @Test
    void skippedReviewLine() {
        var e = Json.object()
                .put("ts", "2026-12-10T09:12:03Z")
                .put("agent", "main")
                .put("turn", 2)
                .put("type", "review.skipped")
                .put("api", "editFile")
                .put("kind", "write")
                .put("reason", "saved project rule");
        assertEquals(
                "09:12:03  t2  review.skipped  api=editFile reason=saved project rule",
                new LogFormat(ZoneOffset.UTC, false)
                        .line(e)
                        .lines()
                        .reduce((a, b) -> b)
                        .orElseThrow());
        assertFalse(LogFormat.failed("review.skipped", e));
    }
}
