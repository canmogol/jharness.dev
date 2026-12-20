package dev.jharness.net.forge;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.net.http.HttpException;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Spec 172, AC-03, AC-05: Gitea and Forgejo pull requests: request shape, token header, mapping, refusals, no drafts. */
class GiteaForgeTest {

    private FakeForge fake;
    private static final ForgeRepo REPO = new ForgeRepo("code.acme.corp", List.of("o", "r"));
    private static final Proposal PR = new Proposal("Move the docs", "Why", "main", "docs-move", false);

    @BeforeEach
    void start() throws Exception {
        fake = new FakeForge();
        fake.answer =
                "{\"id\": 77, \"number\": 3, \"html_url\": \"https://code.acme.corp/o/r/pulls/3\", \"draft\": false}";
    }

    @AfterEach
    void stop() {
        fake.close();
    }

    private ObjectNode open(GiteaForge f, Proposal p) {
        return fake.client()
                .open(
                        f,
                        REPO,
                        p,
                        "gitea-secret",
                        "the token in GITEA_TOKEN (git.credentials key \"code.acme.corp\")",
                        Duration.ofSeconds(10));
    }

    @Test
    void opensThePullRequest() {
        ObjectNode r = open(GiteaForge.GITEA, PR);
        assertEquals(List.of(URI.create("https://code.acme.corp/api/v1")), fake.routed);
        FakeForge.Seen req = fake.seen.getFirst();
        assertEquals("POST", req.method());
        assertEquals("/api/v1/repos/o/r/pulls", req.rawPath());
        assertEquals("token gitea-secret", req.header("Authorization"));
        JsonNode sent = Json.parse(req.body());
        assertEquals("Move the docs", sent.get("title").asText());
        assertEquals("docs-move", sent.get("head").asText());
        assertEquals("main", sent.get("base").asText());
        assertEquals("Why", sent.get("body").asText());
        assertFalse(sent.has("draft"));
        assertEquals(3, r.get("number").asInt());
        assertEquals("https://code.acme.corp/o/r/pulls/3", r.get("url").asText());
        assertEquals(
                "opened pull request #3: https://code.acme.corp/o/r/pulls/3 (docs-move → main)\n",
                r.get("output").asText());
        assertFalse(Json.write(r).contains("gitea-secret"));
        fake.answer = "{\"number\": 4, \"html_url\": \"https://code.acme.corp/o/r/pulls/4\", \"draft\": true}";
        assertTrue(
                open(GiteaForge.FORGEJO, new Proposal("WIP: x", null, "main", "h", false))
                        .get("draft")
                        .asBoolean(),
                "a WIP title is the instance's draft, as it answers");
        assertFalse(Json.parse(fake.seen.get(1).body()).has("body"));
    }

    /** Neither API has a draft field: draft: true is refused before anything is sent, saying what to do instead. */
    @Test
    void draftsAreRefused() {
        for (GiteaForge f : List.of(GiteaForge.GITEA, GiteaForge.FORGEJO)) {
            assertFalse(f.drafts());
            HttpException e =
                    assertThrows(HttpException.class, () -> open(f, new Proposal("T", null, "main", "h", true)));
            assertTrue(
                    e.getMessage().startsWith(f.product() + "'s API has no draft pull requests")
                            && e.getMessage().contains("WIP:")
                            && e.getMessage().contains("without draft"),
                    e.getMessage());
        }
        assertTrue(fake.seen.isEmpty());
    }

    @Test
    void refusalsSayWhy() {
        fake.status = 409;
        fake.answer =
                "{\"message\": \"pull request already exists for these targets\", \"url\": \"https://code.acme.corp/api/swagger\"}";
        HttpException e = assertThrows(HttpException.class, () -> open(GiteaForge.GITEA, PR));
        assertTrue(
                e.getMessage().startsWith("Gitea refused the pull request (HTTP 409): pull request already exists")
                        && e.getMessage().contains("is already open"),
                e.getMessage());
        fake.status = 404;
        fake.answer = "{\"message\": \"The target couldn't be found.\"}";
        assertTrue(assertThrows(HttpException.class, () -> open(GiteaForge.GITEA, PR))
                .getMessage()
                .contains("no repository o/r the token can see on code.acme.corp, or no branch docs-move there"));
        fake.answer = "{\"message\": \"head branch docs-move does not exist\"}";
        assertTrue(assertThrows(HttpException.class, () -> open(GiteaForge.GITEA, PR))
                .getMessage()
                .contains("push docs-move first"));
        fake.status = 423;
        fake.answer = "{\"message\": \"repo is archived\"}";
        assertTrue(assertThrows(HttpException.class, () -> open(GiteaForge.FORGEJO, PR))
                .getMessage()
                .startsWith("Forgejo refused the pull request (HTTP 423)"));
        fake.status = 422;
        fake.answer = "";
        assertTrue(assertThrows(HttpException.class, () -> open(GiteaForge.GITEA, PR))
                .getMessage()
                .endsWith("(HTTP 422): "));
        fake.status = 401;
        fake.answer = "{\"message\": \"user does not exist [uid: 0, name: gitea-secret]\"}";
        e = assertThrows(HttpException.class, () -> open(GiteaForge.GITEA, PR));
        assertEquals(401, e.status());
        assertTrue(e.getMessage().contains("GITEA_TOKEN") && !e.getMessage().contains("gitea-secret"), e.getMessage());
        fake.status = 403;
        fake.answer = "{\"message\": \"token does not have required scope\"}";
        e = assertThrows(HttpException.class, () -> open(GiteaForge.GITEA, PR));
        assertTrue(
                e.getMessage().contains("write:repository") && e.getMessage().contains("code.acme.corp/o/r"),
                e.getMessage());
    }
}
