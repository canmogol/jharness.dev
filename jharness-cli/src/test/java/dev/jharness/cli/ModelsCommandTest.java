package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import dev.jharness.events.SessionLog;
import dev.jharness.events.SessionLogs;
import dev.jharness.net.models.LocalModels;
import dev.jharness.net.models.ModelStore;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.DumbTerminal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 075, AC-02: {@code jharness models}. */
class ModelsCommandTest {

    @TempDir
    Path tmp;

    Path home;
    ByteArrayOutputStream out;
    ByteArrayOutputStream err;

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
    }

    private int run(Terminal t, String... args) {
        out = new ByteArrayOutputStream();
        err = new ByteArrayOutputStream();
        Main m = new Main();
        m.out = new PrintStream(out, true, StandardCharsets.UTF_8);
        m.err = new PrintStream(err, true, StandardCharsets.UTF_8);
        m.terminal = t;
        return Main.run(m, args);
    }

    private static Terminal terminal(String input) throws Exception {
        return new DumbTerminal(
                "test",
                "dumb",
                new ByteArrayInputStream(input.getBytes(StandardCharsets.UTF_8)),
                new ByteArrayOutputStream(),
                StandardCharsets.UTF_8);
    }

    private String out() {
        return out.toString(StandardCharsets.UTF_8);
    }

    private String err() {
        return err.toString(StandardCharsets.UTF_8);
    }

    @Test
    void listsLaya() {
        assertEquals(0, run(null, "models", "--home", home.toString()));
        assertTrue(out().contains("laya"), out());
        assertTrue(out().contains("449 MB"), out());
        assertTrue(out().contains("Apache-2.0"), out());
        assertTrue(out().contains("not downloaded"), out());
        // Spec 111: Whisper for dictation.
        assertTrue(out().contains("whisper-base-en"), out());
        assertTrue(out().contains("147 MB") || out().contains("148 MB"), out());
        assertTrue(out().contains("MIT"), out());
    }

    @Test
    void refusesUnknownModelsAndBadUsage() {
        assertEquals(2, run(null, "models", "pull", "qwen", "--home", home.toString()));
        assertTrue(err().contains("no model qwen (known: laya, whisper-base-en)"), err());
        assertEquals(2, run(null, "models", "pull", "--home", home.toString()));
        assertEquals(2, run(null, "models", "frobnicate", "--home", home.toString()));
    }

    @Test
    void asksFirstAndRefusesWithoutATerminal() throws Exception {
        assertEquals(2, run(null, "models", "pull", "laya", "--home", home.toString()));
        assertTrue(err().contains("no terminal to ask on; run with --yes"), err());
        assertTrue(out().contains("449 MB, license Apache-2.0"), out());
        assertTrue(out().contains("allow huggingface.co, allow *.hf.co"), out());
        assertEquals(2, run(terminal("n\n"), "models", "pull", "laya", "--home", home.toString()));
        assertTrue(out().contains("Nothing downloaded."), out());
        assertFalse(Files.exists(home.resolve(".jharness/network.rules")), "a refused pull changes no rules");
        assertEquals(2, run(null, "--offline", "models", "pull", "laya", "--yes", "--home", home.toString()));
        assertTrue(err().contains("offline mode downloads nothing"), err());
    }

    /** Through the egress proxy and the user's rules file: the rules are added, and a wrong file is not kept. */
    @Test
    void downloadsThroughTheProxyAndKeepsNoWrongFile() throws Exception {
        byte[] body = "not laya".getBytes(StandardCharsets.UTF_8);
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/laya.gguf", x -> {
            x.sendResponseHeaders(200, body.length);
            x.getResponseBody().write(body);
            x.close();
        });
        server.start();
        try {
            int port = server.getAddress().getPort();
            Path rules = Files.createDirectories(home.resolve(".jharness")).resolve("network.rules");
            Files.writeString(rules, "allow 127.0.0.1:" + port + "\n");
            assertEquals(
                    1,
                    run(
                            terminal("y\n"),
                            "models",
                            "pull",
                            "laya",
                            "--home",
                            home.toString(),
                            "--url",
                            "http://127.0.0.1:" + port + "/laya.gguf"));
            assertTrue(
                    err().contains("laya was not downloaded: the download stopped at 8 of 449397600 bytes"),
                    "ERR=" + err());
            String text = Files.readString(rules);
            assertTrue(text.contains("allow huggingface.co\n") && text.contains("allow *.hf.co\n"), text);
            ModelStore store = new ModelStore(ModelStore.folder(home));
            assertFalse(Files.exists(store.path(LocalModels.LAYA)));
            var logs = SessionLogs.project(home, store.folder());
            List<String> types = SessionLog.read(logs.getFirst().file()).stream()
                    .map(e -> e.get("type").asText())
                    .toList();
            assertTrue(
                    types.containsAll(List.of(
                            "network.rule_added",
                            "network.allowed",
                            "model.download.started",
                            "model.download.failed")),
                    types.toString());
            // The rules are there now: a second pull adds none.
            assertEquals(
                    1,
                    run(
                            null,
                            "models",
                            "pull",
                            "laya",
                            "--yes",
                            "--home",
                            home.toString(),
                            "--url",
                            "http://127.0.0.1:" + port + "/laya.gguf"));
            assertFalse(out().contains("This adds to"), out());
        } finally {
            server.stop(0);
        }
    }

    @Test
    void removesADownloadedModel() throws Exception {
        ModelStore store = new ModelStore(ModelStore.folder(home));
        Files.createDirectories(store.folder());
        Files.write(store.path(LocalModels.LAYA), new byte[0]);
        assertEquals(0, run(null, "models", "remove", "laya", "--home", home.toString()));
        assertTrue(out().contains("Removed laya."), out());
        assertFalse(Files.exists(store.path(LocalModels.LAYA)));
        assertEquals(0, run(null, "models", "remove", "laya", "--home", home.toString()));
        assertTrue(out().contains("laya is not downloaded."), out());
    }
}
