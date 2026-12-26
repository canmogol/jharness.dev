package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.agent.TurnResult;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import org.junit.jupiter.api.Test;

/** Spec 234: the result of a headless run names what git restored, and says when it may have changed more. */
class HeadlessResultTest {

    private static ObjectNode call(String git) {
        ObjectNode b = Json.object().put("api", "git").put("status", "ok");
        b.set("git", Json.parseObject(git));
        return b;
    }

    @Test
    void whatGitChangedCounts() {
        EventBus bus = new EventBus("s");
        HeadlessResult r = new HeadlessResult("s");
        bus.subscribe(r::onEvent);
        bus.publish(
                Origin.main(1),
                "api.call",
                call("{\"op\":\"restore\",\"stopped\":false,\"files\":false,\"restored\":[\"a.txt\"]}"));
        ObjectNode o = r.result(new TurnResult("ok", "done", 1, null), "ok", 0);
        assertEquals("[\"a.txt\"]", o.get("filesChanged").toString());
        assertFalse(o.has("gitMayHaveChangedFiles") || o.has("notice"), o.toString());
        bus.publish(Origin.main(1), "api.call", call("{\"op\":\"switch\",\"stopped\":true,\"files\":true}"));
        o = r.result(new TurnResult("", "interrupted", 1, null, "Stopped step 1.", "HEAD is on main.", false), "", 1);
        assertTrue(o.get("gitMayHaveChangedFiles").asBoolean());
        assertEquals("Stopped step 1. HEAD is on main.", o.get("notice").asText());
    }
}
