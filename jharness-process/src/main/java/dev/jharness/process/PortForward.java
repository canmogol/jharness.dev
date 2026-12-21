package dev.jharness.process;

import java.io.IOException;
import java.net.BindException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.SocketChannel;
import java.nio.file.Path;

/**
 * Spec 093 (D-126), Linux: lets the user's computer reach a server in the sandbox. Listens on {@code 127.0.0.1:port} only and
 * pipes each connection to the Unix socket where {@link ProxyBridge} listens inside the sandbox; the bridge connects it to
 * the server. It opens no outbound connection: the only thing it connects to is that socket. On macOS the server listens
 * itself, and {@link #checkFree} only says whether the port is taken.
 */
public final class PortForward implements AutoCloseable {

    /** Spec 202: how long {@link #close} waits for the listening socket to be released. */
    static final java.time.Duration CLOSE_WAIT = java.time.Duration.ofSeconds(5);

    private final ServerSocket server;
    private final Path socket;
    private volatile Thread acceptor;

    private PortForward(ServerSocket server, Path socket) {
        this.server = server;
        this.socket = socket;
    }

    /** Listens on {@code 127.0.0.1:port}; throws when the port is in use. */
    public static PortForward open(int port, Path socket) {
        ServerSocket s;
        try {
            s = new ServerSocket(port, 50, InetAddress.getByAddress(new byte[] {127, 0, 0, 1}));
        } catch (IOException e) {
            throw inUse(port, e);
        }
        PortForward f = new PortForward(s, socket);
        f.acceptor = Thread.ofVirtual().name("port-forward-" + port).start(f::accept);
        return f;
    }

    /**
     * macOS: whether another program already listens on {@code port}; throws if so. Spec 193: each address a local client
     * reaches is tried on its own, since BSD lets a wildcard bind sit next to a program on {@code 127.0.0.1} or {@code ::1}.
     * Only {@code 127.0.0.1} must be bindable; a computer without IPv6 skips the IPv6 addresses.
     */
    public static void checkFree(int port) {
        bindOnce(port, new byte[] {127, 0, 0, 1}, true);
        bindOnce(port, new byte[] {0, 0, 0, 0}, true);
        byte[] loop6 = new byte[16];
        loop6[15] = 1;
        bindOnce(port, loop6, false);
        bindOnce(port, new byte[16], false);
    }

    private static void bindOnce(int port, byte[] address, boolean required) {
        InetAddress a;
        try {
            a = InetAddress.getByAddress(address);
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
        try {
            new ServerSocket(port, 1, a).close(); // free on this address
        } catch (BindException e) {
            if (required || inUseMessage(e)) {
                throw inUse(port, e);
            }
        } catch (IOException e) {
            if (required) {
                throw inUse(port, e);
            }
        }
    }

    private static boolean inUseMessage(BindException e) {
        return e.getMessage() != null
                && e.getMessage().toLowerCase(java.util.Locale.ROOT).contains("in use");
    }

    private static OperationException inUse(int port, IOException e) {
        return new OperationException(
                "port " + port + " on this computer is in use, so the server can't be reached there (" + e.getMessage()
                        + "); stop what uses it, or stop the background process that serves it");
    }

    public int port() {
        return server.getLocalPort();
    }

    /** The thread that accepts connections, for tests (spec 202). */
    Thread acceptor() {
        return acceptor;
    }

    private void accept() {
        while (true) {
            Socket c;
            try {
                c = server.accept();
            } catch (IOException e) {
                return;
            }
            Thread.ofVirtual().name("jharness-port-forward").start(() -> forward(c));
        }
    }

    private void forward(Socket client) {
        try (client;
                SocketChannel up = connect()) {
            if (up != null) {
                ProxyBridge.pipe(up, client);
            }
        } catch (IOException e) {
            // either side closed
        }
    }

    /** The bridge's socket; right after the start it may not listen yet, so this tries for up to 2 seconds. */
    private SocketChannel connect() throws IOException {
        long end = System.nanoTime() + 2_000_000_000L;
        while (true) {
            SocketChannel ch = SocketChannel.open(StandardProtocolFamily.UNIX);
            try {
                ch.connect(UnixDomainSocketAddress.of(socket));
                return ch;
            } catch (IOException e) {
                ch.close();
                if (System.nanoTime() > end) {
                    return null;
                }
            }
            try {
                Thread.sleep(50);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return null;
            }
        }
    }

    /**
     * Stops listening; when it returns the port is free. Spec 202: a virtual thread blocked in {@code accept} holds the
     * socket open after {@code server.close()} until that thread runs again (the JDK closes the file descriptor when the
     * last thread leaves its I/O call), so until then the port still took connections and couldn't be bound. Waiting for
     * the accepting thread to end is waiting for that release.
     */
    @Override
    public void close() {
        try {
            server.close();
        } catch (IOException e) {
            // already closed
        }
        Thread t = acceptor;
        if (t != null && t != Thread.currentThread()) {
            try {
                t.join(CLOSE_WAIT);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
    }
}
