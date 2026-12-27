package dev.jharness.llm;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.ModelProfile;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import java.io.ByteArrayInputStream;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/** The original's answers to the questions of compare.ts, one line of JSON each. */
public final class Answers {
    static final HttpClient HTTP = HttpClient.newHttpClient();

    public static void main(String[] a) throws Exception {
        List<String> out = new ArrayList<>();
        for (JsonNode q : Json.parse(Files.readString(Path.of(a[0])))) {
            String r;
            try {
                r = answer(q);
            } catch (ModelException e) {
                r = "failed" + (e.retryable() ? " (retryable): " : ": ") + e.getMessage();
            }
            out.add(Json.write(Json.object().put("a", r)));
        }
        Files.write(Path.of(a[1]), (String.join("\n", out) + "\n").getBytes(StandardCharsets.UTF_8));
    }

    static HttpProvider provider(JsonNode q) throws Exception {
        ModelProfile p = Settings.parse(Json.write(q.get("settings")), "test").models().resolve("p");
        EventBus bus = new EventBus("s-compare");
        return p.provider().equals(ModelProfile.ANTHROPIC)
                ? new AnthropicProvider(p, HTTP, bus, () -> Origin.main(1), k -> "k")
                : new OpenAiCompatibleProvider(p, HTTP, bus, () -> Origin.main(1), k -> "k");
    }

    static ChatRequest request(JsonNode r) {
        List<ChatMessage> m = new ArrayList<>();
        r.get("messages").forEach(x -> m.add(new ChatMessage(x.get("role").asText(), x.get("content").asText())));
        return new ChatRequest(r.get("system").asText(null), m, r.get("maxTokens").asInt(), r.get("cache").asBoolean());
    }

    static String text(JsonNode q, String name) {
        return q.path(name).asText(null);
    }

    static String answer(JsonNode q) throws Exception {
        switch (q.get("kind").asText()) {
            case "body" -> {
                return Json.write(provider(q).body(request(q.get("request"))));
            }
            case "stream" -> {
                HttpProvider p = provider(q);
                ChatRequest req = request(q.get("request"));
                StringBuilder said = new StringBuilder();
                ChatReply r;
                try {
                    r = p.settle(
                            p.parse(
                                    new ByteArrayInputStream(q.get("text").asText().getBytes(StandardCharsets.UTF_8)),
                                    t -> said.append(t.isEmpty() ? "" : "+" + t),
                                    t -> said.append(t.isEmpty() ? "" : "~" + t)),
                            req);
                } catch (ModelException e) {
                    return said + "|failed" + (e.retryable() ? " (retryable): " : ": ") + e.getMessage();
                }
                var b = ModelEvents.completed(p.provider(), p.model(), r, p.price(), p.cacheTtl(req));
                String by = p.answeredBy();
                return said + "|" + Json.write(b) + "|" + by + "|" + r.cacheWrite1hTokens();
            }
            case "think" -> {
                StringBuilder said = new StringBuilder();
                ThinkSplitter s = new ThinkSplitter(t -> said.append("+").append(t), t -> said.append("~").append(t));
                q.get("chunks").forEach(c -> s.feed(c.asText()));
                s.finish();
                return said.toString().replaceAll("(?<=[^+~])[~]", "~");
            }
            case "after" -> {
                Duration d = HttpProvider.retryAfter(
                        text(q, "ms"), text(q, "value"), Instant.ofEpochMilli(q.get("now").asLong()));
                return d == null ? "null" : String.valueOf(d.toMillis());
            }
            case "status" -> {
                return "" + HttpProvider.retryableStatus(q.get("code").asInt());
            }
            case "unreachable" -> {
                return HttpProvider.unreachable(q.get("text").asText());
            }
            case "root" -> {
                return ContextProbe.root(q.get("text").asText());
            }
            case "error" -> {
                return provider(q).errorMessage(Json.parse(q.get("text").asText()));
            }
            default -> throw new IllegalArgumentException(q.toString());
        }
    }
}
