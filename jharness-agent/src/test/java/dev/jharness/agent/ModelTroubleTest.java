package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Json;
import org.junit.jupiter.api.Test;

/** Spec 171 (D-207): each cause in plain words, the status or exception kept in parentheses. */
class ModelTroubleTest {

    @Test
    void eachCause() {
        assertEquals(
                "isn't answering properly (HTTP 502)",
                ModelTrouble.what("HTTP 502", "x returned HTTP 502: <html>bad gateway</html>"));
        assertEquals("isn't answering properly (HTTP 503)", ModelTrouble.what("HTTP 503", null));
        assertEquals("isn't answering properly (HTTP 504)", ModelTrouble.what("HTTP 504", null));
        assertEquals("had an internal error (HTTP 500)", ModelTrouble.what("HTTP 500", null));
        assertEquals("is overloaded (HTTP 529)", ModelTrouble.what("HTTP 529", null));
        assertEquals(
                "is rate limiting requests (HTTP 429)",
                ModelTrouble.what("HTTP 429", "anthropic returned HTTP 429: slow down"));
        assertEquals("timed out the request (HTTP 408)", ModelTrouble.what("HTTP 408", null));
        assertEquals(
                "refused the API key (HTTP 401: invalid x-api-key)",
                ModelTrouble.what("HTTP 401", "anthropic returned HTTP 401: invalid x-api-key"));
        assertEquals(
                "doesn't know this model or address (HTTP 404: model not found)",
                ModelTrouble.what(
                        "HTTP 404", "openai-compatible returned HTTP 404: model not found (gave up after 2 attempts)"));
        assertEquals("refused the request (HTTP 400)", ModelTrouble.what("HTTP 400", null));
        assertEquals(
                "can't be reached; is the server running? (connection refused)",
                ModelTrouble.what("connection: ConnectException", null));
        assertEquals(
                "didn't accept a connection in time (HttpConnectTimeoutException)",
                ModelTrouble.what("connection: HttpConnectTimeoutException", null));
        assertEquals(
                "didn't answer within responseTimeout (HttpTimeoutException)",
                ModelTrouble.what("connection: HttpTimeoutException", null));
        assertEquals("can't be reached (IOException)", ModelTrouble.what("connection: IOException", null));
        assertEquals("cut the reply off (EOFException)", ModelTrouble.what("stream: EOFException", null));
        assertEquals("cut the reply off (stream error)", ModelTrouble.what("stream error", null));
        assertEquals(
                "can't be reached; is the server running? (connection refused)",
                ModelTrouble.what("unreachable: Connection refused", null));
        assertEquals("can't be reached (Connection reset)", ModelTrouble.what("unreachable: Connection reset", null));
        assertEquals(
                "stopped sending for longer than responseTimeout (stream stalled)", ModelTrouble.what("stalled", null));
    }

    @Test
    void whoNamesTheProfileAndTheServer() {
        assertEquals("qwen3.5-9b-mlx at localhost:1234", ModelTrouble.who("qwen3.5-9b-mlx", "localhost:1234"));
        assertEquals("sonnet", ModelTrouble.who("sonnet", ""));
        assertEquals("the model at h:1", ModelTrouble.who(null, "h:1"));
        assertEquals("the model", ModelTrouble.who("", null));
    }

    @Test
    void retryAndFailureLines() {
        var retry = Json.object()
                .put("profile", "qwen3.5-9b-mlx")
                .put("server", "localhost:1234")
                .put("reason", "HTTP 502")
                .put("attempt", 3)
                .put("attempts", 5)
                .put("waitMs", 1500);
        assertEquals(
                "qwen3.5-9b-mlx at localhost:1234 isn't answering properly (HTTP 502); trying again in 2 s (attempt 3 of 5)",
                ModelTrouble.retryLine(retry));
        retry.put("reason", "HTTP 429").put("fromServer", true).put("waitMs", 20_000);
        assertEquals(
                "qwen3.5-9b-mlx at localhost:1234 is rate limiting requests (HTTP 429); trying again in 20 s, as it asks (attempt 3 of 5)",
                ModelTrouble.retryLine(retry));
        var error = Json.object()
                .put("profile", "qwen")
                .put("server", "localhost:1234")
                .put("reason", "connection: ConnectException")
                .put("attempts", 5);
        assertEquals(
                "qwen at localhost:1234 can't be reached; is the server running? (connection refused), after 5 attempts.",
                ModelTrouble.failed(error));
        assertEquals(
                "Set the environment variable K for model profile p.",
                ModelTrouble.failed(
                        Json.object().put("message", "set the environment variable K for model profile p")));
    }
}
