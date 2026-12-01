package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.time.ZoneOffset;

import org.junit.jupiter.api.Test;

import dev.jharness.events.Json;

/** Spec 072: /agents NAME colors its lines; plain output stays plain. */
class LogFormatTest {

    private static final String ESC = "\u001b[";

    private static com.fasterxml.jackson.databind.node.ObjectNode event(String agent) {
        return Json.object().put("ts", "2026-12-01T16:55:49Z").put("agent", agent).put("turn", 1).put("type", "model.response")
                .put("status", 200).put("attempt", 1).put("durationMs", 3);
    }

    @Test
    void coloredLines() {
        String l = new LogFormat(ZoneOffset.UTC, false).colored(true).line(event("sub-1"));
        assertEquals(ESC + "2m── 2026-12-01 ──" + ESC + "0m\n" + ESC + "2m16:55:49  t1" + ESC + "0m " + ESC + "36m[sub-1]" + ESC + "0m"
                + "  model.response  status=200 attempt=1 durationMs=3", l);
    }

    @Test
    void plainByDefault() {
        LogFormat f = new LogFormat(ZoneOffset.UTC, false);
        assertEquals("── 2026-12-01 ──\n16:55:49  t1 [sub-1]  model.response  status=200 attempt=1 durationMs=3", f.line(event("sub-1")));
        assertEquals("16:55:49  t1  model.response  status=200 attempt=1 durationMs=3", f.line(event("main")), "main has no tag, the day once");
        String bad = new LogFormat(ZoneOffset.UTC, false).colored(true).line(event("sub-1\u001b[31m"));
        assertFalse(bad.contains("sub-1\u001b[31m"), "the agent is escaped: " + bad);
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
}
