package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.testing.Await;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Spec 193 (D-225): {@link PortForward} on its own, with a Unix socket standing in for the bridge in the sandbox. */
class PortForwardTest {

    @TempDir
    Path tmp;

    static int freePort() throws IOException {
        try (ServerSocket s = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            return s.getLocalPort();
        }
    }

    /** A bridge stand-in: answers each connection's first line with "echo: " and the line. */
    static Thread echo(ServerSocketChannel listener) {
        return Thread.ofVirtual().start(() -> {
            while (listener.isOpen()) {
                try (SocketChannel c = listener.accept()) {
                    ByteBuffer b = ByteBuffer.allocate(256);
                    StringBuilder line = new StringBuilder();
                    while (line.indexOf("\n") < 0 && c.read(b) > 0) {
                        b.flip();
                        line.append(StandardCharsets.UTF_8.decode(b));
                        b.clear();
                    }
                    c.write(ByteBuffer.wrap(("echo: " + line).getBytes(StandardCharsets.UTF_8)));
                } catch (IOException e) {
                    return;
                }
            }
        });
    }

    static ServerSocketChannel listen(Path socket) throws IOException {
        ServerSocketChannel l = ServerSocketChannel.open(StandardProtocolFamily.UNIX);
        l.bind(UnixDomainSocketAddress.of(socket));
        return l;
    }

    static String ask(int port, String line) throws IOException {
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), port), 2000);
            s.setSoTimeout(5000);
            s.getOutputStream().write((line + "\n").getBytes(StandardCharsets.UTF_8));
            s.getOutputStream().flush();
            s.shutdownOutput();
            return new String(s.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    @Test
    void connectionsReachTheSocketBothWays() throws Exception {
        Path socket = tmp.resolve("serve.sock");
        int port = freePort();
        try (ServerSocketChannel l = listen(socket);
                PortForward f = PortForward.open(port, socket)) {
            echo(l);
            assertEquals(port, f.port());
            assertEquals("echo: hello\n", ask(port, "hello"));
            assertEquals("echo: again\n", ask(port, "again"), "each connection is piped on its own");
        }
    }

    @Test
    void itListensOnLoopbackOnly() throws Exception {
        int port = freePort();
        try (PortForward f = PortForward.open(port, tmp.resolve("none.sock"))) {
            var field = PortForward.class.getDeclaredField("server");
            field.setAccessible(true);
            ServerSocket s = (ServerSocket) field.get(f);
            assertEquals(
                    InetAddress.getByAddress(new byte[] {127, 0, 0, 1}),
                    s.getInetAddress(),
                    "never the wildcard or another address");
        }
    }

    @Test
    void aBridgeThatListensLateIsStillReached() throws Exception {
        Path socket = tmp.resolve("late.sock");
        int port = freePort();
        try (PortForward f = PortForward.open(port, socket)) {
            Thread late = Thread.ofVirtual().start(() -> {
                try {
                    Thread.sleep(300); // real time: the bridge must start listening after the forward's first try
                    echo(listen(socket));
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
            });
            assertEquals("echo: soon\n", ask(f.port(), "soon"), "the forward waits up to 2 s for the bridge");
            late.join();
        }
    }

    @Test
    void withNoBridgeTheConnectionCloses() throws Exception {
        int port = freePort();
        try (PortForward f = PortForward.open(port, tmp.resolve("never.sock"))) {
            long t0 = System.nanoTime();
            assertEquals("", ask(f.port(), "anyone?"));
            assertTrue(System.nanoTime() - t0 < 10_000_000_000L, "closed after the 2 s wait");
        }
    }

    @Test
    void aTakenPortIsSaidPlainly() throws Exception {
        try (ServerSocket taken = new ServerSocket(0, 1, InetAddress.getByAddress(new byte[] {127, 0, 0, 1}))) {
            int port = taken.getLocalPort();
            OperationException e =
                    assertThrows(OperationException.class, () -> PortForward.open(port, tmp.resolve("x.sock")));
            assertTrue(e.getMessage().startsWith("port " + port + " on this computer is in use"), e.getMessage());
            assertThrows(OperationException.class, () -> PortForward.checkFree(port));
        }
        assertDoesNotThrow(() -> PortForward.checkFree(freePort()));
    }

    /**
     * Spec 193: macOS lets a wildcard bind sit next to a program on one local address (BSD rules with SO_REUSEADDR, which
     * Java sets), so {@link PortForward#checkFree} must find a program on any of the addresses a local client reaches.
     */
    @ParameterizedTest
    @ValueSource(strings = {"127.0.0.1", "::1", "0.0.0.0", "::"})
    void aPortTakenOnAnyLocalAddressIsSaidPlainly(String address) throws Exception {
        ServerSocket taken;
        try {
            taken = new ServerSocket(0, 1, InetAddress.getByName(address));
        } catch (IOException e) {
            assumeTrue(false, "this computer can't listen on " + address + ": " + e.getMessage());
            return;
        }
        try (taken) {
            int port = taken.getLocalPort();
            OperationException e = assertThrows(OperationException.class, () -> PortForward.checkFree(port), address);
            assertTrue(e.getMessage().startsWith("port " + port + " on this computer is in use"), e.getMessage());
        }
    }

    /**
     * Spec 202: CI saw the port still taken right after {@code close} (BindException; and in BackgroundProcessesTest a
     * connection that still got in). The accepting virtual thread holds the socket until it runs again, so with every
     * carrier thread busy the old close returned with the port still listening. Here every carrier spins until the test
     * thread waits inside close; close must not return before the port is free.
     */
    @Test
    void closeReturnsOnlyOnceThePortIsFree() throws Exception {
        int port = freePort();
        Path socket = tmp.resolve("busy.sock");
        try (ServerSocketChannel l = listen(socket)) {
            echo(l);
            PortForward f = PortForward.open(port, socket);
            assertEquals("echo: ready\n", ask(port, "ready"), "the forward accepts");
            Thread acceptor = f.acceptor();
            Await.until("the acceptor to wait in accept again", () -> acceptor.getState() == Thread.State.WAITING);
            java.util.concurrent.atomic.AtomicBoolean spin = new java.util.concurrent.atomic.AtomicBoolean(true);
            int carriers = Runtime.getRuntime().availableProcessors();
            java.util.concurrent.CountDownLatch busy = new java.util.concurrent.CountDownLatch(carriers);
            for (int i = 0; i < carriers; i++) {
                Thread.ofVirtual().start(() -> {
                    busy.countDown();
                    while (spin.get()) {
                        Thread.onSpinWait();
                    }
                });
            }
            Thread closer = Thread.currentThread();
            java.util.concurrent.atomic.AtomicBoolean closing = new java.util.concurrent.atomic.AtomicBoolean();
            Thread release = Thread.ofPlatform().daemon().start(() -> {
                while (!(closing.get() && closer.getState() == Thread.State.TIMED_WAITING) && spin.get()) {
                    Thread.onSpinWait();
                }
                spin.set(false);
            });
            try {
                assertTrue(busy.await(5, java.util.concurrent.TimeUnit.SECONDS), "every carrier is busy");
                closing.set(true);
                f.close();
                assertDoesNotThrow(
                        () -> new ServerSocket(port, 1, InetAddress.getByAddress(new byte[] {127, 0, 0, 1})).close(),
                        "the port is free when close returns");
            } finally {
                spin.set(false);
                release.join();
            }
        }
    }

    @Test
    void closeStopsListening() throws Exception {
        int port = freePort();
        PortForward f = PortForward.open(port, tmp.resolve("c.sock"));
        f.close();
        f.close();
        assertDoesNotThrow(
                () -> new ServerSocket(port, 1, InetAddress.getByAddress(new byte[] {127, 0, 0, 1})).close(),
                "the port is free again");
    }
}
