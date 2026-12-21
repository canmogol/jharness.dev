package dev.jharness.net.forge;

import com.sun.net.httpserver.HttpServer;
import dev.jharness.net.http.HttpClients;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.CopyOnWriteArrayList;

/** Spec 172: a local stand-in for a git host's API that records each request and gives a set answer. */
final class FakeForge implements AutoCloseable {

    /** One request as the server saw it: headers by lower-case name. */
    record Seen(String method, String rawPath, String rawQuery, Map<String, String> headers, String body) {
        String header(String name) {
            return headers.get(name.toLowerCase(java.util.Locale.ROOT));
        }
    }

    final List<Seen> seen = new CopyOnWriteArrayList<>();
    /** The API addresses the client was routed from, in order. */
    final List<URI> routed = new CopyOnWriteArrayList<>();

    volatile int status = 201;
    volatile String answer = "{}";
    /** Spec 200: answers by raw path (status and body); a path not here gets {@link #status} and {@link #answer}. */
    final Map<String, Object[]> byPath = new java.util.concurrent.ConcurrentHashMap<>();
    /** Review F8: response headers by raw path, such as GitHub's Link. */
    final Map<String, Map<String, String>> headersByPath = new java.util.concurrent.ConcurrentHashMap<>();
    /** Review F8: answers by raw path and query, before {@link #byPath}. */
    final Map<String, Object[]> byQuery = new java.util.concurrent.ConcurrentHashMap<>();
    /** Review F2: milliseconds between each byte of a body, 0 for all at once. */
    volatile int trickleMs;
    /** With either set, only paths that start with {@link #slowPrefix} or equal {@link #slowAlso} trickle. */
    volatile String slowPrefix;

    volatile String slowAlso;
    private final HttpServer server;

    FakeForge() throws IOException {
        // Loads HttpClients first, as a session does (see GitHubPullsTest#clientsFirst).
        HttpClients.create();
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", ex -> {
            Map<String, String> h = new TreeMap<>();
            ex.getRequestHeaders().forEach((k, v) -> h.put(k.toLowerCase(java.util.Locale.ROOT), String.join(",", v)));
            seen.add(new Seen(
                    ex.getRequestMethod(),
                    ex.getRequestURI().getRawPath(),
                    ex.getRequestURI().getRawQuery(),
                    h,
                    new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
            Object[] set = byQuery.getOrDefault(
                    ex.getRequestURI().getRawPath() + "?" + ex.getRequestURI().getRawQuery(),
                    byPath.get(ex.getRequestURI().getRawPath()));
            headersByPath
                    .getOrDefault(ex.getRequestURI().getRawPath(), Map.of())
                    .forEach((k, v) -> ex.getResponseHeaders().add(k, v));
            int code = set == null ? status : (int) set[0];
            byte[] out = (set == null ? answer : (String) set[1]).getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(code, out.length == 0 ? -1 : out.length);
            try {
                String raw = ex.getRequestURI().getRawPath();
                boolean slow = trickleMs > 0
                        && (slowPrefix == null && slowAlso == null
                                || slowPrefix != null && raw.startsWith(slowPrefix)
                                || raw.equals(slowAlso));
                if (out.length > 0 && slow) {
                    for (byte b : out) {
                        ex.getResponseBody().write(b);
                        ex.getResponseBody().flush();
                        Thread.sleep(
                                trickleMs); // real time: a host that trickles its answer, which the client's deadline
                        // must cut off
                    }
                } else if (out.length > 0) {
                    ex.getResponseBody().write(out);
                }
            } catch (IOException | InterruptedException e) {
                // the client hung up: what a timed-out read does
            }
            ex.close();
        });
        server.setExecutor(java.util.concurrent.Executors.newCachedThreadPool());
        server.start();
    }

    /** Spec 200: {@code path} answers {@code status} with {@code body}. */
    void on(String path, int status, String body) {
        byPath.put(path, new Object[] {status, body});
    }

    URI base() {
        return URI.create("http://127.0.0.1:" + server.getAddress().getPort());
    }

    /** A client that sends to this server in place of the adapter's API, keeping the API's path. */
    ForgeClient client() {
        return new ForgeClient(HttpClients::create, api -> {
            routed.add(api);
            return URI.create(base() + (api.getRawPath() == null ? "" : api.getRawPath()));
        });
    }

    @Override
    public void close() {
        server.stop(0);
    }
}
