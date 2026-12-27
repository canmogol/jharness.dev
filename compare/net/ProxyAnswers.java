package dev.jharness.net;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;

/** What the original's proxy decides, passes on and answers; null for a question of another kind. */
final class ProxyAnswers {
    private static final StringBuffer EVENTS = new StringBuffer();
    private static volatile NetworkRules rules;
    private static volatile InetAddress[] addresses;
    private static EgressProxy proxy;
    private static ServerSocket server;

    private static void start() throws Exception {
        EventBus bus = new EventBus("s");
        bus.subscribe(e -> EVENTS.append(' ').append(e.type()).append(Json.write(e.body())));
        proxy = EgressProxy.start(
                () -> rules, null, bus, () -> Origin.main(1), Path.of("/nonexistent/network.rules"), h -> addresses);
        server = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
    }

    private static NetworkRules rules(String general, String project, boolean trusted) throws Exception {
        return new NetworkRules(
                RulesFile.parse(general, Path.of("general")),
                RulesFile.parse(project, Path.of("project")),
                trusted,
                List.of(),
                false,
                false);
    }

    /** Reads until the head has ended and `more` bytes came after it, or to the end. */
    private static String read(InputStream in, int more) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (int c = in.read(); c >= 0; c = in.read()) {
            b.write(c);
            String s = b.toString(StandardCharsets.ISO_8859_1);
            int end = s.indexOf("\r\n\r\n");
            if (end >= 0 && s.length() >= end + 4 + more) {
                break;
            }
        }
        return b.toString(StandardCharsets.ISO_8859_1);
    }

    static String answer(JsonNode q) throws Exception {
        String text = q.path("text").asText();
        switch (q.get("kind").asText()) {
            case "connect" -> {
                rules = rules(text, q.get("project").asText(), q.get("trusted").asBoolean());
                List<InetAddress> ips = new ArrayList<>();
                q.get("ips").forEach(i -> ips.add(InetAddress.ofLiteral(i.asText())));
                addresses = ips.toArray(InetAddress[]::new);
                if (proxy == null) {
                    start();
                }
                proxy.reload();
                EVENTS.setLength(0);
                InetAddress ip = proxy.check(q.get("host").asText(), q.get("port").asInt());
                return (ip == null ? null : ip.getHostAddress()) + EVENTS;
            }
            case "relay" -> {
                rules = rules("default allow\nallow 127.0.0.1", "", true);
                addresses = new InetAddress[] {InetAddress.getByName("127.0.0.1")};
                if (proxy == null) {
                    start();
                }
                proxy.reload();
                EVENTS.setLength(0);
                String port = "" + server.getLocalPort();
                String auth = "Basic "
                        + Base64.getEncoder()
                                .encodeToString(("jharness:" + new String(proxy.credentials().getPassword()))
                                        .getBytes(StandardCharsets.ISO_8859_1));
                CompletableFuture<String> got = new CompletableFuture<>();
                Thread t = Thread.ofVirtual().start(() -> {
                    try (Socket s = server.accept()) {
                        got.complete(read(s.getInputStream(), q.get("body").asText().length()));
                        s.getOutputStream().write(q.get("answer").asText().getBytes(StandardCharsets.ISO_8859_1));
                    } catch (Exception e) {
                        got.complete("nothing");
                    }
                });
                String said;
                try (Socket c = new Socket("127.0.0.1", proxy.address().getPort())) {
                    c.getOutputStream()
                            .write((text.replace("PORT", port).replace("AUTH", auth)
                                            + q.get("body").asText())
                                    .getBytes(StandardCharsets.ISO_8859_1));
                    said = new String(c.getInputStream().readAllBytes(), StandardCharsets.ISO_8859_1);
                }
                if (!got.isDone()) {
                    // Nothing was passed on: end the wait for it.
                    new Socket("127.0.0.1", server.getLocalPort()).close();
                }
                t.join();
                return ((got.get().isEmpty() ? "nothing" : got.get()) + " ~ " + said + " ~" + EVENTS).replace(port, "PORT");
            }
            case "always" -> {
                int port = q.get("port").asInt();
                String line = "allow " + EgressProxy.ruleTarget(text, port);
                try {
                    RulesFile f = RulesFile.parse(line, Path.of("f"));
                    Rule r = f.rules().getFirst();
                    boolean same = f.rules().size() == 1
                            && f.defaultAction().isEmpty()
                            && r.port() == port
                            && switch (r.target()) {
                                case Rule.Target.Host h -> h.name().equals(text.toLowerCase(Locale.ROOT));
                                case Rule.Target.Suffix s -> false;
                                case Rule.Target.Cidr c ->
                                    !text.contains("%")
                                            && c.range().equals(Range.of(
                                                    InetAddress.ofLiteral(text),
                                                    InetAddress.ofLiteral(text).getAddress().length * 8));
                            };
                    return same ? line : "not this";
                } catch (Exception e) {
                    return "not this";
                }
            }
            default -> {
                return null;
            }
        }
    }

    static void close() throws Exception {
        if (proxy != null) {
            proxy.close();
            server.close();
        }
    }
}
