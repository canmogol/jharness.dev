package dev.jharness.net.models;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.net.RulesFile;
import dev.jharness.net.http.HttpClients;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 075, AC-02: a pinned download is kept only when its size and checksum match. */
class ModelStoreTest {

    @TempDir
    Path tmp;

    HttpServer server;
    String base;
    final byte[] body = "laya weights, or a stand-in".getBytes(StandardCharsets.UTF_8);
    final List<Event> events = new ArrayList<>();
    EventBus bus;

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/file", x -> {
            x.sendResponseHeaders(200, body.length);
            x.getResponseBody().write(body);
            x.close();
        });
        server.createContext("/moved", x -> {
            x.getResponseHeaders().add("Location", "/file");
            x.sendResponseHeaders(302, -1);
            x.close();
        });
        server.createContext("/missing", x -> {
            x.sendResponseHeaders(404, -1);
            x.close();
        });
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort();
        bus = new EventBus(EventBus.newSessionId());
        bus.subscribe(events::add);
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    LocalModel model(String path, String sha, long bytes) {
        return new LocalModel("test", "test.gguf", base + path, sha, bytes, "MIT", base, "a test model");
    }

    String sha() throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(body));
    }

    @Test
    void keepsAFileWhoseChecksumMatches() throws Exception {
        ModelStore store = new ModelStore(tmp.resolve("models"));
        LocalModel m = model("/moved", sha(), body.length);
        assertFalse(store.present(m));
        List<Long> seen = new ArrayList<>();
        Path p = store.pull(m, HttpClients.create(), bus, Origin.main(0), seen::add);
        assertArrayEquals(body, Files.readAllBytes(p));
        assertTrue(store.present(m));
        assertEquals((long) body.length, seen.getLast());
        assertEquals(List.of("model.download.started", "model.download.completed"), types());
        assertEquals(sha(), events.getLast().body().get("sha256").asText());
        assertTrue(store.remove(m, bus, Origin.main(0)));
        assertFalse(store.present(m));
        assertEquals("model.removed", events.getLast().type());
        assertFalse(store.remove(m, bus, Origin.main(0)));
    }

    @Test
    void aWrongChecksumLeavesNothing() throws Exception {
        ModelStore store = new ModelStore(tmp.resolve("models"));
        LocalModel m = model("/file", "0".repeat(64), body.length);
        IOException e = assertThrows(
                IOException.class, () -> store.pull(m, HttpClients.create(), bus, Origin.main(0), b -> {}));
        assertTrue(e.getMessage().contains("checksum is wrong"), e.getMessage());
        assertFalse(Files.exists(store.path(m)));
        assertFalse(ModelStore.hasPartials(store.folder()));
        assertEquals("model.download.failed", events.getLast().type());
    }

    @Test
    void aWrongSizeOrStatusLeavesNothing() throws Exception {
        ModelStore store = new ModelStore(tmp.resolve("models"));
        IOException small = assertThrows(
                IOException.class,
                () -> store.pull(
                        model("/file", sha(), body.length + 10), HttpClients.create(), bus, Origin.main(0), b -> {}));
        assertTrue(small.getMessage().contains("stopped at"), small.getMessage());
        IOException big = assertThrows(
                IOException.class,
                () -> store.pull(
                        model("/file", sha(), body.length - 1), HttpClients.create(), bus, Origin.main(0), b -> {}));
        assertTrue(big.getMessage().contains("larger than"), big.getMessage());
        IOException missing = assertThrows(
                IOException.class,
                () -> store.pull(
                        model("/missing", sha(), body.length), HttpClients.create(), bus, Origin.main(0), b -> {}));
        assertTrue(missing.getMessage().contains("HTTP 404"), missing.getMessage());
        assertFalse(ModelStore.hasPartials(store.folder()));
    }

    @Test
    void anHttpsDownloadNeverRedirectsToHttp() throws Exception {
        java.net.URI hf = java.net.URI.create("https://huggingface.co/x/resolve/r/f.gguf");
        assertEquals(
                "https://us.aws.cdn.hf.co/f",
                ModelStore.follow(hf, "https://us.aws.cdn.hf.co/f").toString());
        assertEquals(
                "https://huggingface.co/other", ModelStore.follow(hf, "/other").toString());
        IOException e = assertThrows(IOException.class, () -> ModelStore.follow(hf, "http://us.aws.cdn.hf.co/f"));
        assertTrue(e.getMessage().contains("refused a redirect"), e.getMessage());
    }

    @Test
    void namesTheRulesADownloadNeeds() throws Exception {
        assertEquals(
                List.of("huggingface.co", "*.hf.co"),
                ModelStore.missingRules(RulesFile.parse("default ask\n", Path.of("r"))));
        assertEquals(
                List.of("*.hf.co"), ModelStore.missingRules(RulesFile.parse("allow huggingface.co\n", Path.of("r"))));
        assertEquals(
                List.of(),
                ModelStore.missingRules(RulesFile.parse("allow huggingface.co\nallow *.hf.co\n", Path.of("r"))));
        assertEquals(
                List.of("huggingface.co", "*.hf.co"),
                ModelStore.missingRules(RulesFile.parse("deny huggingface.co\ndeny *.hf.co\n", Path.of("r"))));
    }

    @Test
    void layaIsPinned() {
        LocalModel l = LocalModels.find("laya").orElseThrow();
        assertTrue(l.url().contains("/resolve/845f314dd047fc2444a5289a4d50c1e1d59e27e1/"), l.url());
        assertEquals(64, l.sha256().length());
        assertEquals("449 MB", l.size());
        assertEquals(List.of(l, LocalModels.WHISPER_BASE_EN), LocalModels.all());
    }

    @Test
    void whisperIsPinned() {
        LocalModel w = LocalModels.find("whisper-base-en").orElseThrow();
        assertTrue(
                w.url()
                        .startsWith(
                                "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/"),
                w.url());
        assertEquals("a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002", w.sha256());
        assertEquals(147_964_211L, w.bytes());
        assertEquals("MIT", w.license());
    }

    List<String> types() {
        return events.stream().map(Event::type).toList();
    }
}
