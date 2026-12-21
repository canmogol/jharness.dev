package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Origin;
import dev.jharness.process.JavaSearch;
import dev.jharness.process.Search;
import dev.jharness.security.Decision;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 213 (D-249): through the api, with an allow-all gate, the agent deletes a real {@code node_modules} or {@code target}
 * folder that holds deny-listed files, as its children may remove it; calls by name still refuse those files; deny-listed
 * files elsewhere stay out of reach and can't be moved into a build folder; a build folder swapped for a link after the
 * check leads nowhere.
 */
class BuildFoldersApiTest {

    @TempDir
    Path tmp;

    AgentIsolate iso;
    Fixture fx;
    Path ws;
    FilePolicy policy;

    @BeforeEach
    void setUp() throws Exception {
        fx = new Fixture(tmp);
        ws = fx.ws.root();
        Files.createDirectories(ws.resolve("node_modules/pkg/test"));
        Files.writeString(ws.resolve("node_modules/pkg/test/server.key"), "TEST-KEY\n");
        Files.createDirectories(ws.resolve("app/target/classes"));
        Files.writeString(ws.resolve("app/target/classes/.env"), "BUILT-ENV\n");
        Files.createDirectories(ws.resolve("conf/secrets"));
        Files.writeString(ws.resolve("conf/secrets/prod.key"), "SECRET-KEY\n");
        Files.writeString(ws.resolve(".env"), "SECRET-ENV\n");
        policy = new FilePolicy(fx.ws, List.of(), List.of(), tmp.resolve("home"));
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
    }

    @AfterEach
    void tearDown() {
        if (iso != null) {
            iso.close();
        }
    }

    private ApiServices api(PermissionGate gate, Search search) {
        return new ApiServices(policy, gate, fx.bus, () -> Origin.main(1), search, fx.git);
    }

    private ApiServices api() {
        return api(PermissionGate.allowAll(), fx.search);
    }

    /**
     * Calls by name still refuse a deny-listed file in a build folder (their contents would reach the model, the approval
     * or the event log); deleting the folder that holds it works, and the deleted file is counted, never named.
     */
    @Test
    void aBuildFolderHoldingDenyListedFilesIsDeleted() throws Exception {
        ApiServices api = api();
        for (String js : List.of(
                "api.readFile('node_modules/pkg/test/server.key')",
                "api.readFile('app/target/classes/.env')",
                "api.writeFile('app/target/out.pem', 'PEM')",
                "api.deleteFile('node_modules/pkg/test/server.key')",
                "api.moveFile('node_modules/pkg/test/server.key', 'node_modules/pkg/k.txt')")) {
            RunResult r = iso.run(js, api);
            assertEquals("error", r.status(), js + " -> " + r.value());
            assertTrue(r.error().contains("deny list"), js + " -> " + r.error());
        }
        Files.writeString(ws.resolve("node_modules/pkg/index.js"), "module.exports = 1;\n");
        fx.events.clear();
        // As in every session: each deleted file is saved for /undo first (review R1 of PR #345).
        Checkpoints cp = new Checkpoints(tmp.resolve("home/checkpoints/s-213"), ws, fx.bus, () -> Origin.main(1));
        api = new ApiServices(policy, PermissionGate.allowAll(), fx.bus, () -> Origin.main(1), fx.search, fx.git, cp);
        RunResult nm = iso.run("api.deleteFolder('node_modules')", api);
        assertEquals("ok", nm.status(), nm.error());
        assertTrue(nm.value().contains("\"files\":2"), nm.value());
        assertFalse(Files.exists(ws.resolve("node_modules")));
        RunResult t = iso.run("api.deleteFolder('app')", api);
        assertEquals("ok", t.status(), t.error());
        assertFalse(Files.exists(ws.resolve("app")));
        String events = fx.events.toString();
        assertFalse(events.contains("server.key") || events.contains(".env\"") || events.contains("TEST-KEY"), events);
        assertTrue(events.contains("index.js"), "the other files are named: " + events);
        assertTrue(events.contains("checkpoint.saved"), "the files were saved for /undo: " + events);
        // /diff and /undo name them neither, nor show what they held; /undo still brings them back.
        String diff = String.join("\n", cp.turns().stream().map(cp::diff).toList());
        assertFalse(diff.contains("server.key") || diff.contains("TEST-KEY") || diff.contains("BUILT-ENV"), diff);
        assertTrue(diff.contains("index.js"), diff);
        fx.events.clear();
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        String said = r.message() + r.restored() + r.notes() + fx.events;
        assertFalse(said.contains("server.key") || said.contains(".env\"") || said.contains("TEST-KEY"), said);
        assertEquals("TEST-KEY\n", Files.readString(ws.resolve("node_modules/pkg/test/server.key")));
        assertEquals("BUILT-ENV\n", Files.readString(ws.resolve("app/target/classes/.env")));
    }

    @Test
    void deniedFilesElsewhereStayOutOfReach() throws Exception {
        Files.createSymbolicLink(ws.resolve("target"), ws.resolve("conf/secrets"));
        Files.createDirectories(ws.resolve("lib/node_modules"));
        Files.createSymbolicLink(ws.resolve("lib/node_modules/env.txt"), ws.resolve(".env"));
        ApiServices api = api();
        for (String js : List.of(
                "api.readFile('.env')",
                "api.readFile('conf/secrets/prod.key')",
                "api.readFile('target/prod.key')",
                "api.readFile('lib/node_modules/env.txt')",
                "api.moveFile('conf/secrets/prod.key', 'app/target/prod.key')",
                "api.moveFile('.env', 'node_modules/.env')",
                "api.writeFile('target/prod.key', 'x')",
                "api.deleteFolder('conf')",
                "api.deleteFolder('target')",
                "api.deleteFolder('.')")) {
            RunResult r = iso.run(js, api);
            assertEquals("error", r.status(), js + " -> " + r.value());
            assertFalse(String.valueOf(r.value()).contains("SECRET"), js + " -> " + r.value());
        }
        assertEquals("SECRET-KEY\n", Files.readString(ws.resolve("conf/secrets/prod.key")));
        assertEquals("SECRET-ENV\n", Files.readString(ws.resolve(".env")));
        assertFalse(Files.exists(ws.resolve("app/target/prod.key")) || Files.exists(ws.resolve("node_modules/.env")));
    }

    /** A real build folder at the check, swapped for a link to the hidden file's folder before the delete. */
    @Test
    void aBuildFolderSwappedForALinkAfterTheCheckLeadsNowhere() throws Exception {
        Path target = ws.resolve("app/target");
        Files.writeString(target.resolve("prod.key"), "decoy\n");
        PermissionGate swapping = op -> {
            try {
                if (!Files.isSymbolicLink(target)) {
                    Files.move(target, ws.resolve("app/target-moved"));
                    Files.createSymbolicLink(target, ws.resolve("conf/secrets"));
                }
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException(e);
            }
            return Decision.allow("test gate");
        };
        RunResult r = iso.run("JSON.stringify(api.deleteFolder('app/target'))", api(swapping, fx.search));
        assertFalse(String.valueOf(r.value()).contains("SECRET"), r.value());
        assertEquals("SECRET-KEY\n", Files.readString(ws.resolve("conf/secrets/prod.key")));
        assertTrue(Files.isDirectory(ws.resolve("conf/secrets")));
        assertFalse(fx.events.toString().contains("SECRET"), fx.events.toString());
    }

    /** Searches and listings, with rg and without, still leave deny-listed names out everywhere (spec 213's choice). */
    @Test
    void searchesStillLeaveDenyListedNamesOut() throws Exception {
        Files.writeString(ws.resolve("node_modules/pkg/index.js"), "// TEST-KEY\n");
        for (Search search : List.of(fx.search, new JavaSearch(fx.ws, policy.denyList()))) {
            ApiServices api = api(PermissionGate.allowAll(), search);
            String listed = iso.run("JSON.stringify(api.listFiles({path: 'node_modules'}))", api)
                    .value();
            assertTrue(listed.contains("index.js"), search.engine() + ": " + listed);
            assertFalse(listed.contains("server.key"), search.engine() + ": " + listed);
            String found = iso.run("JSON.stringify(api.grep({pattern: 'TEST-KEY'}))", api)
                    .value();
            assertTrue(found.contains("index.js"), search.engine() + ": " + found);
            assertFalse(found.contains("server.key"), search.engine() + ": " + found);
        }
    }
}
