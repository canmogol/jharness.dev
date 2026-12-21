package dev.jharness.net.models;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.net.Rule;
import dev.jharness.net.RulesFile;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.function.LongConsumer;

/**
 * The local models folder (spec 075, AC-02): {@code ~/.cache/jharness/models}. It is outside {@code ~/.jharness}
 * because child processes can't read that folder (D-048), and the model helper must read the weights.
 *
 * <p>A download goes through the session's HTTP client, so through the egress proxy and the user's rules file. It
 * writes to a temporary file in the folder while hashing, and moves the file into place only when its size and
 * SHA-256 match; any failure removes the temporary file, so a wrong or partial file is never kept.
 */
public final class ModelStore {

    static final int MAX_REDIRECTS = 5;
    static final Duration HEAD_TIMEOUT = Duration.ofSeconds(30);

    private final Path folder;

    public ModelStore(Path folder) {
        this.folder = folder;
    }

    /** {@code ~/.cache/jharness/models}. */
    public static Path folder(Path home) {
        return home.resolve(".cache").resolve("jharness").resolve("models");
    }

    /** Where the model helper unpacks its Rust kernel library: the only folder it may write to (AC-04). */
    public static Path kernelCache(Path home) {
        return folder(home).resolve("kernels");
    }

    public Path folder() {
        return folder;
    }

    public Path path(LocalModel m) {
        return folder.resolve(m.file());
    }

    /** Whether the file is there with the right size; the checksum was checked when it was written. */
    public boolean present(LocalModel m) {
        Path p = path(m);
        try {
            return Files.isRegularFile(p) && Files.size(p) == m.bytes();
        } catch (IOException e) {
            return false;
        }
    }

    /** The hosts in {@link LocalModels#HOSTS} that no {@code allow} line of the rules file names. */
    public static List<String> missingRules(RulesFile rules) {
        List<String> missing = new ArrayList<>();
        for (String h : LocalModels.HOSTS) {
            String target =
                    RulesFile.rule(Rule.Action.ALLOW, h, "models").target().toString();
            boolean named = rules.rules().stream()
                    .anyMatch(r -> r.action() == Rule.Action.ALLOW
                            && r.port() == 0
                            && r.target().toString().equals(target));
            if (!named) {
                missing.add(h);
            }
        }
        return missing;
    }

    /**
     * Downloads {@code m} and checks it.
     *
     * @param progress called with the bytes written so far
     * @return the model's path
     */
    public Path pull(LocalModel m, HttpClient client, EventBus bus, Origin origin, LongConsumer progress)
            throws IOException {
        long t0 = System.nanoTime();
        bus.publish(
                origin,
                "model.download.started",
                Json.object().put("model", m.name()).put("url", m.url()).put("bytes", m.bytes()));
        Path tmp = null;
        try {
            Files.createDirectories(folder);
            tmp = Files.createTempFile(folder, "." + m.file() + ".", ".part");
            String sha;
            long written;
            try (InputStream in = open(client, m.url());
                    OutputStream out = Files.newOutputStream(tmp)) {
                MessageDigest d = sha256();
                byte[] buf = new byte[1 << 16];
                written = 0;
                int n;
                while ((n = in.read(buf)) > 0) {
                    written += n;
                    if (written > m.bytes()) {
                        throw new IOException("the download is larger than " + m.bytes() + " bytes");
                    }
                    d.update(buf, 0, n);
                    out.write(buf, 0, n);
                    progress.accept(written);
                }
                sha = HexFormat.of().formatHex(d.digest());
            }
            if (written != m.bytes()) {
                throw new IOException("the download stopped at " + written + " of " + m.bytes() + " bytes");
            }
            if (!sha.equals(m.sha256())) {
                throw new IOException("the checksum is wrong: SHA-256 " + sha + ", expected " + m.sha256());
            }
            Path dest = path(m);
            Files.move(tmp, dest, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            tmp = null;
            bus.publish(
                    origin,
                    "model.download.completed",
                    Json.object()
                            .put("model", m.name())
                            .put("path", dest.toString())
                            .put("bytes", written)
                            .put("sha256", sha)
                            .put("durationMs", (System.nanoTime() - t0) / 1_000_000));
            return dest;
        } catch (IOException | RuntimeException e) {
            bus.publish(
                    origin,
                    "model.download.failed",
                    Json.object().put("model", m.name()).put("error", String.valueOf(e.getMessage())));
            throw e instanceof IOException io ? io : new IOException(e.getMessage(), e);
        } finally {
            if (tmp != null) {
                Files.deleteIfExists(tmp);
            }
        }
    }

    /** Deletes the model's file. @return whether there was one */
    public boolean remove(LocalModel m, EventBus bus, Origin origin) throws IOException {
        Path p = path(m);
        boolean had = Files.deleteIfExists(p);
        if (had) {
            bus.publish(
                    origin,
                    "model.removed",
                    Json.object().put("model", m.name()).put("path", p.toString()));
        }
        return had;
    }

    /** GETs the URL, following up to {@link #MAX_REDIRECTS} redirects; an https download never moves to http. */
    static InputStream open(HttpClient client, String url) throws IOException {
        URI u = URI.create(url);
        for (int i = 0; i <= MAX_REDIRECTS; i++) {
            HttpResponse<InputStream> r;
            try {
                r = client.send(
                        HttpRequest.newBuilder(u)
                                .GET()
                                .header("User-Agent", "jharness")
                                .build(),
                        HttpResponse.BodyHandlers.ofInputStream());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("interrupted");
            } catch (IOException e) {
                throw new IOException(
                        "cannot reach " + u.getHost() + ": "
                                + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()),
                        e);
            }
            int s = r.statusCode();
            if (s == 200) {
                return r.body();
            }
            r.body().close();
            if (s == 301 || s == 302 || s == 303 || s == 307 || s == 308) {
                u = follow(
                        u,
                        r.headers()
                                .firstValue("Location")
                                .orElseThrow(() -> new IOException("a redirect without a Location")));
                continue;
            }
            throw new IOException("HTTP " + s + " from " + u.getHost()
                    + (s == 403 && u.getHost() != null
                            ? " (if the proxy refused it, allow the host in ~/.jharness/network.rules)"
                            : ""));
        }
        throw new IOException("more than " + MAX_REDIRECTS + " redirects");
    }

    /** The redirect's target; an https download never moves to another scheme. */
    static URI follow(URI from, String location) throws IOException {
        URI next = from.resolve(location);
        if ("https".equalsIgnoreCase(from.getScheme()) && !"https".equalsIgnoreCase(next.getScheme())) {
            throw new IOException("refused a redirect from https to " + next.getScheme());
        }
        return next;
    }

    private static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /** For tests: whether a leftover temporary file is in the folder. */
    static boolean hasPartials(Path folder) throws IOException {
        try (var s = Files.list(folder)) {
            return s.anyMatch(p -> p.getFileName().toString().endsWith(".part"));
        } catch (NoSuchFileException e) {
            return false;
        }
    }
}
