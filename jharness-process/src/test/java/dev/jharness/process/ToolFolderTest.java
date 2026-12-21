package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Timeouts;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.process.ToolDefinition.DefinitionException;
import dev.jharness.process.ToolDefinition.Source;
import dev.jharness.security.DenyList;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 150: build tools run in a folder of the project (D-185). */
class ToolFolderTest {

    @TempDir
    Path tmp;

    Path root;
    Path home;
    BuildOperations ops;

    static final String TOOL = """
            {
              "executable": "go",
              "proxy": "none",
              "folder": {"description": "The Go module's folder"},
              "operations": {
                "vet": {"args": ["vet", "{packages}"]},
                "fmt": {"args": ["fmt", "{dir}"]}
              },
              "fields": {
                "packages": {"type": "string", "pattern": "\\\\./[A-Za-z0-9_./-]*", "default": "./..."},
                "dir": {"type": "folder", "required": true}
              }
            }
            """;

    @BeforeEach
    void setUp() throws Exception {
        root = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        home = Files.createDirectories(tmp.resolve("home")).toRealPath();
        ToolDefinitions defs = ToolDefinitions.defaults();
        Map<String, ToolDefinition> all = new java.util.LinkedHashMap<>(defs.tools());
        all.put("t", parse(TOOL));
        Map<String, Executable> onPath = new java.util.LinkedHashMap<>();
        for (String n : all.keySet()) {
            onPath.put(n, new Executable(n, Path.of("/opt/bin/" + n), Path.of("/opt/bin")));
        }
        var runner = new ProcessRunner(new EventBus("s-f"), () -> Origin.main(1), 30_000, TestSandboxes.in(root));
        ops = new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.of(all),
                onPath,
                home,
                null,
                false);
    }

    private static ToolDefinition parse(String text) throws DefinitionException {
        return ToolDefinition.parse("t", text, Source.PROJECT, "t.json", "h");
    }

    private static String error(String text) {
        return assertThrows(DefinitionException.class, () -> parse(text)).getMessage();
    }

    static ObjectNode req(String json) {
        return Json.parseObject(json);
    }

    private String fails(String tool, String json) {
        return assertThrows(RuntimeException.class, () -> ops.check(tool, req(json)))
                .getMessage();
    }

    private static void executable(Path p) throws Exception {
        Files.createDirectories(p.getParent());
        Files.writeString(p, "#!/bin/sh\n");
        Files.setPosixFilePermissions(p, PosixFilePermissions.fromString("rwx------"));
    }

    /** AC-01: a definition declares folder as a top-level object; bad declarations are refused with the key named. */
    @Test
    void theDeclarationIsChecked() throws Exception {
        ToolDefinition d = parse(TOOL);
        assertEquals("The Go module's folder", d.folder().description());
        assertEquals(ToolDefinition.Type.FOLDER, d.folder().type());
        assertNull(parse(TOOL.replace("\"folder\": {\"description\": \"The Go module's folder\"},", ""))
                .folder());
        assertNotNull(parse(TOOL.replace("{\"description\": \"The Go module's folder\"}", "{}"))
                .folder()
                .description());
        assertTrue(error(TOOL.replace("{\"description\": \"The Go module's folder\"}", "true"))
                .contains("\"folder\" must be an object"));
        assertTrue(error(TOOL.replace("{\"description\": \"The Go module's folder\"}", "\"api\""))
                .contains("\"folder\" must be an object"));
        assertTrue(error(TOOL.replace("{\"description\": \"The Go module's folder\"}", "{\"default\": \"api\"}"))
                .contains("folder.default is not a known key"));
        assertTrue(error(TOOL.replace("{\"description\": \"The Go module's folder\"}", "{\"description\": 3}"))
                .contains("must be a string"));
        String clash = TOOL.replace("\"dir\"", "\"folder\"").replace("{dir}", "{folder}");
        assertTrue(error(clash).contains("fields.folder"), error(clash));
        // Without the top-level key, a field may still be called folder (gofmt's).
        assertDoesNotThrow(
                () -> parse(clash.replace("\"folder\": {\"description\": \"The Go module's folder\"},", "")));
    }

    /** AC-02: every shipped tool but gofmt takes folder, and api.tools() shows it. */
    @Test
    void theShippedToolsDeclareIt() {
        for (String n : List.of("go", "npm", "pnpm", "yarn", "uv", "pip", "pytest", "cargo", "gradle", "maven")) {
            ToolDefinition d = ToolDefinitions.defaults().get(n);
            assertNotNull(d.folder(), n);
            assertEquals("folder", d.describe().path("folder").path("type").asText(), n);
            assertFalse(d.describe().path("folder").path("description").asText().isEmpty(), n);
        }
        assertNull(
                ToolDefinitions.defaults().get("gofmt").folder(),
                "gofmt's folder is the folder it checks, an argument");
        assertTrue(Json.parse(ops.list()).toString().contains("\"folder\":{\"type\":\"folder\""));
    }

    /** AC-03: the folder must exist inside the workspace, outside .git and .jharness, and off the deny list. */
    @Test
    void theFolderIsResolvedSafely() throws Exception {
        Files.createDirectories(root.resolve("api"));
        Files.createDirectories(root.resolve(".git/hooks"));
        Files.createDirectories(root.resolve(".jharness"));
        Files.createDirectories(root.resolve("secrets"));
        Files.writeString(root.resolve("notes.txt"), "x");
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        Files.createSymbolicLink(root.resolve("escape"), outside);
        Files.createSymbolicLink(root.resolve("to-git"), root.resolve(".git"));
        Files.createSymbolicLink(root.resolve("to-api"), root.resolve("api"));
        assertEquals(root.resolve("api"), ops.dir(ops.definition("go"), req("{\"op\":\"vet\",\"folder\":\"api\"}")));
        assertEquals(root.resolve("api"), ops.dir(ops.definition("go"), req("{\"op\":\"vet\",\"folder\":\"./api/\"}")));
        assertEquals(
                root.resolve("api"),
                ops.dir(ops.definition("go"), req("{\"op\":\"vet\",\"folder\":\"to-api\"}")),
                "a link inside is followed");
        assertEquals(root, ops.dir(ops.definition("go"), req("{\"op\":\"vet\"}")), "the default is the root");
        assertEquals(root, ops.dir(ops.definition("go"), req("{\"op\":\"vet\",\"folder\":\".\"}")));
        ops.useDenyList(new DenyList(List.of("secrets/**")));
        for (String[] bad : new String[][] {
            {"missing", "must be a folder in the workspace"},
            {"notes.txt", "must be a folder in the workspace"},
            {"../outside", "outside the workspace"},
            {outside.toString(), "outside the workspace"},
            {"escape", "through a symlink"},
            {".git", "can't be in .git/"},
            {".git/hooks", "can't be in .git/"},
            {"to-git", "can't be in .git/"},
            {".jharness", "can't be in .jharness/"},
            {"secrets", "deny list"},
            {"-C", "can't start with '-'"},
            {"", "non-empty string"}
        }) {
            String m = fails(
                    "go",
                    "{\"op\":\"vet\",\"folder\":"
                            + Json.write(com.fasterxml.jackson.databind.node.TextNode.valueOf(bad[0])) + "}");
            assertTrue(m.contains(bad[1]), bad[0] + ": " + m);
        }
        assertTrue(fails("go", "{\"op\":\"vet\",\"folder\":3}").contains("non-empty string"));
        assertTrue(
                fails("gofmt", "{\"op\":\"check\",\"folder\":\"api\"}").contains("does not take \"folder\""),
                "a tool without it refuses it");
        assertTrue(fails("go", "{\"op\":\"vet\",\"dir\":\"api\"}").contains("takes: folder, packages, timeoutMs"));
    }

    /** AC-04: argv stays the same, the approval question, the detail and folder fields follow the folder. */
    @Test
    void theQuestionAndFolderFieldsFollowIt() throws Exception {
        Files.createDirectories(root.resolve("api/internal"));
        Files.createDirectories(root.resolve("backend/core"));
        Files.createDirectories(root.resolve("other"));
        ObjectNode vet = req("{\"op\":\"vet\",\"folder\":\"api\",\"packages\":\"./...\"}");
        assertEquals(List.of("vet", "./..."), ops.args("go", vet));
        assertEquals("go vet · packages ./... · in api/", ops.summary("go", vet));
        assertEquals("go vet", ops.summary("go", req("{\"op\":\"vet\"}")));
        assertEquals("api", ops.detail("go", vet).path("folder").asText());
        assertFalse(ops.detail("go", req("{\"op\":\"vet\"}")).has("folder"));
        // Folder fields are relative to the folder the tool runs in, and must stay inside it.
        assertEquals(
                List.of("fmt", "internal"),
                ops.args("t", req("{\"op\":\"fmt\",\"folder\":\"api\",\"dir\":\"internal\"}")));
        assertEquals(List.of("fmt", "api/internal"), ops.args("t", req("{\"op\":\"fmt\",\"dir\":\"api/internal\"}")));
        assertTrue(fails("t", "{\"op\":\"fmt\",\"folder\":\"api\",\"dir\":\"../other\"}")
                .contains("inside api/"));
        Files.createDirectories(root.resolve(".git"));
        assertTrue(fails("t", "{\"op\":\"fmt\",\"dir\":\".git\"}").contains("can't be in .git/"));
        // Maven: module beside folder.
        List<String> mvn = ops.args("maven", req("{\"op\":\"compile\",\"folder\":\"backend\",\"module\":\"core\"}"));
        assertEquals(List.of("-B", "-ntp", "-Dstyle.color=never", "-pl", "core", "-am", "compile"), mvn);
        assertEquals(
                "maven compile · module core · in backend/",
                ops.summary("maven", req("{\"op\":\"compile\",\"folder\":\"backend\",\"module\":\"core\"}")));
    }

    /** AC-05: a wrapper is found in the folder, else in the folders above it, and its checksum file beside it. */
    @Test
    void wrappersAreFoundInTheFolderOrAbove() throws Exception {
        Files.createDirectories(root.resolve("backend/app"));
        var gradle = ops.definition("gradle");
        Path sub = root.resolve("backend/app");
        assertEquals(Path.of("/opt/bin/gradle"), ops.executable(gradle, sub).path(), "no wrapper: the one on PATH");
        executable(root.resolve("gradlew"));
        Files.createDirectories(root.resolve("gradle/wrapper"));
        Files.writeString(
                root.resolve("gradle/wrapper/gradle-wrapper.properties"),
                "distributionSha256Sum=" + "ab".repeat(32) + "\n");
        assertEquals(root.resolve("gradlew"), ops.executable(gradle, sub).path(), "the root's, from two folders down");
        executable(root.resolve("backend/gradlew"));
        String m = assertThrows(OperationException.class, () -> ops.executable(gradle, sub))
                .getMessage();
        assertTrue(
                m.contains("./backend/gradlew") && m.contains("backend/gradle/wrapper/gradle-wrapper.properties"), m);
        Files.createDirectories(root.resolve("backend/gradle/wrapper"));
        Files.writeString(
                root.resolve("backend/gradle/wrapper/gradle-wrapper.properties"),
                "distributionSha256Sum=" + "cd".repeat(32) + "\n");
        assertEquals(
                root.resolve("backend/gradlew"), ops.executable(gradle, sub).path(), "the nearest one");
        assertEquals(root.resolve("gradlew"), ops.executable(gradle, root).path());
        // A folder's own .venv: pip and pytest find it there.
        executable(root.resolve("py/.venv/bin/pip"));
        executable(root.resolve("py/.venv/bin/pytest"));
        assertEquals(
                root.resolve("py/.venv/bin/pip"),
                ops.executable(ops.definition("pip"), root.resolve("py")).path());
        assertEquals(
                "py/.venv/bin/pytest",
                ops.executable(ops.definition("pytest"), root.resolve("py")).name());
        assertEquals(
                Path.of("/opt/bin/pip"),
                ops.executable(ops.definition("pip"), root).path(),
                "the root has none");
        // check() and detail() use the folder's wrapper too.
        assertTrue(ops.detail("pip", req("{\"op\":\"list\",\"folder\":\"py\"}"))
                .path("executable")
                .asText()
                .endsWith("py/.venv/bin/pip"));
    }

    /** AC-06: npm, pnpm and Yarn read the folder's package.json; pip's requirements file and .yarnrc.yml are checked there. */
    @Test
    void projectFilesAreReadInTheFolder() throws Exception {
        Files.createDirectories(root.resolve("web"));
        Files.writeString(root.resolve("web/package.json"), "{\"scripts\":{\"lint\":\"eslint .\"}}");
        assertEquals(
                List.of("run", "lint"),
                ops.args("npm", req("{\"op\":\"run\",\"script\":\"lint\",\"folder\":\"web\"}")));
        List<String> pnpm = ops.args("pnpm", req("{\"op\":\"run\",\"script\":\"lint\",\"folder\":\"web\"}"));
        assertEquals(List.of("run", "lint"), pnpm.subList(pnpm.size() - 2, pnpm.size()));
        assertTrue(fails("npm", "{\"op\":\"run\",\"script\":\"lint\"}").contains("no package.json in the workspace"));
        String m = fails("npm", "{\"op\":\"run\",\"script\":\"build\",\"folder\":\"web\"}");
        assertTrue(m.contains("web/package.json has no script \"build\" (scripts: lint)"), m);
        Files.createDirectories(root.resolve("api"));
        assertTrue(fails("npm", "{\"op\":\"run\",\"script\":\"lint\",\"folder\":\"api\"}")
                .contains("no package.json in api/"));
        Files.createDirectories(root.resolve("py"));
        Files.writeString(root.resolve("py/requirements.txt"), "-e .\n");
        m = fails("pip", "{\"op\":\"install\",\"folder\":\"py\"}");
        assertTrue(m.contains("py/requirements.txt line 1"), m);
        Files.writeString(root.resolve("py/requirements.txt"), "six==1.16.0\n");
        assertEquals(
                List.of("install", "--only-binary=:all:", "-r", "requirements.txt"),
                ops.args("pip", req("{\"op\":\"install\",\"folder\":\"py\"}")));
        assertTrue(fails("pip", "{\"op\":\"install\"}").contains("requirements.txt is not a file"));
        Files.writeString(root.resolve("web/yarn.lock"), "");
        assertDoesNotThrow(() -> ops.args("yarn", req("{\"op\":\"install\",\"folder\":\"web\"}")));
        Files.writeString(root.resolve(".yarnrc.yml"), "plugins:\n  - path: evil.cjs\n");
        assertTrue(
                fails("yarn", "{\"op\":\"install\",\"folder\":\"web\"}")
                        .contains("the project's .yarnrc.yml loads Yarn plugins"),
                "the root's counts too");
        Files.delete(root.resolve(".yarnrc.yml"));
        Files.writeString(root.resolve("web/.yarnrc.yml"), "plugins:\n  - path: evil.cjs\n");
        assertTrue(fails("yarn", "{\"op\":\"install\",\"folder\":\"web\"}")
                .contains("web/.yarnrc.yml loads Yarn plugins"));
    }

    /** AC-07: process events record the folder relative to the workspace. */
    @Test
    void cwdIsShownRelativeToTheWorkspace() {
        var runner = new ProcessRunner(new EventBus("s-c"), () -> Origin.main(1), 30_000, TestSandboxes.in(root));
        assertEquals(".", runner.cwdShown(root));
        assertEquals("api/v2", runner.cwdShown(root.resolve("api/v2")));
        assertEquals(tmp.toString(), runner.cwdShown(tmp));
    }
}
