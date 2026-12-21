package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Spec 197 AC-01, AC-03 (D-227): what a bubblewrap child's root holds for a run: the system folders, the toolchain's folders
 * from its program, {@code PATH}, environment and arguments, links on the way put back as links; never {@code /}, /tmp, the
 * home or a folder above the session's temp folder.
 */
class RootAllowlistTest {

    /** Outside /tmp, which the allowlist leaves to the private /tmp's own rule (spec 101). */
    Path base;

    Path home;
    Path sessionTmp;

    @BeforeEach
    void setUp() throws Exception {
        // The allowlist builds bubblewrap's root, on Linux only; macOS's own folder layout (/etc a link) isn't its
        // business.
        assumeTrue(
                System.getProperty("os.name", "")
                        .toLowerCase(java.util.Locale.ROOT)
                        .contains("linux"),
                "Linux only");
        base = Files.createTempDirectory(
                        Files.createDirectories(Path.of("target", "allowlist-test"))
                                .toAbsolutePath(),
                        "a-")
                .toRealPath();
        home = Files.createDirectories(base.resolve("home"));
        sessionTmp = Files.createDirectories(base.resolve("sess/tmp"));
    }

    @AfterEach
    void tearDown() throws Exception {
        if (base == null) {
            return;
        }
        try (var w = Files.walk(base)) {
            for (Path f : w.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(f);
            }
        }
    }

    private RootAllowlist of(List<String> argv, Map<String, String> env, List<Path> readable) {
        return RootAllowlist.of(home, sessionTmp, List.of(), readable, argv, env);
    }

    @Test
    void theSystemFoldersAndTheirLinks() {
        RootAllowlist r = of(List.of(), Map.of(), List.of());
        assertTrue(r.folders().contains(Path.of("/usr")) && r.folders().contains(Path.of("/etc")), r.toString());
        assertFalse(
                r.folders().contains(Path.of("/"))
                        || r.folders().contains(Path.of("/home"))
                        || r.folders().contains(Path.of("/var")),
                r.toString());
        if (Files.isSymbolicLink(Path.of("/bin"))) {
            assertEquals("usr/bin", r.links().get(Path.of("/bin")), "merged /usr: /bin stays a link");
            assertFalse(r.folders().contains(Path.of("/usr/bin")), "inside /usr already");
        }
        for (Path f : r.folders()) {
            assertTrue(Files.exists(f), "only existing paths: " + f);
            assertFalse(f.startsWith("/tmp") || f.startsWith("/run") || f.startsWith("/proc"), f.toString());
        }
    }

    @Test
    void aProgramInABinFolderBringsItsPrefix() throws Exception {
        Path node = Files.createDirectories(base.resolve("nvm/versions/node/v26/bin"));
        Path cli = Files.createDirectories(base.resolve("nvm/versions/node/v26/lib/node_modules/npm/bin"))
                .resolve("npm-cli.js");
        Files.writeString(cli, "");
        Path npm = Files.createSymbolicLink(node.resolve("npm"), Path.of("../lib/node_modules/npm/bin/npm-cli.js"));
        RootAllowlist r = of(List.of(npm.toString(), "test"), Map.of(), List.of());
        assertTrue(r.folders().contains(base.resolve("nvm/versions/node/v26")), r.toString());
        assertFalse(r.folders().contains(base.resolve("nvm")), "only the prefix: " + r);
        assertTrue(r.shows(cli) && r.shows(npm), r.toString());
    }

    @Test
    void aPathThroughLinksIsPutBackHopByHop() throws Exception {
        Path maven = Files.createDirectories(base.resolve("sdkman/candidates/maven/3.9.9/bin"));
        Files.writeString(maven.resolve("mvn"), "");
        Path current = Files.createSymbolicLink(base.resolve("sdkman/candidates/maven/current"), Path.of("3.9.9"));
        Path jdk = Files.createDirectories(base.resolve("jdks/25"));
        Path link = Files.createSymbolicLink(base.resolve("java-home"), jdk);
        RootAllowlist r = of(
                List.of(),
                Map.of(
                        "PATH",
                        current.resolve("bin") + ":/usr/bin",
                        "JAVA_HOME",
                        link.toString(),
                        "HOME",
                        home.toString()),
                List.of());
        assertTrue(r.folders().contains(base.resolve("sdkman/candidates/maven/3.9.9")), r.toString());
        assertEquals("3.9.9", r.links().get(current), r.toString());
        assertTrue(r.folders().contains(jdk), r.toString());
        assertEquals(jdk.toString(), r.links().get(link), r.toString());
        assertFalse(r.folders().contains(home), "HOME is never bound: " + r);
        List<String> a = r.args(home);
        String s = String.join(" ", a);
        assertTrue(s.contains("--symlink 3.9.9 " + current), s);
        assertTrue(s.contains("--ro-bind /sys /sys") && s.contains("--dir " + home), s);
    }

    @Test
    void neverTheRootTmpTheHomeOrAboveTheSessionTemp() throws Exception {
        Path bin = Files.createDirectories(home.resolve("bin"));
        Files.writeString(bin.resolve("tool"), "");
        Path notes = Files.writeString(home.resolve("notes.txt"), "x");
        Path net = Files.writeString(base.resolve("sess/proxy-auth"), "x");
        RootAllowlist r = of(
                List.of(bin.resolve("tool").toString(), notes.toString(), net.toString(), "/", "/tmp/x"),
                Map.of("PATH", bin + ":/:/tmp"),
                List.of(home, Path.of("/")));
        assertTrue(r.folders().contains(bin), "~/bin itself, not the home above it: " + r);
        assertTrue(r.folders().contains(notes), "a file in the home alone: " + r);
        assertTrue(r.folders().contains(net), "a file beside the session's temp folder alone: " + r);
        for (Path never : List.of(home, Path.of("/"), Path.of("/tmp"), base.resolve("sess"), base)) {
            assertFalse(r.folders().contains(never), never + ": " + r);
        }
    }

    /**
     * A virtual environment's console script outside the workspace (pipx's): its {@code #!} line names the environment's
     * python, a link to a Python installed in the home (uv's, pyenv's), which comes with its prefix. Review A1 of PR #308: one
     * in the workspace, whose {@code #!} line the repository chose, brings nothing in.
     */
    @Test
    void aScriptsInterpreterComesWithItsPrefixUnlessTheWorkspaceChoseIt() throws Exception {
        Path python = Files.createDirectories(base.resolve("uv/python/cpython-3.12/bin"))
                .resolve("python3.12");
        Files.writeString(python, "");
        Path ws = Files.createDirectories(base.resolve("ws"));
        for (Path venv : List.of(
                Files.createDirectories(base.resolve("pipx/venvs/t/bin")),
                Files.createDirectories(ws.resolve(".venv/bin")))) {
            Files.createSymbolicLink(venv.resolve("python"), python);
            Files.writeString(venv.resolve("pytest"), "#!" + venv.resolve("python") + " -I\nimport pytest\n");
        }
        Path pipx = base.resolve("pipx/venvs/t/bin/pytest");
        RootAllowlist r = of(List.of(pipx.toString(), "-x"), Map.of(), List.of());
        assertTrue(r.folders().contains(base.resolve("uv/python/cpython-3.12")), r.toString());
        assertEquals(base.resolve("pipx/venvs/t/bin/python").toString(), RootAllowlist.interpreter(pipx.toString()));
        assertNull(RootAllowlist.interpreter(python.toString()), "no #! line");
        assertNull(RootAllowlist.interpreter(base.resolve("missing").toString()));
        RootAllowlist w = RootAllowlist.ofCommands(
                home,
                sessionTmp,
                List.of(),
                List.of(),
                List.of(List.of(ws.resolve(".venv/bin/pytest").toString())),
                Map.of(),
                ws,
                ChildSandbox.Confined.NONE);
        assertFalse(HostSockets.underAny(base.resolve("uv"), w.folders()), w.toString());
    }

    /**
     * Review A1 of PR #308: arguments and environment variables a project's tool file or the model chose bring nothing in;
     * the same values from the host or the user do.
     */
    @Test
    void confinedValuesBringNothingIn() throws Exception {
        Path app = Files.createDirectories(base.resolve("app"));
        Path data =
                Files.writeString(Files.createDirectories(base.resolve("data")).resolve("d.txt"), "x");
        Path sdk = Files.createDirectories(base.resolve("sdk"));
        List<String> argv = List.of("/usr/bin/true", data.toString(), "--x");
        Map<String, String> env = Map.of("APP_DIR", app.toString(), "SDK", sdk.toString());
        RootAllowlist open = RootAllowlist.ofCommands(
                home, sessionTmp, List.of(), List.of(), List.of(argv), env, null, ChildSandbox.Confined.NONE);
        assertTrue(open.folders().containsAll(List.of(app, data.getParent(), sdk)), open.toString());
        RootAllowlist c = RootAllowlist.ofCommands(
                home,
                sessionTmp,
                List.of(),
                List.of(),
                List.of(argv),
                env,
                null,
                new ChildSandbox.Confined(List.of(data.toString()), List.of("APP_DIR")));
        assertFalse(c.folders().contains(app) || c.folders().contains(data.getParent()), c.toString());
        assertTrue(c.folders().contains(sdk), "the host's value: " + c);
    }

    /** Review A5 of PR #308: ~/.jharness is never bound, by a link or a path inside it. */
    @Test
    void jharnesssOwnFolderIsNeverBound() throws Exception {
        Path jh = Files.createDirectories(home.resolve(".jharness/tools"));
        Path link = Files.createSymbolicLink(base.resolve("jh"), home.resolve(".jharness"));
        RootAllowlist r = of(
                List.of("/usr/bin/true", jh.toString()),
                Map.of("J", link.toString()),
                List.of(home.resolve(".jharness"), link));
        assertFalse(
                HostSockets.underAny(jh, r.folders())
                        || r.folders().stream().anyMatch(f -> f.startsWith(home.resolve(".jharness"))),
                r.toString());
    }

    @Test
    void anArgumentFileBringsItsFolderAndAClassPathEachEntry() throws Exception {
        Path models = Files.createDirectories(base.resolve("models"));
        Path w = Files.writeString(models.resolve("w.bin"), "");
        Path jars = Files.createDirectories(base.resolve("m2/org/x/1.0"));
        Path jar = Files.writeString(jars.resolve("x-1.0.jar"), "");
        Path classes = Files.createDirectories(base.resolve("proj/target/classes"));
        RootAllowlist r = of(
                List.of(
                        "/usr/bin/java",
                        "-cp",
                        jar + ":" + classes,
                        "--weights",
                        w.toString(),
                        base.resolve("missing").toString()),
                Map.of(),
                List.of());
        assertTrue(r.folders().containsAll(List.of(models, jars, classes)), r.toString());
        assertFalse(
                r.folders().contains(base.resolve("proj/target")) || r.folders().contains(base.resolve("missing")),
                r.toString());
    }

    @Test
    void settingsAddFoldersAndALinkLoopAddsNothing() throws Exception {
        Path sdk = Files.createDirectories(base.resolve("data/sdk"));
        Path a = base.resolve("loop-a");
        Files.createSymbolicLink(a, base.resolve("loop-b"));
        Files.createSymbolicLink(base.resolve("loop-b"), a);
        RootAllowlist r = of(List.of(a.resolve("bin/x").toString()), Map.of("PATH", a.toString()), List.of(sdk));
        assertTrue(r.folders().contains(sdk), r.toString());
        assertFalse(r.links().containsKey(a), "a loop leads nowhere: " + r);
        assertTrue(r.shows(sdk.resolve("deep/file")) && !r.shows(base.resolve("data")), r.toString());
    }

    @Test
    void theRealHomesDefaults() throws Exception {
        Files.writeString(home.resolve(".gitconfig"), "[user]\n");
        Files.createDirectories(home.resolve(".rustup/toolchains"));
        Files.createDirectories(home.resolve(".config/git"));
        Files.writeString(home.resolve(".bashrc"), "");
        RootAllowlist r = of(List.of(), Map.of(), List.of());
        assertTrue(
                r.folders()
                        .containsAll(List.of(
                                home.resolve(".gitconfig"), home.resolve(".rustup"), home.resolve(".config/git"))),
                r.toString());
        assertFalse(r.shows(home.resolve(".bashrc")) || r.shows(home.resolve(".config/other")), r.toString());
    }
}
