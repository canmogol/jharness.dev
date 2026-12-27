package dev.jharness.net.http;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.HttpSettings;
import dev.jharness.config.Timeouts;
import dev.jharness.events.Json;
import dev.jharness.net.Answers;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;

/** The original's answers about pages, requests and bodies; null for a question of another kind. */
public final class HttpAnswers {
    private static final HttpOperations OPS =
            new HttpOperations(null, null, new HttpSettings(1 << 20, 1000, false, false, true), Timeouts.defaults());

    static String request(HttpOperations.Request r) {
        StringBuilder h = new StringBuilder();
        r.headers().forEach((k, v) -> h.append(k).append('=').append(v).append(';'));
        return r.kind().wire() + " " + r.summary() + " " + Json.write(r.detail()) + " " + h + " " + r.body() + " "
                + r.timeout().toMillis();
    }

    public static String answer(JsonNode q) throws Exception {
        String text = q.path("text").asText();
        return switch (q.get("kind").asText()) {
            case "page" -> {
                PageText.Result r = PageText.of(text, URI.create(q.get("base").asText()));
                yield r.title() + " ~ " + r.text();
            }
            case "link" -> org.jsoup.internal.StringUtil.resolve(q.get("base").asText(), text);
            case "decode" -> {
                String type = q.get("type").asText();
                String a = HttpOperations.decode(
                                text.getBytes(StandardCharsets.ISO_8859_1), HttpOperations.charset(type))
                        .replaceAll("[\\x80-\\x9f\\ufffd]+", "\ufffd");
                yield a.contains("\ufffd") && type.toLowerCase().contains("utf-16") ? "malformed" : a;
            }
            case "type" -> HttpOperations.isText(text) + " " + HttpOperations.secret(text);
            case "request" -> request(OPS.check((ObjectNode) q.get("request")));
            case "fetch" -> request(OPS.checkFetch((ObjectNode) q.get("request")));
            case "redirect" -> {
                try {
                    yield "" + HttpOperations.absolute(new URI(text).resolve(new URI(q.get("to").asText().strip())));
                } catch (URISyntaxException | IllegalArgumentException e) {
                    yield "bad redirect";
                }
            }
            default -> null;
        };
    }
}
