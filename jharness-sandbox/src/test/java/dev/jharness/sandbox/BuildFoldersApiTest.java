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
 * folder that holds deny-listed files, as its children may remove it; deny-listed files elsewhere stay out of reach and
 * can't be moved into a build folder; a build folder swapped for a link after the check leads nowhere. Spec 217 (D-251):
 * calls by name, listings and searches in a build folder treat its deny-listed files as ordinary ones.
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
     * Spec 217 (D-251, AC-09): calls by name read, write, edit, move and delete a deny-listed file in a build folder;
     * deleting the folder that holds one works, names it and saves it for /undo like any other file.
     */
    @Test
    void callsByNameWorkInABuildFolderAndItsFolderIsDeleted() throws Exception {
        ApiServices api = api();
        assertEquals(
                "TEST-KEY\n",
                iso.run("api.readFile('node_modules/pkg/test/server.key')", api).value());
        assertEquals(
                "BUILT-ENV\n",
                iso.run("api.readFile('app/target/classes/.env')", api).value());
        for (String js : List.of(
                "api.writeFile('app/target/out.pem', 'PEM')",
                "api.editFile('app/target/out.pem', 'PEM', 'PEM2')",
                "api.moveFile('app/target/out.pem', 'app/target/classes/out.pem')",
                "api.readBytes('app/target/classes/out.pem')",
                "api.stat('app/target/classes/out.pem')",
                "api.deleteFile('app/target/classes/out.pem')",
                "api.moveFile('node_modules/pkg/test/server.key', 'node_modules/pkg/k.txt')")) {
            RunResult r = iso.run(js, api);
            assertEquals("ok", r.status(), js + " -> " + r.error());
        }
        assertFalse(Files.exists(ws.resolve("app/target/out.pem"))
                || Files.exists(ws.resolve("app/target/classes/out.pem")));
        assertEquals("TEST-KEY\n", Files.readString(ws.resolve("node_modules/pkg/k.txt")));
        Files.move(ws.resolve("node_modules/pkg/k.txt"), ws.resolve("node_modules/pkg/test/server.key"));
        Files.writeString(ws.resolve("node_modules/pkg/index.js"), "module.exports = 1;\n");
        fx.events.clear();
        Checkpoints cp = new Checkpoints(tmp.resolve("home/checkpoints/s-217"), ws, fx.bus, () -> Origin.main(1));
        api = new ApiServices(policy, PermissionGate.allowAll(), fx.bus, () -> Origin.main(1), fx.search, fx.git, cp);
        RunResult nm = iso.run("api.deleteFolder('node_modules')", api);
        assertEquals("ok", nm.status(), nm.error());
        assertTrue(nm.value().contains("\"files\":2"), nm.value());
        assertFalse(Files.exists(ws.resolve("node_modules")));
        String events = fx.events.toString();
        assertTrue(events.contains("server.key") && events.contains("index.js"), "both named: " + events);
        assertFalse(events.contains("SECRET"), events);
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertEquals("TEST-KEY\n", Files.readString(ws.resolve("node_modules/pkg/test/server.key")));
    }

    /**
     * Spec 217 (AC-02, AC-03): deny-listed files elsewhere stay out of reach: by name, through a link named like a build
     * folder or inside one, through {@code ..}, by another spelling, and as a move's source or destination.
     */
    @Test
    void deniedFilesElsewhereStayOutOfReach() throws Exception {
        Files.createSymbolicLink(ws.resolve("target"), ws.resolve("conf/secrets"));
        Files.createDirectories(ws.resolve("lib/node_modules"));
        Files.createSymbolicLink(ws.resolve("lib/node_modules/env.txt"), ws.resolve(".env"));
        Files.createSymbolicLink(ws.resolve("lib/node_modules/sec"), ws.resolve("conf/secrets"));
        ApiServices api = api();
        for (String js : List.of(
                "api.readFile('.env')",
                "api.readFile('conf/secrets/prod.key')",
                "api.readFile('target/prod.key')",
                "api.readFile('lib/node_modules/env.txt')",
                "api.readFile('lib/node_modules/sec/prod.key')",
                "api.readFile('lib/node_modules/../../conf/secrets/prod.key')",
                "api.readFile('lib/node_modules/../../.env')",
                "api.readFile('Node_Modules/pkg/test/server.key')",
                "api.moveFile('conf/secrets/prod.key', 'app/target/prod.key')",
                "api.moveFile('.env', 'node_modules/.env')",
                "api.moveFile('node_modules/pkg/test/server.key', 'conf/server.key')",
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
        assertTrue(Files.exists(ws.resolve("node_modules/pkg/test/server.key")));
        assertFalse(fx.events.toString().contains("SECRET"), fx.events.toString());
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

    /**
     * Spec 217 (AC-07): a real build folder at the check, swapped for a link to a hidden file's folder before a read or a
     * write: the open follows no link from the workspace root, so nothing hidden is read or changed.
     */
    @Test
    void aBuildFolderSwappedForALinkBeforeAReadOrWriteLeadsNowhere() throws Exception {
        Path target = ws.resolve("app/target");
        Files.writeString(target.resolve("prod.key"), "decoy\n");
        PermissionGate swapping = op -> {
            try {
                if (!Files.isSymbolicLink(target)) {
                    Files.move(target, ws.resolve("app/target-" + System.nanoTime()));
                    Files.createSymbolicLink(target, ws.resolve("conf/secrets"));
                }
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException(e);
            }
            return Decision.allow("test gate");
        };
        for (String js : List.of(
                "api.readFile('app/target/prod.key')",
                "api.readBytes('app/target/prod.key')",
                "api.writeFile('app/target/prod.key', 'overwritten')",
                "api.editFile('app/target/prod.key', 'SECRET', 'x')",
                "api.deleteFile('app/target/prod.key')")) {
            if (Files.isSymbolicLink(target)) {
                Files.delete(target);
                Files.createDirectories(target);
                Files.writeString(target.resolve("prod.key"), "decoy\n");
            }
            RunResult r = iso.run(js, api(swapping, fx.search));
            assertFalse(String.valueOf(r.value()).contains("SECRET"), js + " -> " + r.value());
            assertEquals("SECRET-KEY\n", Files.readString(ws.resolve("conf/secrets/prod.key")), js);
        }
        assertFalse(fx.events.toString().contains("SECRET"), fx.events.toString());
    }

    private String list(ApiServices api, String args) {
        RunResult r = iso.run("JSON.stringify(JSON.parse(api.listFiles(" + args + ")).files)", api);
        assertEquals("ok", r.status(), args + " -> " + r.error());
        return r.value();
    }

    private String grep(ApiServices api, String args) {
        RunResult r = iso.run("JSON.stringify(JSON.parse(api.grep(" + args + ")).matches.map(m => m.path))", api);
        assertEquals("ok", r.status(), args + " -> " + r.error());
        return r.value();
    }

    /**
     * Spec 217 (AC-06): listings and searches at or in a build folder show its deny-listed files, with rg and without;
     * from above it, and elsewhere, they stay out. The searches' own rules still apply there: a dotfile stays out, as
     * everywhere, unless rg gets a glob that matches it.
     */
    @Test
    void searchesInABuildFolderShowItsDenyListedFiles() throws Exception {
        Files.writeString(ws.resolve("node_modules/pkg/index.js"), "// TEST-KEY\n");
        Files.writeString(ws.resolve("app/target/classes/out.pem"), "BUILT-PEM\n");
        for (Search search : List.of(fx.search, new JavaSearch(fx.ws, policy.denyList()))) {
            ApiServices api = api(PermissionGate.allowAll(), search);
            String e = search.engine();
            boolean rg = e.equals("rg");
            String pkg = "[\"node_modules/pkg/index.js\",\"node_modules/pkg/test/server.key\"]";
            assertEquals(pkg, list(api, "{path: 'node_modules'}"), e);
            assertEquals(pkg, grep(api, "{pattern: 'KEY', path: 'node_modules/pkg'}"), e);
            // target/classes/.env is a dotfile: left out by both engines, though readFile opens it.
            String pem = "[\"app/target/classes/out.pem\"]";
            String env = "[\"app/target/classes/.env\"]";
            assertEquals(pem, list(api, "{path: 'app/target'}"), e);
            assertEquals(pem, grep(api, "{pattern: 'BUILT', path: 'app/target'}"), e);
            assertEquals(rg ? env : "[]", list(api, "{path: 'app/target', glob: '.env'}"), e);
            assertEquals(rg ? env : "[]", grep(api, "{pattern: 'BUILT', path: 'app/target', glob: '.env'}"), e);
            assertEquals("[\"node_modules/pkg/index.js\"]", grep(api, "{pattern: 'KEY'}"), e);
            assertEquals("[\"node_modules/pkg/index.js\",\"src/App.java\"]", list(api, "{}"), e);
        }
    }

    /**
     * Spec 217 (review F5, AC-06): a search's folder is judged as given too, as a call's path is: through a link, with
     * {@code ..} or in another spelling it opens nothing, and the search leaves deny-listed files out as elsewhere.
     */
    @Test
    void aSearchFolderThatOnlyLeadsToABuildFolderShowsNoDenyListedFile() throws Exception {
        Files.writeString(ws.resolve("app/target/classes/s.key"), "BUILT-KEY\n");
        Files.writeString(ws.resolve("app/target/classes/a.txt"), "BUILT-TXT\n");
        Files.createSymbolicLink(ws.resolve("lnk"), ws.resolve("app/target"));
        Files.createSymbolicLink(ws.resolve("app2"), ws.resolve("app"));
        List<String> others = new java.util.ArrayList<>(
                List.of("lnk", "lnk/classes", "app2/target", "conf/../app/target", "app/target/../target/classes"));
        if (Files.exists(ws.resolve("app/TARGET"))) {
            // A file system that ignores case (macOS's default).
            others.add("app/TARGET");
        }
        String txt = "[\"app/target/classes/a.txt\"]";
        String both = "[\"app/target/classes/a.txt\",\"app/target/classes/s.key\"]";
        for (Search search : List.of(fx.search, new JavaSearch(fx.ws, policy.denyList()))) {
            ApiServices api = api(PermissionGate.allowAll(), search);
            for (String path : others) {
                String e = search.engine() + " " + path;
                assertEquals(txt, list(api, "{path: '" + path + "'}"), e);
                assertEquals(txt, grep(api, "{pattern: 'BUILT', path: '" + path + "'}"), e);
            }
            for (String path : List.of(
                    "app/target",
                    "./app//target/",
                    ws.resolve("app/target/classes").toString())) {
                String e = search.engine() + " " + path;
                assertEquals(both, list(api, "{path: '" + path + "'}"), e);
                assertEquals(both, grep(api, "{pattern: 'BUILT', path: '" + path + "'}"), e);
            }
        }
    }
}
