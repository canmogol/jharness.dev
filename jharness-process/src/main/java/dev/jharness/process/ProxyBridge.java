package dev.jharness.process;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;

/**
 * Runs inside the Linux sandbox's private network namespace (D-049): listens on
 * {@code 127.0.0.1:<port>}, forwards every connection to the egress proxy's Unix socket, and starts
 * the tool as its child. It is the JHarness binary itself ({@code jharness __proxy-bridge}), so no
 * other program is shipped. Arguments: {@code <socket> <port> [--serve <socket> <port>] -- <argv...>}, given by
 * {@link ChildSandbox}; the tool's exit code is the bridge's. A socket of {@code -} means no proxy.
 *
 * <p>Spec 093 (D-126): with {@code --serve}, it also listens on that Unix socket, which the host's {@link PortForward}
 * connects to, and connects each connection to the server's port inside the sandbox.
 */
public final class ProxyBridge {

    public static final String FLAG = "__proxy-bridge";
    public static final String SERVE = "--serve";

    private ProxyBridge() {}

    public static void main(String[] args) {
        System.exit(run(args));
    }

    /** @return the tool's exit code, or 125 when the bridge itself fails */
    public static int run(String[] args) {
        boolean serve = args.length >= 5 && args[2].equals(SERVE);
        int dash = serve ? 5 : 2;
        if (args.length < dash + 2 || !args[dash].equals("--")) {
            System.err.println("jharness: usage: " + FLAG + " <socket> <port> [" + SERVE + " <socket> <port>] -- <command...>");
            return 125;
        }
        int port;
        int served;
        try {
            port = Integer.parseInt(args[1]);
            served = serve ? Integer.parseInt(args[4]) : 0;
        } catch (NumberFormatException e) {
            System.err.println("jharness: bad port in " + String.join(" ", Arrays.asList(args).subList(0, dash)));
            return 125;
        }
        List<String> argv = Arrays.asList(args).subList(dash + 1, args.length);
        if (!args[0].equals("-")) {
            Path socket = Path.of(args[0]);
            ServerSocket server;
            try {
                server = new ServerSocket(port, 50, InetAddress.getByAddress(new byte[] {127, 0, 0, 1}));
            } catch (IOException e) {
                System.err.println("jharness: proxy bridge cannot listen on 127.0.0.1:" + port + ": " + e.getMessage());
                return 125;
            }
            Thread.ofVirtual().name("proxy-bridge").start(() -> accept(server, socket));
        }
        if (serve) {
            Path in = Path.of(args[3]);
            ServerSocketChannel server;
            try {
                server = ServerSocketChannel.open(StandardProtocolFamily.UNIX);
                server.bind(UnixDomainSocketAddress.of(in));
            } catch (IOException e) {
                System.err.println("jharness: bridge cannot listen on " + in + ": " + e.getMessage());
                return 125;
            }
            Thread.ofVirtual().name("serve-bridge").start(() -> serve(server, served));
        }
        try {
            Process p = new ProcessBuilder(argv).inheritIO().start();
            return p.waitFor();
        } catch (IOException e) {
            System.err.println("jharness: cannot start " + argv.getFirst() + ": " + e.getMessage());
            return 127;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return 125;
        }
    }

    private static void accept(ServerSocket server, Path socket) {
        while (true) {
            Socket c;
            try {
                c = server.accept();
            } catch (IOException e) {
                return;
            }
            Thread.ofVirtual().name("proxy-bridge-conn").start(() -> forward(c, socket));
        }
    }

    /** Spec 093: each connection from the host goes to the server's port inside the sandbox, IPv4 or else IPv6 loopback. */
    private static void serve(ServerSocketChannel server, int port) {
        while (true) {
            SocketChannel c;
            try {
                c = server.accept();
            } catch (IOException e) {
                return;
            }
            Thread.ofVirtual().name("serve-bridge-conn").start(() -> {
                try (c) {
                    Socket up = null;
                    for (byte[] a : List.of(new byte[] {127, 0, 0, 1}, new byte[] {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1})) {
                        try {
                            up = new Socket(InetAddress.getByAddress(a), port);
                            break;
                        } catch (IOException e) {
                            // try the next address; the host's client sees a closed connection if none answers
                        }
                    }
                    if (up != null) {
                        try (Socket u = up) {
                            pipe(c, u);
                        }
                    }
                } catch (IOException e) {
                    // closed
                }
            });
        }
    }

    /** Copies both ways between a Unix socket and a TCP socket until both sides are done. */
    static void pipe(SocketChannel unix, Socket tcp) throws IOException {
        Thread back = Thread.ofVirtual().name("bridge-pipe-back").start(() -> {
            try {
                InputStream in = tcp.getInputStream();
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    ByteBuffer b = ByteBuffer.wrap(buf, 0, n);
                    while (b.hasRemaining()) {
                        unix.write(b);
                    }
                }
            } catch (IOException e) {
                // either side closed
            } finally {
                try {
                    unix.shutdownOutput();
                } catch (IOException e) {
                    // closed
                }
            }
        });
        try {
            OutputStream out = tcp.getOutputStream();
            ByteBuffer b = ByteBuffer.allocate(16 * 1024);
            while (unix.read(b) > 0) {
                out.write(b.array(), 0, b.position());
                out.flush();
                b.clear();
            }
            tcp.shutdownOutput();
        } catch (IOException e) {
            // either side closed
        }
        try {
            back.join();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static void forward(Socket client, Path socket) {
        try (client; SocketChannel up = SocketChannel.open(StandardProtocolFamily.UNIX)) {
            up.connect(UnixDomainSocketAddress.of(socket));
            Thread back = Thread.ofVirtual().name("bridge-pipe-back").start(() -> {
                try {
                    OutputStream out = client.getOutputStream();
                    ByteBuffer b = ByteBuffer.allocate(16 * 1024);
                    while (up.read(b) > 0) {
                        out.write(b.array(), 0, b.position());
                        out.flush();
                        b.clear();
                    }
                } catch (IOException e) {
                    // either side closed
                } finally {
                    try {
                        client.shutdownOutput();
                    } catch (IOException e) {
                        // closed
                    }
                }
            });
            try {
                InputStream in = client.getInputStream();
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    ByteBuffer b = ByteBuffer.wrap(buf, 0, n);
                    while (b.hasRemaining()) {
                        up.write(b);
                    }
                }
                up.shutdownOutput();
            } catch (IOException e) {
                // either side closed
            }
            back.join();
        } catch (IOException e) {
            // the proxy socket is gone; the client sees a closed connection
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
