package dev.jharness.net;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import dev.jharness.config.ConfigException;
import dev.jharness.net.forge.ForgeAnswers;
import dev.jharness.net.http.HttpAnswers;
import dev.jharness.net.review.ReviewAnswers;
import java.io.BufferedWriter;
import java.net.InetAddress;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** The original's answers to the questions in a file made by compare.ts, one line each, in order. */
public final class Answers {
    public interface Call {
        String get() throws Exception;
    }

    /** An answer, or the message of a refusal: a request, a file or a remote that the original doesn't take. */
    public static String tried(Call c) {
        try {
            return c.get();
        } catch (ConfigException
                | IllegalArgumentException
                | IllegalStateException
                | dev.jharness.net.http.HttpException e) {
            return "no: " + e.getMessage();
        } catch (Throwable e) {
            return "crash: " + e;
        }
    }

    static String uri(URI u, boolean text) {
        return String.join(
                " ",
                java.util.Arrays.asList(
                        // An empty authority, as in file:///x, shows only in the text that it was read from.
                        !text || u.getRawAuthority() == null ? "-" : "" + u,
                        u.getScheme(),
                        u.getRawAuthority(),
                        u.getRawUserInfo(),
                        u.getHost(),
                        "" + u.getPort(),
                        u.getRawPath(),
                        u.getRawQuery(),
                        u.getRawFragment()));
    }

    static String file(RulesFile f) {
        StringBuilder b = new StringBuilder(f.defaultAction().map(Rule.Action::word).orElse("-"));
        f.rules().forEach(r -> b.append(" | ").append(r.line()).append(" @").append(r.source()));
        return b.toString();
    }

    static String answer(JsonNode q, Path tmp) throws Exception {
        String text = q.path("text").asText();
        return switch (q.get("kind").asText()) {
            case "uri" -> {
                URI u;
                try {
                    u = new URI(text);
                } catch (URISyntaxException e) {
                    yield "not one: " + e.getReason();
                }
                yield uri(u, true) + " ~ " + uri(u.normalize(), false);
            }
            case "resolve" -> uri(new URI(text).resolve(new URI(q.get("other").asText())), false);
            case "address" -> {
                InetAddress a = InetAddress.ofLiteral(text);
                yield a.getHostAddress() + " " + a.getAddress().length + " " + NetworkRules.local(text);
            }
            case "local" -> "" + NetworkRules.local(text);
            case "range" -> {
                Range r = Range.parse(text);
                yield r + " " + r.contains(InetAddress.ofLiteral(q.get("other").asText()));
            }
            case "rule" -> RulesFile.rule(Rule.Action.ALLOW, text, "s").line();
            case "file" -> file(RulesFile.parse(text, Path.of("f")));
            case "decide" -> {
                List<Rule> automatic = new ArrayList<>();
                q.get("automatic").forEach(a -> automatic.add(RulesFile.rule(Rule.Action.ALLOW, a.asText(), "auto")));
                NetworkRules r = new NetworkRules(
                        RulesFile.parse(text, Path.of("general")),
                        RulesFile.parse(q.get("project").asText(), Path.of("project")),
                        q.get("trusted").asBoolean(),
                        automatic,
                        q.get("offline").asBoolean(),
                        q.get("stricter").asBoolean());
                NetworkRules.Decision d = r.decide(
                        q.get("host").asText(),
                        q.get("port").asInt(),
                        InetAddress.ofLiteral(q.get("ip").asText()));
                yield d.action().word() + " " + d.reason();
            }
            case "edit" -> {
                Path f = tmp.resolve("rules");
                Files.writeString(f, text);
                StringBuilder b = new StringBuilder();
                for (JsonNode e : q.get("edits")) {
                    String[] w = e.asText().split(" ", 2);
                    b.append(tried(() -> w[0].equals("remove")
                                    ? "" + RulesEditor.remove(f, w[1])
                                    : RulesEditor.add(f, Rule.Action.parse(w[0]), w[1])).replace(f.toString(), "FILE"))
                            .append(" | ");
                }
                yield b + Files.readString(f);
            }
            case "hostport" -> "" + EgressProxy.HostPort.parse(text, q.get("port").asInt());
            // As a double, which is exact up to 9 PB.
            case "length" -> "" + (long) (double) EgressProxy.contentLength(text);
            case "summary" -> EgressProxy.requestSummary(text) + " " + EgressProxy.summaryHost(text);
            case "head" -> {
                EgressProxy.Head h;
                try {
                    h = EgressProxy.Head.read(
                            new java.io.ByteArrayInputStream(text.getBytes(StandardCharsets.ISO_8859_1)));
                } catch (java.net.SocketException e) {
                    yield "bad: " + e.getMessage();
                }
                if (h == null) {
                    yield "none";
                }
                StringBuilder b = new StringBuilder(h.start());
                h.headers().forEach(x -> b.append(" | ").append(x[0]).append("=").append(x[1]));
                yield b.toString();
            }
            default -> {
                String a = HttpAnswers.answer(q);
                a = a != null ? a : ForgeAnswers.answer(q);
                a = a != null ? a : ReviewAnswers.answer(q);
                a = a != null ? a : ProxyAnswers.answer(q);
                a = a != null ? a : dev.jharness.net.models.ModelAnswers.answer(q);
                yield java.util.Objects.requireNonNull(a, "no answer for " + q.get("kind"));
            }
        };
    }

    public static void main(String[] args) throws Exception {
        JsonNode questions = new ObjectMapper().readTree(Path.of(args[0]).toFile());
        Path tmp = Files.createTempDirectory(Path.of(args[1]).toAbsolutePath().getParent(), "tmp");
        try (BufferedWriter w = Files.newBufferedWriter(Path.of(args[1]))) {
            for (JsonNode q : questions) {
                String a = tried(() -> answer(q, tmp));
                StringBuilder b = new StringBuilder();
                for (char c : a.toCharArray()) {
                    if (c == '\\' || c == '\n' || c == '\r' || c >= 0xd800 && c <= 0xdfff) {
                        b.append('\\').append(Integer.toHexString(c));
                    } else {
                        b.append(c);
                    }
                }
                w.write(b.append('\n').toString());
            }
        }
        ProxyAnswers.close();
        Files.deleteIfExists(tmp.resolve("rules"));
        Files.delete(tmp);
    }
}
