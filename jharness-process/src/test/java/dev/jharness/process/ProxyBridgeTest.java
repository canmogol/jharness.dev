package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

import org.junit.jupiter.api.Test;

/** Spec 185 (D-221): the Linux bridge adds the run's proxy credentials to a request head that has none. */
class ProxyBridgeTest {

    static final byte[] AUTH = ProxyBridge.authHeader("jharness:tok");
    static final String LINE = "Proxy-Authorization: Basic " + Base64.getEncoder().encodeToString("jharness:tok".getBytes(StandardCharsets.UTF_8)) + "\r\n";

    private static String first(String sent) throws IOException {
        return new String(ProxyBridge.firstHead(new ByteArrayInputStream(sent.getBytes(StandardCharsets.ISO_8859_1)), AUTH),
                StandardCharsets.ISO_8859_1);
    }

    /** What Ubuntu 24.04's npm 9.2.0 sent the proxy in release test 3, byte for byte. */
    @Test
    void addsCredentialsToNpm9sConnect() throws IOException {
        String npm9 = "CONNECT registry.npmjs.org:443 HTTP/1.1\r\nHost: registry.npmjs.org:443\r\nProxy-Connection: close\r\n\r\n";
        assertEquals("CONNECT registry.npmjs.org:443 HTTP/1.1\r\n" + LINE + "Host: registry.npmjs.org:443\r\nProxy-Connection: close\r\n\r\n", first(npm9));
        String get = "GET http://127.0.0.1:4873/left-pad HTTP/1.1\r\naccept: application/json\r\nconnection: keep-alive\r\nHost: 127.0.0.1:4873\r\n\r\n";
        assertEquals("GET http://127.0.0.1:4873/left-pad HTTP/1.1\r\n" + LINE + get.substring(get.indexOf("\r\n") + 2), first(get));
    }

    @Test
    void leavesCredentialsOfTheRequestsOwn() throws IOException {
        for (String h : new String[] {"Proxy-Authorization: Basic d3Jvbmc=", "proxy-authorization: Basic d3Jvbmc=", "PROXY-AUTHORIZATION:x"}) {
            String req = "CONNECT h.test:443 HTTP/1.1\r\nHost: h.test:443\r\n" + h + "\r\n\r\n";
            assertEquals(req, first(req), "wrong credentials stay wrong, so the proxy refuses them: " + h);
        }
    }

    @Test
    void readsOnlyTheHeadAndPassesTheRestAsItIs() throws IOException {
        byte[] tunnel = {0x16, 0x03, 0x01, 0x00, 0x05, '\r', '\n', '\r', '\n'};
        String head = "CONNECT h.test:443 HTTP/1.1\r\n\r\n";
        byte[] all = new byte[head.length() + tunnel.length];
        System.arraycopy(head.getBytes(StandardCharsets.US_ASCII), 0, all, 0, head.length());
        System.arraycopy(tunnel, 0, all, head.length(), tunnel.length);
        InputStream in = new ByteArrayInputStream(all);
        assertEquals("CONNECT h.test:443 HTTP/1.1\r\n" + LINE + "\r\n", new String(ProxyBridge.firstHead(in, AUTH), StandardCharsets.ISO_8859_1));
        assertArrayEquals(tunnel, in.readAllBytes(), "the tunnel's bytes are the client's, never read as a head");
    }

    @Test
    void anUnfinishedOrLongHeadOrNoCredentialsPassesUnchanged() throws IOException {
        assertEquals("CONNECT h.test:443 HTTP/1.1\r\nHost: h", first("CONNECT h.test:443 HTTP/1.1\r\nHost: h"));
        assertEquals("", first(""));
        String head = "CONNECT h.test:443 HTTP/1.1\r\n\r\n";
        assertEquals(head, new String(ProxyBridge.firstHead(new ByteArrayInputStream(head.getBytes(StandardCharsets.US_ASCII)), null),
                StandardCharsets.US_ASCII), "no --auth, no change");
        String big = "GET http://h.test/ HTTP/1.1\r\nX: " + "a".repeat(ProxyBridge.MAX_HEAD) + "\r\n\r\n";
        InputStream in = new ByteArrayInputStream(big.getBytes(StandardCharsets.US_ASCII));
        byte[] got = ProxyBridge.firstHead(in, AUTH);
        assertEquals(ProxyBridge.MAX_HEAD, got.length);
        assertEquals(big, new String(got, StandardCharsets.US_ASCII) + new String(in.readAllBytes(), StandardCharsets.US_ASCII),
                "a head over the limit is passed on whole, without credentials");
    }

    @Test
    void refusesBadArguments() {
        for (String[] a : new String[][] {{}, {"s"}, {"s", "1"}, {"s", "1", "--"}, {"s", "1", "--auth"}, {"s", "1", "--auth", "f"},
                {"s", "1", "--serve", "x", "--", "true"}, {"s", "1", "--auth", "a", "--auth", "b", "--", "true"}, {"s", "1", "--what", "--", "true"},
                {"s", "x", "--", "true"}}) {
            assertEquals(125, ProxyBridge.run(a), String.join(" ", a));
        }
        assertEquals(125, ProxyBridge.run(new String[] {"s", "1", "--auth", "/nonexistent/proxy-auth", "--", "true"}), "an unreadable file");
    }
}
