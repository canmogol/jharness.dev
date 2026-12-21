package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.process.Executables;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 200, AC-04, AC-07, AC-09: {@code prList} and {@code prView} through {@code api.git} in a session. They are git
 * reads, so no git question is asked; the request goes to the egress proxy, whose network rules decide the API host
 * (denied here, so nothing leaves the machine); the token never reaches the log; offline mode refuses both.
 */
class GitPullReadsSessionTest {

    @TempDir
    Path tmp;

    ReplayProvider replay;

    private Path home() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path f = Files.createDirectories(home.resolve(".jharness")).resolve("secrets");
        Files.writeString(f, "GH_200=tok-gh-200-secret\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-------"));
        return home;
    }

    private Path repo() throws Exception {
        var git = Executables.resolve("git", tmp);
        assumeTrue(git.isPresent(), "no git");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        for (List<String> cmd : List.of(
                List.of("init", "-q", "-b", "main"),
                List.of("remote", "add", "origin", "https://github.com/acme/menu.git"))) {
            List<String> argv =
                    new java.util.ArrayList<>(List.of(git.get().path().toString()));
            argv.addAll(cmd);
            assertEquals(
                    0, new ProcessBuilder(argv).directory(ws.toFile()).start().waitFor());
        }
        return ws;
    }

    static final String CODE =
            "```js\nconst out = [];\nfor (const r of [{op: 'prList'}, {op: 'prView', number: 3}]) {\n"
                    + "  try { out.push(api.git(r)); } catch (e) { out.push('ERR ' + e.message); }\n}\nout.join('\\n')\n```";

    @Test
    void readsDontAskAndTheTokenStaysOutOfTheLog() throws Exception {
        Path home = home();
        Path ws = repo();
        List<Operation> asked = new CopyOnWriteArrayList<>();
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse("{\"git\":{\"credentials\":{\"github.com/acme\":\"GH_200\"}}}", "t"),
                Session.Access.prompter(op -> {
                            asked.add(op);
                            return Prompter.Answer.DENY;
                        })
                        .trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(CODE, "done"), bus, turns))) {
            s.loop().turn("which pull requests are open?", d -> {});
            log = s.logPath();
        }
        String result = replay.requests().get(1).messages().getLast().content();
        assertTrue(
                asked.stream()
                        .noneMatch(o -> o.kind() == Operation.Kind.GIT_READ || o.kind() == Operation.Kind.GIT_WRITE),
                asked.toString());
        assertEquals(2, result.split("ERR ", -1).length - 1, "both reads stopped at the proxy, not before: " + result);
        assertTrue(result.contains("api.github.com"), result);
        assertFalse(result.contains("tok-gh-200-secret"), result);
        List<JsonNode> events = SessionLog.read(log);
        assertTrue(
                events.stream()
                        .filter(e -> e.get("type").asText().equals("api.call"))
                        .anyMatch(e -> e.toString().contains("\"git\"")),
                "api.call");
        assertTrue(events.stream()
                .noneMatch(e -> e.get("type").asText().equals("permission.asked")
                        && e.toString().contains("\"git")));
        assertFalse(events.toString().contains("tok-gh-200-secret"), "no token in the log");
    }

    // --- Review F9: a fake GitHub Enterprise Server the session reaches through its proxy, over TLS ---------------

    private com.sun.net.httpserver.HttpsServer api;
    private javax.net.ssl.SSLContext before;
    private volatile int status = 200;

    /** An HTTPS stand-in for a GitHub Enterprise Server on 127.0.0.1, trusted by this JVM's default context while the test runs. */
    private int startApi() throws Exception {
        Path ks = tmp.resolve("api.p12");
        Process kt = new ProcessBuilder(
                        Path.of(System.getProperty("java.home"), "bin", "keytool")
                                .toString(),
                        "-genkeypair",
                        "-alias",
                        "api",
                        "-keyalg",
                        "EC",
                        "-groupname",
                        "secp256r1",
                        "-dname",
                        "CN=127.0.0.1",
                        "-ext",
                        "SAN=ip:127.0.0.1",
                        "-validity",
                        "2",
                        "-storetype",
                        "PKCS12",
                        "-keystore",
                        ks.toString(),
                        "-storepass",
                        "changeit",
                        "-keypass",
                        "changeit")
                .redirectErrorStream(true)
                .start();
        String out = new String(kt.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        assertEquals(0, kt.waitFor(), out);
        java.security.KeyStore store = java.security.KeyStore.getInstance("PKCS12");
        try (var in = Files.newInputStream(ks)) {
            store.load(in, "changeit".toCharArray());
        }
        var kmf = javax.net.ssl.KeyManagerFactory.getInstance(javax.net.ssl.KeyManagerFactory.getDefaultAlgorithm());
        kmf.init(store, "changeit".toCharArray());
        var serverCtx = javax.net.ssl.SSLContext.getInstance("TLS");
        serverCtx.init(kmf.getKeyManagers(), null, null);
        var tmf =
                javax.net.ssl.TrustManagerFactory.getInstance(javax.net.ssl.TrustManagerFactory.getDefaultAlgorithm());
        tmf.init(store);
        var clientCtx = javax.net.ssl.SSLContext.getInstance("TLS");
        clientCtx.init(null, tmf.getTrustManagers(), null);
        before = javax.net.ssl.SSLContext.getDefault();
        javax.net.ssl.SSLContext.setDefault(clientCtx);
        api = com.sun.net.httpserver.HttpsServer.create(
                new java.net.InetSocketAddress(java.net.InetAddress.getLoopbackAddress(), 0), 0);
        api.setHttpsConfigurator(new com.sun.net.httpserver.HttpsConfigurator(serverCtx));
        api.createContext("/", ex -> {
            String auth = String.valueOf(ex.getRequestHeaders().getFirst("Authorization"));
            String body = status == 200
                    ? "[{\"number\": 5, \"title\": \"Add the menu\", \"html_url\": \"https://127.0.0.1/acme/menu/pull/5\", \"state\": \"open\","
                            + " \"draft\": false, \"head\": {\"ref\": \"work\", \"sha\": \"6dcb09b5b57875f334f61aebed695e2e4193db5e\"}, \"base\": {\"ref\": \"main\"},"
                            + " \"user\": {\"login\": \"octo\"}, \"updated_at\": \"2026-12-18T10:00:00Z\"}]"
                    : "{\"message\": \"Bad credentials: " + auth + "\"}"; // a host that echoes the header back
            byte[] b = body.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(status, b.length);
            ex.getResponseBody().write(b);
            ex.close();
        });
        api.start();
        return api.getAddress().getPort();
    }

    @AfterEach
    void stopApi() {
        if (api != null) {
            api.stop(0);
        }
        if (before != null) {
            javax.net.ssl.SSLContext.setDefault(before);
        }
    }

    private Path repoOn(String url) throws Exception {
        var git = Executables.resolve("git", tmp);
        assumeTrue(git.isPresent(), "no git");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        for (List<String> cmd : List.of(List.of("init", "-q", "-b", "main"), List.of("remote", "add", "origin", url))) {
            List<String> argv =
                    new java.util.ArrayList<>(List.of(git.get().path().toString()));
            argv.addAll(cmd);
            assertEquals(
                    0, new ProcessBuilder(argv).directory(ws.toFile()).start().waitFor());
        }
        return ws;
    }

    private String settings(int port) {
        return "{\"git\":{\"credentials\":{\"127.0.0.1:" + port + "/acme\":\"GH_200\"},\"hosts\":{\"127.0.0.1:" + port
                + "\":\"github\"}}}";
    }

    /** Review F9: a reachable API that refuses the token and echoes it: the token reaches neither the agent nor the log. */
    @Test
    void anEchoedTokenStaysOutOfTheResultAndTheLog() throws Exception {
        int port = startApi();
        status = 401;
        Path home = home();
        Files.writeString(Session.generalNetworkRules(home), "allow 127.0.0.1:" + port + "\n");
        Path ws = repoOn("https://127.0.0.1:" + port + "/acme/menu.git");
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(settings(port), "t"),
                Session.Access.prompter(op -> Prompter.Answer.DENY).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(CODE, "done"), bus, turns))) {
            s.loop().turn("which pull requests are open?", d -> {});
            log = s.logPath();
        }
        String result = replay.requests().get(1).messages().getLast().content();
        assertTrue(
                result.contains(
                        "GitHub refused reading the pull requests on acme/menu (HTTP 401): Bad credentials: Bearer ***"),
                result);
        assertFalse(result.contains("tok-gh-200-secret"), result);
        String all = Files.readString(log);
        assertFalse(all.contains("tok-gh-200-secret"), "no token in the log");
        List<JsonNode> events = SessionLog.read(log);
        JsonNode needed = events.stream()
                .filter(e -> e.get("type").asText().equals("git.credentials_needed"))
                .findFirst()
                .orElseThrow();
        assertTrue(needed.get("refused").asBoolean());
        assertEquals("host", needed.get("source").asText());
    }

    /** Review F9: plan mode allows the reads (they change nothing); a successful list emits a host-stamped git.pr_listed. */
    @Test
    void planModeReadsAndTheEventIsHostStamped() throws Exception {
        int port = startApi();
        Path home = home();
        Files.writeString(Session.generalNetworkRules(home), "allow 127.0.0.1:" + port + "\n");
        Path ws = repoOn("https://127.0.0.1:" + port + "/acme/menu.git");
        Path log;
        String code = "```js\napi.git({op: 'prList'})\n```";
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(settings(port), "t"),
                Session.Access.prompter(op -> Prompter.Answer.DENY).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(code, "done"), bus, turns))) {
            s.mode("plan", "user");
            s.loop().turn("which pull requests are open?", d -> {});
            log = s.logPath();
        }
        String result = replay.requests().get(1).messages().getLast().content();
        assertTrue(result.contains("#5 work → main: Add the menu"), result);
        JsonNode listed = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("git.pr_listed"))
                .findFirst()
                .orElseThrow();
        assertEquals("host", listed.get("source").asText());
        assertEquals("github", listed.get("provider").asText());
        assertEquals("127.0.0.1:" + port, listed.get("host").asText());
        assertEquals(1, listed.get("count").asInt());
        assertFalse(Files.readString(log).contains("tok-gh-200-secret"));
    }

    @Test
    void offlineModeRefusesBoth() throws Exception {
        Path home = home();
        Path ws = repo();
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse("{\"offline\": true, \"git\":{\"credentials\":{\"github.com/acme\":\"GH_200\"}}}", "t"),
                Session.Access.prompter(op -> Prompter.Answer.DENY).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(CODE, "done"), bus, turns))) {
            s.loop().turn("which pull requests are open?", d -> {});
        }
        String result = replay.requests().get(1).messages().getLast().content();
        assertTrue(
                result.contains("offline mode: git prList needs the network")
                        && result.contains("offline mode: git prView needs the network"),
                result);
    }
}
