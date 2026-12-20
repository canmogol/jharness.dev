package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Timeouts;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 149: the add and remove operations of the shipped npm, pnpm, Yarn, uv and Cargo definitions. */
class AddRemoveTest {

    @TempDir
    Path tmp;

    BuildOperations ops;

    static final List<String> NODE = List.of("npm", "pnpm", "yarn");
    /** Values every package or version field refuses: options, paths, protocols, URLs, tarballs. */
    static final List<String> HOSTILE = List.of(
            "-x",
            "--registry=http://evil",
            "../x",
            "./x",
            "/etc/passwd",
            "~/x",
            "file:x",
            "file:../x",
            "link:../x",
            "workspace:*",
            "portal:x",
            "npm:zod@3",
            "git+https://github.com/a/b.git",
            "git://github.com/a/b",
            "github:a/b",
            "a/b",
            "http://evil/x.tgz",
            "https://evil/x",
            "x.tgz",
            "x.tar.gz",
            "x y",
            "x;y",
            "x\ny",
            "$(id)",
            "`id`",
            "x@1",
            "x#main",
            "");

    @BeforeEach
    void setUp() throws Exception {
        Path root = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        Path home = Files.createDirectories(tmp.resolve("home")).toRealPath();
        ProcessRunner runner =
                new ProcessRunner(new EventBus("s-ar"), () -> Origin.main(1), 30_000, TestSandboxes.in(root));
        Map<String, Executable> onPath = Map.of(
                "npm",
                new Executable("npm", Path.of("/opt/node/bin/npm")),
                "pnpm",
                new Executable("pnpm", Path.of("/opt/node/bin/pnpm")),
                "yarn",
                new Executable("yarn", Path.of("/opt/node/bin/yarn")),
                "uv",
                new Executable("uv", Path.of("/opt/uv/bin/uv")),
                "cargo",
                new Executable("cargo", Path.of("/opt/cargo/bin/cargo")));
        ops = new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.defaults(),
                onPath,
                home,
                null,
                false);
    }

    private static ObjectNode req(String op, String field, String value) {
        ObjectNode o = Json.object().put("op", op);
        if (field != null) {
            o.put(field, value);
        }
        return o;
    }

    private void accepts(String tool, String op, String field, String value) {
        ObjectNode r = req(op, "cargo".equals(tool) ? "crate" : "package", "cargo".equals(tool) ? "serde" : "zod");
        r.put(field, value);
        assertDoesNotThrow(() -> ops.check(tool, r), tool + " " + field + " " + value);
    }

    private void refuses(String tool, String op, String field, String value) {
        ObjectNode r = req(op, "cargo".equals(tool) ? "crate" : "package", "cargo".equals(tool) ? "serde" : "zod");
        r.put(field, value);
        assertThrows(RuntimeException.class, () -> ops.check(tool, r), tool + " " + field + " " + Json.write(r));
    }

    /** AC-01, AC-02: npm, pnpm and Yarn take registry names and plain versions, ranges or dist-tags, and nothing else. */
    @Test
    void nodeToolsTakeOnlyRegistryNamesAndVersions() {
        for (String t : NODE) {
            for (String n : List.of(
                    "zod",
                    "@types/node",
                    "lodash.merge",
                    "a-b_c",
                    "@scope/x.y",
                    "a".repeat(214),
                    "@s/" + "a".repeat(211))) {
                accepts(t, "add", "package", n);
                accepts(t, "remove", "package", n);
            }
            for (String n : List.of(
                    "Zod",
                    ".hidden",
                    "_private",
                    "@/x",
                    "@Scope/x",
                    "a".repeat(215),
                    "@s/" + "a".repeat(212),
                    "@s/x/y",
                    "x.tgz",
                    "x.tar")) {
                refuses(t, "add", "package", n);
            }
            for (String v : List.of(
                    "3.23.8",
                    "^3",
                    "~1.2.3",
                    ">=1.2 <2",
                    "1.x",
                    "*",
                    "latest",
                    "next",
                    "1.0.0-beta.1",
                    "v2",
                    "^1 || ^2",
                    "1.2.3+build.5")) {
                accepts(t, "add", "version", v);
            }
            for (String v : HOSTILE) {
                refuses(t, "add", "package", v);
                refuses(t, "add", "version", v);
            }
            for (String v : List.of("1.0.0-a.tgz", "1" + ".1".repeat(600), "Latest")) {
                refuses(t, "add", "version", v);
            }
            refuses(t, "remove", "version", "1.0.0");
            refuses(t, "remove", "dev", "true");
            assertThrows(RuntimeException.class, () -> ops.check(t, req("add", null, null)), "package is required");
        }
    }

    /** AC-01, AC-02: uv takes PEP 508 names and PEP 440 specifiers with their operator. */
    @Test
    void uvTakesOnlyIndexNamesAndSpecifiers() {
        for (String n : List.of("requests", "zope.interface", "typing_extensions", "Django", "a", "x1")) {
            accepts("uv", "add", "package", n);
            accepts("uv", "remove", "package", n);
        }
        for (String n : List.of(
                "-requests",
                ".x",
                "x-",
                "x.whl",
                "x.tar.gz",
                "requirements.txt",
                "setup.py",
                "x[socks]",
                "a".repeat(101))) {
            refuses("uv", "add", "package", n);
        }
        for (String v : List.of("==2.32.3", ">=2.31", ">=2,<3", ">=2, <3", "~=1.4", "!=1.5", "==1.*", "==1!2.0")) {
            accepts("uv", "add", "version", v);
        }
        for (String v :
                List.of("2.32.3", "===foo", "@ https://evil/x.whl", "==1; python_version<'3'", ">=1,<2,>3,<4,!=5")) {
            refuses("uv", "add", "version", v);
        }
        for (String v : HOSTILE) {
            refuses("uv", "add", "package", v);
            refuses("uv", "add", "version", v);
        }
    }

    /** AC-01, AC-02: Cargo takes crate names and version requirements; package still names a workspace member. */
    @Test
    void cargoTakesOnlyCrateNamesAndRequirements() {
        for (String n : List.of("serde", "serde_json", "tokio-util", "A1")) {
            accepts("cargo", "add", "crate", n);
        }
        for (String n : List.of("1serde", "_x", "a".repeat(65), "x.y")) {
            refuses("cargo", "add", "crate", n);
        }
        for (String v : List.of("1.0.200", "^1", "~0.4", "=1.2.3", ">=1.2, <2", "1.*", "1.0.0-rc.1")) {
            accepts("cargo", "add", "version", v);
        }
        for (String v : HOSTILE) {
            refuses("cargo", "add", "crate", v);
            refuses("cargo", "add", "version", v);
        }
        refuses("cargo", "remove", "version", "1");
    }

    /** AC-03: the package and version reach the tool as one argument, after the fixed options; installs run no scripts. */
    @Test
    void argumentsAreBuiltFromTheFields() {
        assertEquals(
                List.of("install", "--ignore-scripts", "--save-dev", "zod@^3"),
                ops.args(
                        "npm",
                        Json.parseObject("{\"op\":\"add\",\"package\":\"zod\",\"version\":\"^3\",\"dev\":true}")));
        assertEquals(
                List.of("install", "--ignore-scripts", "@types/node"),
                ops.args("npm", Json.parseObject("{\"op\":\"add\",\"package\":\"@types/node\"}")));
        assertEquals(
                List.of("uninstall", "--ignore-scripts", "zod"),
                ops.args("npm", Json.parseObject("{\"op\":\"remove\",\"package\":\"zod\"}")));
        List<String> pnpm = ops.args(
                "pnpm", Json.parseObject("{\"op\":\"add\",\"package\":\"zod\",\"version\":\"3.23.8\",\"dev\":true}"));
        assertEquals(
                List.of("add", "--ignore-scripts", "--ignore-pnpmfile", "--save-dev", "zod@3.23.8"),
                pnpm.subList(pnpm.indexOf("add"), pnpm.size()));
        List<String> pr = ops.args("pnpm", Json.parseObject("{\"op\":\"remove\",\"package\":\"zod\"}"));
        assertEquals(
                List.of("remove", "--config.ignore-scripts=true", "--config.ignore-pnpmfile=true", "zod"),
                pr.subList(pr.indexOf("remove"), pr.size()));
        assertEquals(
                List.of("add", "--mode=skip-build", "--dev", "zod@latest"),
                ops.args(
                        "yarn",
                        Json.parseObject("{\"op\":\"add\",\"package\":\"zod\",\"version\":\"latest\",\"dev\":true}")));
        assertEquals(
                List.of("remove", "--mode=skip-build", "zod"),
                ops.args("yarn", Json.parseObject("{\"op\":\"remove\",\"package\":\"zod\"}")));
        assertEquals(
                List.of("add", "--no-sync", "--no-build", "--dev", "requests>=2,<3"),
                ops.args(
                        "uv",
                        Json.parseObject(
                                "{\"op\":\"add\",\"package\":\"requests\",\"version\":\">=2,<3\",\"dev\":true}")));
        assertEquals(
                List.of("remove", "--no-sync", "--no-build", "requests"),
                ops.args("uv", Json.parseObject("{\"op\":\"remove\",\"package\":\"requests\"}")));
        assertEquals(
                List.of("add", "-p", "core", "--dev", "serde@^1"),
                ops.args(
                        "cargo",
                        Json.parseObject(
                                "{\"op\":\"add\",\"package\":\"core\",\"crate\":\"serde\",\"version\":\"^1\",\"dev\":true}")));
        assertEquals(
                List.of("remove", "serde"),
                ops.args("cargo", Json.parseObject("{\"op\":\"remove\",\"crate\":\"serde\"}")));
    }

    /** AC-04: no shipped tool runs a package: no npx, exec, dlx, uvx, tool run or cargo install. */
    @Test
    void noShippedToolRunsAPackage() {
        assertTrue(ToolDefinition.REFUSED.contains("env"));
        for (ToolDefinition d : ToolDefinitions.defaults().tools().values()) {
            assertNotEquals("npx", d.executable());
            assertNotEquals("uvx", d.executable());
            for (List<String> argv : d.operations().values()) {
                String first = argv.getFirst();
                assertFalse(List.of("exec", "dlx", "x", "install-tool").contains(first), d.name() + " " + argv);
                assertFalse(
                        d.name().equals("uv") && (first.equals("tool") || first.equals("pip")), d.name() + " " + argv);
                assertFalse(d.name().equals("cargo") && first.equals("install"), d.name() + " " + argv);
            }
        }
    }

    /** AC-05: the approval question names the operation, the package with its version, and the dev flag. */
    @Test
    void theApprovalSummaryNamesThePackage() {
        assertEquals(
                "npm add zod@^3 · dev",
                ops.summary(
                        "npm",
                        Json.parseObject("{\"op\":\"add\",\"package\":\"zod\",\"version\":\"^3\",\"dev\":true}")));
        assertEquals(
                "npm add zod",
                ops.summary("npm", Json.parseObject("{\"op\":\"add\",\"package\":\"zod\",\"dev\":false}")));
        assertEquals(
                "npm remove · package zod",
                ops.summary("npm", Json.parseObject("{\"op\":\"remove\",\"package\":\"zod\"}")));
        assertEquals(
                "uv add requests>=2,<3 · dev",
                ops.summary(
                        "uv",
                        Json.parseObject(
                                "{\"op\":\"add\",\"package\":\"requests\",\"version\":\">=2,<3\",\"dev\":true}")));
        assertEquals(
                "cargo add serde@1 · package core",
                ops.summary(
                        "cargo",
                        Json.parseObject(
                                "{\"op\":\"add\",\"crate\":\"serde\",\"version\":\"1\",\"package\":\"core\"}")));
        assertEquals(
                "pnpm add @types/node@^22",
                ops.summary(
                        "pnpm", Json.parseObject("{\"op\":\"add\",\"package\":\"@types/node\",\"version\":\"^22\"}")));
    }
}
