package dev.jharness.testing;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.ConnectException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import org.junit.jupiter.api.Test;

class ChaosServerTest {

    @Test
    void theRefusedPortIsOutsideTheRangeOtherServersAreGiven() {
        // A port that was only free for a moment was given to another test's server in CI, so the "refused"
        // connection reached a server that closed it instead.
        for (int i = 0; i < 50; i++) {
            int port = URI.create(ChaosServer.refusedUrl()).getPort();
            assertTrue(port >= ChaosServer.REFUSED_FROM && port < ChaosServer.REFUSED_TO, "port " + port);
        }
    }

    @Test
    void aConnectionToTheRefusedUrlIsRefused() {
        int port = URI.create(ChaosServer.refusedUrl()).getPort();
        assertThrows(ConnectException.class, () -> {
            try (Socket s = new Socket()) {
                s.connect(new InetSocketAddress(InetAddress.getLoopbackAddress(), port), 5_000);
            }
        });
    }
}
