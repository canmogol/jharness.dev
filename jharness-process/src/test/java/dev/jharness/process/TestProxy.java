package dev.jharness.process;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.net.EgressProxy;
import dev.jharness.net.NetworkRules;
import dev.jharness.net.Rule;
import dev.jharness.net.RulesFile;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/**
 * A stub HTTP server, the real egress proxy allowing only that server, and the OS sandbox with a
 * route to the proxy (spec 013). {@link #sandbox} is unavailable when this OS has no sandbox.
 */
final class TestProxy implements AutoCloseable {

    static final String BODY = "hello from stub";

    final ServerSocket stub;
    final EgressProxy proxy;
    final ChildSandbox sandbox;
    final Path sessionDir;
    /** Spec 149: paths the stub answers with a body of its own, such as a small npm registry; others get {@link #BODY}. */
    final java.util.Map<String, byte[]> routes = new java.util.concurrent.ConcurrentHashMap<>();
    /** The proxy's allow rules; {@link #tls} adds one for its server. */
    private final List<Rule> allow = new java.util.concurrent.CopyOnWriteArrayList<>();

    private ServerSocket tlsStub;

    TestProxy(Path workspace, EventBus bus, Path tmp) throws Exception {
        this(workspace, bus, tmp, Path.of(System.getProperty("user.home")));
    }

    /** As above, with the sandbox hiding the credential files of {@code home} (spec 186). */
    TestProxy(Path workspace, EventBus bus, Path tmp, Path home) throws Exception {
        stub = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        Thread.ofVirtual().start(() -> serve(stub));
        allow.add(RulesFile.rule(Rule.Action.ALLOW, "127.0.0.1:" + stub.getLocalPort(), "test"));
        proxy = EgressProxy.start(
                () -> new NetworkRules(
                        RulesFile.empty(tmp.resolve("g")), RulesFile.empty(tmp.resolve("p")), true, allow),
                null,
                bus,
                () -> Origin.main(1),
                tmp.resolve("p"));
        // Unix socket paths are short (104 bytes on macOS); @TempDir paths can be long.
        sessionDir = Files.createTempDirectory("jh-net-");
        Path sock = sessionDir.resolve("proxy.sock");
        ChildSandbox base = TestSandboxes.in(workspace, home);
        if (base.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP && base.available()) {
            proxy.serveUnix(sock);
        }
        var cred = proxy.credentials();
        sandbox = base.withProxy(
                new ChildSandbox.ProxyRoute(
                        proxy.address().getPort(), sock, cred.getUserName(), new String(cred.getPassword())),
                ChildSandbox.selfBridgeCommand());
    }

    int stubPort() {
        return stub.getLocalPort();
    }

    String password() {
        return new String(proxy.credentials().getPassword());
    }

    String proxyUrl() {
        return "http://" + EgressProxy.USER + ":" + password() + "@127.0.0.1:"
                + proxy.address().getPort();
    }

    /**
     * Spec 185 (review F1): the same stub over TLS, with a certificate for 127.0.0.1 from a fresh CA, allowed by the proxy, so
     * a client reaches it only by CONNECT through the proxy. The CA's PEM is written to {@code caPem}.
     *
     * @return the TLS port
     */
    int tls(Path caPem) throws Exception {
        Path dir = Files.createTempDirectory(sessionDir, "tls-");
        String keytool =
                Path.of(System.getProperty("java.home"), "bin", "keytool").toString();
        String pw = "changeit";
        String ca = dir.resolve("ca.p12").toString();
        String srv = dir.resolve("srv.p12").toString();
        keytool(
                keytool,
                "-genkeypair",
                "-alias",
                "ca",
                "-keyalg",
                "EC",
                "-groupname",
                "secp256r1",
                "-dname",
                "CN=jharness test CA",
                "-ext",
                "bc:c",
                "-validity",
                "2",
                "-keystore",
                ca,
                "-storepass",
                pw,
                "-storetype",
                "PKCS12");
        keytool(
                keytool,
                "-genkeypair",
                "-alias",
                "srv",
                "-keyalg",
                "EC",
                "-groupname",
                "secp256r1",
                "-dname",
                "CN=127.0.0.1",
                "-validity",
                "2",
                "-keystore",
                srv,
                "-storepass",
                pw,
                "-storetype",
                "PKCS12");
        String csr = dir.resolve("srv.csr").toString();
        String crt = dir.resolve("srv.pem").toString();
        keytool(keytool, "-certreq", "-alias", "srv", "-keystore", srv, "-storepass", pw, "-file", csr);
        keytool(
                keytool,
                "-gencert",
                "-alias",
                "ca",
                "-keystore",
                ca,
                "-storepass",
                pw,
                "-infile",
                csr,
                "-outfile",
                crt,
                "-rfc",
                "-ext",
                "san=ip:127.0.0.1,dns:localhost",
                "-ext",
                "eku=serverAuth",
                "-validity",
                "2");
        keytool(
                keytool,
                "-exportcert",
                "-rfc",
                "-alias",
                "ca",
                "-keystore",
                ca,
                "-storepass",
                pw,
                "-file",
                caPem.toString());
        keytool(
                keytool,
                "-importcert",
                "-noprompt",
                "-alias",
                "ca",
                "-file",
                caPem.toString(),
                "-keystore",
                srv,
                "-storepass",
                pw);
        keytool(keytool, "-importcert", "-noprompt", "-alias", "srv", "-file", crt, "-keystore", srv, "-storepass", pw);
        java.security.KeyStore ks = java.security.KeyStore.getInstance("PKCS12");
        try (InputStream in = Files.newInputStream(Path.of(srv))) {
            ks.load(in, pw.toCharArray());
        }
        javax.net.ssl.KeyManagerFactory kmf =
                javax.net.ssl.KeyManagerFactory.getInstance(javax.net.ssl.KeyManagerFactory.getDefaultAlgorithm());
        kmf.init(ks, pw.toCharArray());
        javax.net.ssl.SSLContext ctx = javax.net.ssl.SSLContext.getInstance("TLS");
        ctx.init(kmf.getKeyManagers(), null, null);
        tlsStub = ctx.getServerSocketFactory().createServerSocket(0, 50, InetAddress.getLoopbackAddress());
        allow.add(RulesFile.rule(Rule.Action.ALLOW, "127.0.0.1:" + tlsStub.getLocalPort(), "test"));
        proxy.reload();
        ServerSocket s = tlsStub;
        Thread.ofVirtual().start(() -> serve(s));
        return tlsStub.getLocalPort();
    }

    private static void keytool(String... argv) throws Exception {
        Process p = new ProcessBuilder(argv).redirectErrorStream(true).start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        if (p.waitFor() != 0) {
            throw new IllegalStateException(String.join(" ", argv) + ": " + out);
        }
    }

    /** Answers a request for a path in {@link #routes} with its body, and every other request with {@link #BODY}. */
    private void serve(ServerSocket stub) {
        while (!stub.isClosed()) {
            try (Socket c = stub.accept()) {
                InputStream in = c.getInputStream();
                StringBuilder head = new StringBuilder();
                int b;
                while ((b = in.read()) >= 0) {
                    head.append((char) b);
                    if (head.toString().endsWith("\r\n\r\n")) {
                        break;
                    }
                }
                String[] start = head.toString().split("\r\n", 2)[0].split(" ");
                String path = start.length > 1 ? start[1].replaceFirst("^http://[^/]+", "") : "/";
                byte[] body = routes.getOrDefault(path, BODY.getBytes(StandardCharsets.US_ASCII));
                int status = routes.containsKey(path) || routes.isEmpty() ? 200 : 404;
                if (status == 404) {
                    body = new byte[0];
                }
                OutputStream out = c.getOutputStream();
                out.write(("HTTP/1.1 " + status + (status == 200 ? " OK" : " Not Found") + "\r\nContent-Length: "
                                + body.length + "\r\nConnection: close\r\n\r\n")
                        .getBytes(StandardCharsets.US_ASCII));
                out.write(body);
                out.flush();
            } catch (IOException e) {
                // closed
            }
        }
    }

    @Override
    public void close() throws IOException {
        proxy.close();
        stub.close();
        if (tlsStub != null) {
            tlsStub.close();
        }
    }
}
