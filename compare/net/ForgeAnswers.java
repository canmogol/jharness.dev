package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import dev.jharness.net.Answers;
import java.net.URI;
import java.net.http.HttpRequest;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Flow;

/** The original's answers about remotes and git hosts; null for a question of another kind. */
public final class ForgeAnswers {
    static ForgeRepo repo(JsonNode q) {
        List<String> path = new ArrayList<>();
        q.get("path").forEach(p -> path.add(p.asText()));
        return new ForgeRepo(q.get("host").asText(), path);
    }

    static Proposal proposal(JsonNode q) {
        JsonNode p = q.get("proposal");
        return new Proposal(
                p.get("title").asText(),
                p.get("body").isNull() ? null : p.get("body").asText(),
                p.get("base").asText(),
                p.get("head").asText(),
                p.get("draft").asBoolean());
    }

    static String body(HttpRequest r) {
        StringBuilder b = new StringBuilder();
        r.bodyPublisher().orElseThrow().subscribe(new Flow.Subscriber<ByteBuffer>() {
            @Override
            public void onSubscribe(Flow.Subscription s) {
                s.request(Long.MAX_VALUE);
            }

            @Override
            public void onNext(ByteBuffer x) {
                b.append(StandardCharsets.UTF_8.decode(x));
            }

            @Override
            public void onError(Throwable t) {}

            @Override
            public void onComplete() {}
        });
        return b.toString();
    }

    static String listed(PullReader r, JsonNode a) {
        StringBuilder b = new StringBuilder();
        r.listed(a).forEach(l -> b.append(Json.write(l.json())).append(' '));
        return b.toString();
    }

    public static String answer(JsonNode q) throws Exception {
        String text = q.path("text").asText();
        return switch (q.get("kind").asText()) {
            case "remote" -> {
                GitRemote r = GitRemote.parse(text);
                Map<String, String> hosts = new LinkedHashMap<>();
                q.get("hosts").properties().forEach(h -> hosts.put(h.getKey(), h.getValue().asText()));
                yield r + " " + r.webHost() + " " + Answers.tried(() -> {
                    Forges.Found f = Forges.of(hosts).find(r);
                    return f.forge().kind() + " " + f.repo().fullName() + " " + f.forge().api(f.repo()) + " "
                            + f.repo().target().keys();
                });
            }
            case "propose" -> {
                Forge f = Forges.kind(q.get("forge").asText());
                ForgeRepo repo = repo(q);
                HttpRequest r = f.request(f.api(repo), repo, proposal(q), "TOKEN", Duration.ofSeconds(1));
                yield r.method() + " " + r.uri() + " " + body(r) + " " + f.drafts() + " " + f.gitAuthorization("t");
            }
            case "refused" -> {
                Forge f = Forges.kind(q.get("forge").asText());
                ForgeRepo repo = repo(q);
                JsonNode a = ForgeClient.parse(text);
                int status = q.get("status").asInt();
                yield f.refused(status, a, text, repo, proposal(q), "SOURCE") + " ~ " + f.reason(a, text) + " ~ "
                        + f.opened(201, a, repo, proposal(q));
            }
            case "pull" -> {
                Forge f = Forges.kind(q.get("forge").asText());
                ForgeRepo repo = repo(q);
                PullReader r = f.reader();
                PullView v = new PullView();
                StringBuilder b = new StringBuilder(r.view(repo, 5) + " " + r.list(repo, 7) + " " + listed(r, q.get("list")));
                r.viewed(q.get("view"), v);
                for (PullReader.Call c : r.more(repo, v)) {
                    b.append(c.name()).append('=').append(c.path()).append(' ');
                    JsonNode a = q.get("answers").get(c.name());
                    if (a == null) {
                        v.failed(c.name(), "refused " + c.name());
                        continue;
                    }
                    r.read(c.name(), a, v);
                    PullReader.Call n = r.next(c, a, q.get("link").isNull() ? null : q.get("link").asText(), repo, v);
                    b.append(n == null ? "" : "next=" + n.path() + " ");
                }
                yield b + Json.write(v.json()) + " " + v.output(f);
            }
            case "under" -> ForgeClient.under(
                            URI.create(text),
                            URI.create(q.get("base").asText()),
                            q.get("encoded").isNull() ? null : q.get("encoded").asText())
                    + " " + ForgeClient.sameOrigin(URI.create(text), URI.create(q.get("base").asText()));
            case "line" -> ForgeClient.cut(text) + " ~ " + PullView.line(text, 20) + " ~ " + PullView.cut(text, 5);
            default -> null;
        };
    }
}
