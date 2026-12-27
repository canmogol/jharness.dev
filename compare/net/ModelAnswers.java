package dev.jharness.net.models;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.IOException;
import java.net.URI;

/** Where the original's model download goes after a redirect; null for a question of another kind. */
public final class ModelAnswers {
    public static String answer(JsonNode q) {
        if (!q.get("kind").asText().equals("follow")) {
            return null;
        }
        try {
            // An empty authority or port shows only in a text that was read, not in one that was put together.
            return ("" + ModelStore.follow(URI.create(q.get("text").asText()), q.get("to").asText())).replaceFirst("^([^:/]+:)//(?=[/?#]|$)", "$1")
                    .replaceFirst("(//[^/?#]*):(?=[/?#]|$)", "$1");
        } catch (IOException e) {
            return "no: " + e.getMessage();
        } catch (IllegalArgumentException e) {
            return "not one";
        }
    }
}
