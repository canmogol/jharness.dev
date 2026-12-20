package dev.jharness.process;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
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
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;

/**
 * Runs inside the Linux sandbox's private network namespace (D-049): listens on
 * {@code 127.0.0.1:<port>}, forwards every connection to the egress proxy's Unix socket, and starts
 * the tool as its child. It is the JHarness binary itself ({@code jharness __proxy-bridge}), so no
 * other program is shipped. Arguments: {@code <socket> <port> [--auth <file>] [--serve <socket> <port>] -- <argv...>}, given
 * by {@link ChildSandbox}; the tool's exit code is the bridge's. A socket of {@code -} means no proxy.
 *
 * <p>Spec 185 (D-221): with {@code --auth}, the file holds this run's {@code user:password} for the proxy, and a request
 * whose head has no {@code Proxy-Authorization} gets that header before it reaches the proxy. Ubuntu's and Debian's npm 9
 * never sends the credentials of its proxy URL, so without this the proxy turned every request away with a 407. A head
 * with credentials of its own passes as it is, so wrong ones are still refused.
 *
 * <p>Spec 093 (D-126): with {@code --serve}, it also listens on that Unix socket, which the host's {@link PortForward}
 * connects to, and connects each connection to the server's port inside the sandbox.
 */
public final class ProxyBridge {

    public static final String FLAG = "__proxy-bridge";
    public static final String SERVE = "--serve";
    public static final String AUTH = "--auth";
    /** The longest request head the bridge reads to add credentials; a longer one passes as it is (the proxy refuses it). */
    static final int MAX_HEAD = 16 * 1024;

    private ProxyBridge() {}

    public static void main(String[] args) {
        System.exit(run(args));
    }

    /** @return the tool's exit code, or 125 when the bridge itself fails */
    public static int run(String[] args) {
        String usage = "jharness: usage: " + FLAG + " <socket> <port> [" + AUTH + " <file>] [" + SERVE
                + " <socket> <port>] -- <command...>";
        if (args.length < 2) {
            System.err.println(usage);
            return 125;
        }
        int dash = 2;
        String authFile = null;
        String serveSocket = null;
        String servePort = null;
        while (dash < args.length && !args[dash].equals("--")) {
            if (args[dash].equals(AUTH) && dash + 1 < args.length && authFile == null) {
                authFile = args[dash + 1];
                dash += 2;
            } else if (args[dash].equals(SERVE) && dash + 2 < args.length && serveSocket == null) {
                serveSocket = args[dash + 1];
                servePort = args[dash + 2];
                dash += 3;
            } else {
                System.err.println(usage);
                return 125;
            }
        }
        if (dash + 1 >= args.length) {
            System.err.println(usage);
            return 125;
        }
        boolean serve = serveSocket != null;
        int port;
        int served;
        try {
            port = Integer.parseInt(args[1]);
            served = serve ? Integer.parseInt(servePort) : 0;
        } catch (NumberFormatException e) {
            System.err.println("jharness: bad port in "
                    + String.join(" ", Arrays.asList(args).subList(0, dash)));
            return 125;
        }
        byte[] auth = null;
        if (authFile != null) {
            try {
                auth = authHeader(Files.readString(Path.of(authFile), StandardCharsets.UTF_8)
                        .strip());
            } catch (IOException e) {
                System.err.println("jharness: proxy bridge cannot read " + authFile + ": " + e.getMessage());
                return 125;
            }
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
            byte[] header = auth;
            Thread.ofVirtual().name("proxy-bridge").start(() -> accept(server, socket, header));
        }
        if (serve) {
            Path in = Path.of(serveSocket);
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

    private static void accept(ServerSocket server, Path socket, byte[] auth) {
        while (true) {
            Socket c;
            try {
                c = server.accept();
            } catch (IOException e) {
                return;
            }
            Thread.ofVirtual().name("proxy-bridge-conn").start(() -> forward(c, socket, auth));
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
                    for (byte[] a : List.of(
                            new byte[] {127, 0, 0, 1}, new byte[] {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1})) {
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

    /** The header line the bridge adds, {@code Proxy-Authorization: Basic ...} with CRLF, for {@code user:password}. */
    static byte[] authHeader(String userPassword) {
        return ("Proxy-Authorization: Basic "
                        + Base64.getEncoder().encodeToString(userPassword.getBytes(StandardCharsets.UTF_8)) + "\r\n")
                .getBytes(StandardCharsets.US_ASCII);
    }

    /**
     * The first bytes to send the proxy: the client's request head, with {@code auth} after its request line when the head has
     * no {@code Proxy-Authorization} of its own. Reads at most {@link #MAX_HEAD} bytes; when the head doesn't end by then, or the
     * client stops first, returns what it read unchanged. The rest of the connection is copied as it is: the proxy reads one
     * request a connection, and a tunnel's bytes are the client's.
     */
    static byte[] firstHead(InputStream in, byte[] auth) throws IOException {
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        int end = -1;
        int b;
        while (head.size() < MAX_HEAD && (b = in.read()) >= 0) {
            head.write(b);
            int n = head.size();
            if (n >= 4 && b == '\n') {
                byte[] h = head.toByteArray();
                if (h[n - 2] == '\r' && h[n - 3] == '\n' && h[n - 4] == '\r') {
                    end = n;
                    break;
                }
            }
        }
        byte[] h = head.toByteArray();
        if (end < 0 || auth == null) {
            return h;
        }
        if (h.length + auth.length > MAX_HEAD) {
            // Spec 185: with the header it would pass the proxy's limit; without, the proxy answers a 407 the tool
            // understands.
            return h;
        }
        String text = new String(h, StandardCharsets.ISO_8859_1);
        int line = text.indexOf("\r\n");
        for (String l : text.substring(line + 2).split("\r\n")) {
            if (l.isEmpty()) {
                continue;
            }
            int c = l.indexOf(':');
            if (l.charAt(0) == ' '
                    || l.charAt(0) == '\t'
                    || c < 0
                    || l.substring(0, c).strip().equalsIgnoreCase("proxy-authorization")) {
                // Spec 185: credentials of its own, however written, or a line the proxy refuses (a folded line, no
                // colon):
                // passed unchanged, so the proxy decides on what the client sent.
                return h;
            }
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream(h.length + auth.length);
        out.write(h, 0, line + 2);
        out.write(auth);
        out.write(h, line + 2, h.length - line - 2);
        return out.toByteArray();
    }

    private static void forward(Socket client, Path socket, byte[] auth) {
        try (client;
                SocketChannel up = SocketChannel.open(StandardProtocolFamily.UNIX)) {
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
                InputStream in = new BufferedInputStream(client.getInputStream());
                ByteBuffer first = ByteBuffer.wrap(firstHead(in, auth));
                while (first.hasRemaining()) {
                    up.write(first);
                }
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
