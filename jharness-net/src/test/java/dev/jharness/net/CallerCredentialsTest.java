package dev.jharness.net;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import java.io.IOException;
import java.net.InetAddress;
import java.net.PasswordAuthentication;
import java.net.Socket;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 155: the proxy's per-caller credentials (security review of spec 128). A connection opened with an agent's or a
 * plugin's own credentials is decided as that caller's: its question names it and goes to the caller asker, and its
 * events carry it.
 */
class CallerCredentialsTest {

    @TempDir
    Path tmp;

    final EventBus bus = new EventBus("s-callers");
    final List<Event> events = new CopyOnWriteArrayList<>();
    final List<Socket> sockets = new ArrayList<>();
    final List<Operation> prompted = new CopyOnWriteArrayList<>();
    EgressProxy proxy;

    @AfterEach
    void tearDown() throws IOException {
        for (Socket s : sockets) {
            s.close();
        }
        if (proxy != null) {
            proxy.close();
        }
    }

    static InetAddress[] resolve(String host) throws UnknownHostException {
        return new InetAddress[] {InetAddress.ofLiteral("93.184.216.34")};
    }

    private void start(String general, Prompter.Answer answer) throws Exception {
        Path g = tmp.resolve("home/.jharness/network.rules");
        Path p = tmp.resolve("ws/.jharness/network.rules");
        Files.createDirectories(g.getParent());
        Files.writeString(g, general);
        bus.subscribe(events::add);
        proxy = EgressProxy.start(
                () -> new NetworkRules(RulesFile.load(g), RulesFile.load(p), true, List.of()),
                op -> {
                    prompted.add(op);
                    return answer;
                },
                bus,
                () -> Origin.main(3),
                p,
                CallerCredentialsTest::resolve);
    }

    private static String password(PasswordAuthentication a) {
        return new String(a.getPassword());
    }

    private String connect(String target, PasswordAuthentication a) throws IOException {
        Socket s = new Socket(proxy.address().getAddress(), proxy.address().getPort());
        s.setSoTimeout(10_000);
        sockets.add(s);
        String auth = "Proxy-Authorization: Basic "
                + Base64.getEncoder()
                        .encodeToString((a.getUserName() + ":" + password(a)).getBytes(StandardCharsets.UTF_8))
                + "\r\n";
        s.getOutputStream()
                .write(("CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n" + auth + "\r\n")
                        .getBytes(StandardCharsets.UTF_8));
        return new String(s.getInputStream().readAllBytes(), StandardCharsets.ISO_8859_1);
    }

    private List<Event> network(String type) {
        return events.stream().filter(e -> e.type().equals(type)).toList();
    }

    @Test
    void eachCallerHasItsOwnCredentials() throws Exception {
        start("", Prompter.Answer.DENY);
        PasswordAuthentication main = proxy.credentials();
        assertEquals(password(main), password(proxy.credentialsFor("main")));
        assertEquals(password(main), password(proxy.credentialsFor(null)));
        PasswordAuthentication plugin = proxy.credentialsFor("plugin-x");
        assertEquals(main.getUserName(), plugin.getUserName());
        assertNotEquals(password(main), password(plugin));
        assertEquals(
                password(plugin), password(proxy.credentialsFor("plugin-x")), "the same caller keeps its credentials");
        assertNotEquals(password(plugin), password(proxy.credentialsFor("sub-1")));
        assertEquals(64, password(plugin).length(), "32 random bytes in hex");
    }

    @Test
    void aCallersConnectionIsDecidedAsTheCallers() throws Exception {
        start("default deny", Prompter.Answer.ONCE);
        String resp = connect("blocked.example.com:443", proxy.credentialsFor("plugin-x"));
        assertTrue(resp.startsWith("HTTP/1.1 403"), resp);
        Event blocked = network("network.blocked").getFirst();
        assertEquals("plugin-x", blocked.agent());
        assertEquals(3, blocked.turn());
        assertTrue(connect("blocked.example.com:443", proxy.credentials()).startsWith("HTTP/1.1 403"));
        assertEquals("main", network("network.blocked").get(1).agent());
        PasswordAuthentication forged =
                new PasswordAuthentication("jharness", "0".repeat(64).toCharArray());
        assertTrue(
                connect("blocked.example.com:443", forged).startsWith("HTTP/1.1 407"),
                "credentials the proxy never gave out");
        assertEquals(2, network("network.blocked").size());
    }

    @Test
    void theCallerAskerAnswersForItsCallers() throws Exception {
        start("", Prompter.Answer.ONCE);
        List<String> askedFor = new CopyOnWriteArrayList<>();
        List<Operation> ops = new CopyOnWriteArrayList<>();
        proxy.askAs((caller, op) -> {
            askedFor.add(caller);
            ops.add(op);
            return Prompter.Answer.DENY;
        });
        assertNull(proxy.check("api.example.com", 443, "plugin-x"));
        assertEquals(List.of("plugin-x"), askedFor);
        assertEquals(
                "connect api.example.com:443 (for plugin-x)", ops.getFirst().summary());
        assertEquals("plugin-x", ops.getFirst().detail().path("caller").asText());
        assertEquals(Operation.Kind.NETWORK, ops.getFirst().kind());
        assertTrue(prompted.isEmpty(), "the session's prompter isn't asked for another caller");
        Event asked = network("network.asked").getFirst();
        assertEquals("plugin-x", asked.agent());
        assertEquals("plugin-x", asked.body().path("caller").asText());
        Event blocked = network("network.blocked").getFirst();
        assertEquals("plugin-x", blocked.agent());
        assertEquals("denied by the user", blocked.body().path("reason").asText());

        assertNotNull(proxy.check("api.example.com", 443, "main"), "main still asks the session's prompter");
        assertEquals(1, prompted.size());
        assertEquals("connect api.example.com:443", prompted.getFirst().summary());
        assertEquals(List.of("plugin-x"), askedFor);
        Event allowed = network("network.allowed").getFirst();
        assertEquals("main", allowed.agent());
        assertEquals(
                "allowed by the user for this session",
                allowed.body().path("reason").asText());
    }

    @Test
    void aCallersOnceAllowsTheHostForTheSession() throws Exception {
        start("", Prompter.Answer.DENY);
        proxy.askAs((caller, op) -> Prompter.Answer.ONCE);
        assertNotNull(proxy.check("api.example.com", 443, "sub-2"));
        Event allowed = network("network.allowed").getFirst();
        assertEquals("sub-2", allowed.agent());
        assertEquals(
                "allowed by the user for this session",
                allowed.body().path("reason").asText());
        assertNotNull(proxy.check("api.example.com", 443, "main"), "a session allow");
        assertTrue(prompted.isEmpty());
        assertEquals(
                "allowed for this session",
                network("network.allowed").get(1).body().path("reason").asText());
    }

    @Test
    void anUnattendedCallerIsBlockedAndSaysWhy() throws Exception {
        start("", Prompter.Answer.ONCE);
        proxy.askAs((caller, op) -> Prompter.Answer.UNATTENDED);
        assertNull(proxy.check("api.example.com", 443, "sub-3"));
        Event blocked = network("network.blocked").getFirst();
        assertEquals("sub-3", blocked.agent());
        assertTrue(
                blocked.body().path("reason").asText().startsWith("no one could answer"),
                blocked.body().toString());
    }

    @Test
    void withoutACallerAskerTheSessionsPrompterAsks() throws Exception {
        start("", Prompter.Answer.DENY);
        assertNull(proxy.check("api.example.com", 443, "plugin-y"));
        assertEquals(
                List.of("connect api.example.com:443"),
                prompted.stream().map(Operation::summary).toList());
        assertEquals("plugin-y", network("network.blocked").getFirst().agent());
    }
}
