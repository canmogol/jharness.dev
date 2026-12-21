package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.net.http.HttpClients;
import dev.jharness.security.Prompter;
import dev.jharness.testkit.StubModelServer.Reply;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 011 AC-07: every client the session builds goes through the egress proxy. */
class ProxyWiringTest {

    @TempDir
    Path tmp;

    StubModelServer stub;

    static final String HELLO = Streams.chunk("Hello through the proxy.", "stop") + "data: [DONE]\n\n";

    @AfterEach
    void tearDown() {
        if (stub != null) {
            stub.close();
        }
    }

    private Session open(Path home) throws Exception {
        Settings s = Settings.parse(
                "{\"model\":\"p\",\"models\":{\"p\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"" + stub.baseUrl()
                        + "/v1\",\"model\":\"m\"}}}",
                "t");
        return Session.open(
                home, Files.createDirectories(tmp.resolve("ws")), s, null, Session.Access.prompter(Prompter.none()));
    }

    @Test
    void aTurnGoesThroughTheProxyWithTheModelEndpointAllowed() throws Exception {
        stub = new StubModelServer();
        stub.enqueue(Reply.sse(HELLO));
        List<Event> events = new CopyOnWriteArrayList<>();
        TurnResult r;
        try (Session session = open(tmp.resolve("home"))) {
            session.bus().subscribe(events::add);
            r = session.loop().turn("hi", d -> {});
            assertNotNull(session.proxy());
        }
        assertEquals("done", r.stopReason(), r.toString());
        assertEquals("Hello through the proxy.", r.reply());
        assertEquals(1, stub.requests().size());
        assertNull(
                stub.requests().getFirst().header("proxy-authorization"), "credentials stay between client and proxy");
        Event allowed = events.stream()
                .filter(e -> e.type().equals("network.allowed"))
                .findFirst()
                .orElseThrow();
        assertEquals("127.0.0.1", allowed.body().get("ip").asText());
        assertTrue(
                allowed.body().get("reason").asText().contains("model profile p"),
                allowed.body().toString());
    }

    @Test
    void httpsConnectCarriesTheCredentialsAndBlocksUnlistedHosts() throws Exception {
        stub = new StubModelServer();
        // An upstream that accepts and closes: the TLS handshake fails, but only after the proxy decided.
        ServerSocket upstream = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        Thread.ofVirtual().start(() -> {
            while (!upstream.isClosed()) {
                try (Socket s = upstream.accept()) {
                    s.getInputStream().read();
                } catch (IOException e) {
                    return;
                }
            }
        });
        ServerSocket other = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        Path home = tmp.resolve("home2");
        Files.createDirectories(home.resolve(".jharness"));
        Files.writeString(Session.generalNetworkRules(home), "allow 127.0.0.1:" + upstream.getLocalPort() + "\n");
        List<Event> events = new CopyOnWriteArrayList<>();
        try (Session session = open(home);
                upstream;
                other) {
            session.bus().subscribe(events::add);
            var client = HttpClients.create();
            String deniedMessage = null;
            for (int port : List.of(upstream.getLocalPort(), other.getLocalPort())) {
                HttpRequest req = HttpRequest.newBuilder(URI.create("https://127.0.0.1:" + port + "/"))
                        .timeout(Duration.ofSeconds(5))
                        .build();
                deniedMessage = assertThrows(
                                IOException.class, () -> client.send(req, HttpResponse.BodyHandlers.discarding()))
                        .getMessage();
            }
            // Model retries (spec 020) skip a refused tunnel by this message; pin it so a JDK change is noticed.
            assertEquals("Tunnel failed, got: 403", deniedMessage);
        }
        List<Event> net =
                events.stream().filter(e -> e.type().startsWith("network.")).toList();
        assertTrue(
                net.stream()
                        .anyMatch(e -> e.type().equals("network.allowed")
                                && e.body().get("port").asInt() == upstream.getLocalPort()),
                "the JDK client answered the proxy's 407 on CONNECT: " + net);
        Event blocked = net.stream()
                .filter(e -> e.type().equals("network.blocked"))
                .findFirst()
                .orElseThrow();
        assertEquals(other.getLocalPort(), blocked.body().get("port").asInt());
        assertTrue(
                blocked.body().get("reason").asText().startsWith("built-in deny"),
                blocked.body().toString());
    }

    @Test
    void modelEndpointsBecomeAllowRules() throws Exception {
        Settings s = Settings.parse(
                "{\"models\":{\"lan\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://192.168.68.140:1234/v1\",\"model\":\"q\"},"
                        + "\"c\":{\"provider\":\"anthropic\",\"model\":\"m\"},\"v6\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://[::1]:11434/v1\",\"model\":\"q\"}}}",
                "t");
        stub = new StubModelServer();
        try (Session session = Session.open(
                tmp.resolve("home3"),
                Files.createDirectories(tmp.resolve("ws3")),
                s,
                "lan",
                Session.Access.prompter(Prompter.none()))) {
            List<String> lines = session.proxy().rules().automatic().stream()
                    .map(dev.jharness.net.Rule::line)
                    .sorted()
                    .toList();
            assertEquals(
                    List.of("allow 192.168.68.140:1234", "allow [::1]:11434", "allow api.anthropic.com:443"), lines);
        }
    }

    /** Spec 017 AC-08, AC-10: offline sessions allow only local model endpoints and record offline. */
    @Test
    void offlineSessionsKeepOnlyLocalModelEndpoints() throws Exception {
        Settings s = Settings.parse(
                "{\"offline\":true,\"models\":{\"lan\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://192.168.68.140:1234/v1\",\"model\":\"q\"},"
                        + "\"c\":{\"provider\":\"anthropic\",\"model\":\"m\"},\"v6\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://[::1]:11434/v1\",\"model\":\"q\"}}}",
                "t");
        try (Session session = Session.open(
                tmp.resolve("home4"),
                Files.createDirectories(tmp.resolve("ws4")),
                s,
                "lan",
                Session.Access.prompter(Prompter.none()))) {
            assertTrue(session.offline());
            assertTrue(session.proxy().rules().offline());
            List<String> lines = session.proxy().rules().automatic().stream()
                    .map(dev.jharness.net.Rule::line)
                    .sorted()
                    .toList();
            assertEquals(List.of("allow 192.168.68.140:1234", "allow [::1]:11434"), lines);
            var d = session.proxy().rules().decide("api.anthropic.com", 443, InetAddress.ofLiteral("160.79.104.10"));
            assertEquals(dev.jharness.net.Rule.Action.DENY, d.action());
            assertTrue(d.reason().startsWith("offline mode"), d.reason());
            java.util.Optional<Path> log = java.util.Optional.of(session.logPath());
            String first = Files.readAllLines(log.get()).getFirst();
            assertTrue(first.contains("\"offline\":true"), first);
        }
    }

    /** Spec 017 AC-06: a mapped git secret that isn't set stops start-up with its name. */
    @Test
    void missingGitSecretStopsStartUp() throws Exception {
        Settings s = Settings.parse(
                "{\"git\":{\"credentials\":{\"github.com\":\"JH_TEST_NO_SUCH_TOKEN\"}},"
                        + "\"models\":{\"lan\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"model\":\"q\"}}}",
                "t");
        var e = assertThrows(
                dev.jharness.config.ConfigException.class,
                () -> Session.open(
                                tmp.resolve("home5"),
                                Files.createDirectories(tmp.resolve("ws5")),
                                s,
                                "lan",
                                Session.Access.prompter(Prompter.none()))
                        .close());
        assertTrue(
                e.getMessage().contains("JH_TEST_NO_SUCH_TOKEN")
                        && e.getMessage().contains("git.credentials.github.com"),
                e.getMessage());
    }
}
