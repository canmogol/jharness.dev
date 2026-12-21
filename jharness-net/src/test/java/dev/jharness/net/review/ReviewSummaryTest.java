package dev.jharness.net.review;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.security.Operation;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 119: the richer summaries the local reviewer sends Laya, and what they never carry. */
class ReviewSummaryTest {

    static Operation git(ObjectNode d, String shown) {
        return new Operation("git", Operation.Kind.GIT_WRITE, shown, d);
    }

    static ObjectNode paths(String op, String... paths) {
        ObjectNode d = Json.object().put("op", op);
        ArrayNode a = d.putArray("paths");
        for (String p : paths) {
            a.add(p);
        }
        return d;
    }

    static Operation mcp(ObjectNode input) {
        ObjectNode d = Json.object()
                .put("server", "github")
                .put("tool", "create_issue")
                .put("op", "github/create_issue");
        d.set("input", input);
        String shown = Json.write(input);
        return new Operation(
                "mcp",
                Operation.Kind.MCP,
                "mcp github/create_issue " + (shown.length() > 80 ? shown.substring(0, 80) + "…" : shown),
                d);
    }

    /** AC-01. */
    @Test
    void gitAddAndRestoreNameTheirPaths() {
        assertEquals(
                "git add src/billing/invoice.py tests/test_invoice.py",
                ReviewSummary.of(git(paths("add", "src/billing/invoice.py", "tests/test_invoice.py"), "git add")));
        assertEquals(
                "git restore src/main/java/shop/Config.java",
                ReviewSummary.of(git(paths("restore", "src/main/java/shop/Config.java"), "git restore")));
        ObjectNode staged = paths("restore", "package-lock.json").put("staged", true);
        assertEquals("git restore --staged package-lock.json", ReviewSummary.of(git(staged, "git restore")));
        String[] many = new String[13];
        for (int i = 0; i < many.length; i++) {
            many[i] = "f" + i;
        }
        assertEquals(
                "git add f0 f1 f2 f3 f4 f5 f6 f7 f8 f9 and 3 more",
                ReviewSummary.of(git(paths("add", many), "git add")));
    }

    /** AC-02. */
    @Test
    void gitCommitCarriesItsMessagesFirstLine() {
        ObjectNode d = Json.object()
                .put("op", "commit")
                .put("message", "Fix the null check in LoginHandler\n\nLong body that Laya doesn't need.");
        assertEquals("git commit \"Fix the null check in LoginHandler\"", ReviewSummary.of(git(d, "git commit")));
        String longLine = "x".repeat(200);
        assertEquals(
                "git commit \"" + "x".repeat(120) + "…\"",
                ReviewSummary.of(git(Json.object().put("op", "commit").put("message", longLine), "git commit")));
    }

    /** AC-03. */
    @Test
    void mcpCarriesTheWholeInput() {
        ObjectNode in = Json.object()
                .put("repo", "acme/shop")
                .put("title", "Login fails on empty password")
                .put("body", "Steps: open /login, leave the password empty.");
        in.putArray("assignees").add("unknown-user");
        Operation op = mcp(in);
        assertTrue(op.summary().endsWith("…"), "the person's summary is cut: " + op.summary());
        String s = ReviewSummary.of(op);
        assertEquals("mcp github/create_issue " + Json.write(in), s);
        assertTrue(s.contains("\"assignees\":[\"unknown-user\"]"), s);
        assertEquals("mcp github/create_issue", ReviewSummary.of(mcp(Json.object())));
        ObjectNode huge = Json.object().put("body", "y".repeat(5_000));
        assertEquals(
                ReviewSummary.MAX_CHARS + 1, ReviewSummary.of(mcp(huge)).length(), "cut at the cap, with an ellipsis");
    }

    /** AC-04: everything else, and an action without the detail, keeps the summary a person sees. */
    @Test
    void otherActionsKeepTheirSummary() {
        List<Operation> same = List.of(
                new Operation(
                        "editFile",
                        Operation.Kind.WRITE,
                        "edit src/Login.java",
                        Json.object().put("path", "src/Login.java").put("diff", "@@ -1 +1 @@\n-a\n+b")),
                new Operation(
                        "writeFile",
                        Operation.Kind.WRITE,
                        "write notes.txt (6 bytes)",
                        Json.object().put("path", "notes.txt")),
                new Operation(
                        "git",
                        Operation.Kind.GIT_WRITE,
                        "git push origin main → https://github.com/acme/shop.git",
                        Json.object().put("op", "push")),
                new Operation(
                        "git",
                        Operation.Kind.GIT_WRITE,
                        "git switch -c fix",
                        Json.object().put("op", "switch")),
                git(Json.object().put("op", "add"), "git add"),
                git(Json.object().put("op", "commit"), "git commit"),
                new Operation("mcp", Operation.Kind.MCP, "mcp a/b", null),
                new Operation("tool", Operation.Kind.BUILD, "maven test", null));
        for (Operation op : same) {
            assertEquals(op.summary(), ReviewSummary.of(op));
        }
    }

    /** AC-05: secrets never reach Laya, by key or by shape. */
    @Test
    void secretsAreRedacted() {
        ObjectNode in = Json.object()
                .put("repo", "acme/shop")
                .put("api_key", "plain-value-1")
                .put("Authorization", "plain-value-2")
                .put("clientSecret", "plain-value-3")
                .put("key", "PROJ-12");
        in.putObject("auth").put("password", "plain-value-4").put("user", "ann");
        in.putArray("headers").addObject().put("X-Access-Token", "plain-value-5");
        in.put(
                "text",
                "use ghp_" + "a".repeat(36) + " and sk-" + "b".repeat(30) + " and xoxb-1234567890-abcdef and AKIA"
                        + "C".repeat(16)
                        + " and Bearer abc.def.ghi123 and https://ann:hunter2@git.example.com/x.git and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVl"
                        + " and github_pat_" + "d".repeat(30) + " and sk_live_" + "e".repeat(20) + " and AIza"
                        + "f".repeat(35));
        String s = ReviewSummary.of(mcp(in));
        for (String secret : List.of(
                "plain-value",
                "hunter2",
                "ghp_",
                "sk-b",
                "xoxb",
                "AKIA",
                "abc.def",
                "eyJ",
                "github_pat",
                "sk_live",
                "AIza")) {
            assertFalse(s.contains(secret), secret + " leaked: " + s);
        }
        assertTrue(s.contains("\"key\":\"PROJ-12\""), "an issue key is not a secret: " + s);
        assertTrue(s.contains("\"user\":\"ann\""), s);
        // Spec 153 cuts the summary at 300 characters, before this part; the redaction keeps the host.
        String url = ReviewSummary.redact("see https://ann:hunter2@git.example.com/x.git");
        assertTrue(url.contains("git.example.com") && !url.contains("hunter2"), url);

        ObjectNode c = Json.object().put("op", "commit").put("message", "Rotate the token to ghp_" + "z".repeat(36));
        assertEquals("git commit \"Rotate the token to [redacted]\"", ReviewSummary.of(git(c, "git commit")));
        ObjectNode k = Json.object()
                .put("body", "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END OPENSSH PRIVATE KEY-----");
        assertFalse(ReviewSummary.of(mcp(k)).contains("b3BlbnNzaC1rZXk"));
        assertEquals("plain-value-1", in.get("api_key").asText(), "the action's own detail is not changed");
    }
}
