package dev.jharness.net.http;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.security.Caller;
import java.net.Authenticator;
import java.net.InetSocketAddress;
import java.net.PasswordAuthentication;
import java.net.http.HttpClient;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/** Spec 155: a client built on another caller's thread answers the proxy with that caller's credentials (spec 128 review). */
class HttpClientsCallerTest {

    final InetSocketAddress at = new InetSocketAddress(java.net.InetAddress.getLoopbackAddress(), 47_123);
    final PasswordAuthentication main = new PasswordAuthentication("jharness", "main-token".toCharArray());

    @AfterEach
    void tearDown() {
        HttpClients.stopProxy(at);
    }

    private static PasswordAuthentication answer(HttpClient c, int port, Authenticator.RequestorType type) {
        Authenticator a = c.authenticator().orElseThrow();
        return a.requestPasswordAuthenticationInstance(
                "127.0.0.1", null, port, "http", "jharness", "basic", null, type);
    }

    private static String password(PasswordAuthentication a) {
        return a == null ? null : new String(a.getPassword());
    }

    @Test
    void eachCallersClientAnswersWithItsOwnCredentials() {
        HttpClients.useProxy(
                at, main, caller -> new PasswordAuthentication("jharness", (caller + "-token").toCharArray()));
        HttpClient mine = HttpClients.create();
        HttpClient plugin = Caller.as("plugin-x", HttpClients::create);
        assertEquals("main-token", password(answer(mine, at.getPort(), Authenticator.RequestorType.PROXY)));
        assertEquals("plugin-x-token", password(answer(plugin, at.getPort(), Authenticator.RequestorType.PROXY)));
        assertNull(answer(plugin, at.getPort() + 1, Authenticator.RequestorType.PROXY), "another proxy gets nothing");
        assertNull(answer(plugin, at.getPort(), Authenticator.RequestorType.SERVER), "a server gets nothing");
        assertNull(answer(mine, at.getPort() + 1, Authenticator.RequestorType.PROXY));
    }

    @Test
    void withoutPerCallerCredentialsEveryoneUsesTheSessions() {
        HttpClients.useProxy(at, main);
        HttpClient plugin = Caller.as("plugin-x", HttpClients::create);
        assertEquals("main-token", password(answer(plugin, at.getPort(), Authenticator.RequestorType.PROXY)));
    }

    @Test
    void noProxyNoAuthenticator() {
        HttpClients.stopProxy(at);
        assertFalse(HttpClients.proxied());
        assertTrue(Caller.as("plugin-x", HttpClients::create).authenticator().isEmpty());
    }
}
