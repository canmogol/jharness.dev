package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.DenyList;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Everything that reads the deny list gives one answer (D-255): calls by name, the file policy's {@code hidden}, the Java
 * search, rg's exclusions, the OS sandbox's walk and git output, over one table of globs and files.
 */
class DenyListAgreementTest {

    private static final List<String> FILES = List.of(
            "a/b/y",
            "a/vault/d/x",
            "a/vault/x",
            "a/vaults/x",
            "a/x",
            "b/a/vault/x",
            "b/vault/x",
            "b/x",
            "c/b/x/k",
            "top",
            "vault/x");

    /** Each glob and the files it denies. */
    private static final Map<String, List<String>> TABLE = table();

    /** rg takes a folder glob with no leading {@code **}{@code /} from the top only, and not a file {@code x}; the file policy drops both. */
    private static final Map<String, List<String>> RG_ALSO_FINDS = Map.of(
            "vault/**", List.of("a/vault/d/x", "a/vault/x", "b/a/vault/x", "b/vault/x"),
            "a/vault/**", List.of("b/a/vault/x"),
            "a/*/**", List.of("a/x", "b/a/vault/x"),
            "{a,b}/x/**", List.of("a/x", "b/x", "c/b/x/k"));

    private static Map<String, List<String>> table() {
        Map<String, List<String>> t = new LinkedHashMap<>();
        for (String g : List.of("a/vault", "a/vault/", "/a/vault", "/a/vault/", "./a/vault", "/a/vault/**")) {
            t.put(g, List.of("a/vault/d/x", "a/vault/x"));
        }
        for (String g : List.of("vault", "vault/", "**/vault", "**/vault/", "/**/vault", "**/vault/**", "vault/**")) {
            t.put(g, List.of("a/vault/d/x", "a/vault/x", "b/a/vault/x", "b/vault/x", "vault/x"));
        }
        for (String g : List.of("/vault", "./vault", "/vault/", "//vault", "/vault/**", "./vault/**")) {
            t.put(g, List.of("vault/x"));
        }
        for (String g : List.of("**/a/vault", "a/vault/**", "a/vault/**/")) {
            t.put(g, List.of("a/vault/d/x", "a/vault/x", "b/a/vault/x"));
        }
        for (String g : List.of("a/*", "./a/*", "/a/*/")) {
            t.put(g, List.of("a/b/y", "a/vault/d/x", "a/vault/x", "a/vaults/x", "a/x"));
        }
        t.put("a/v*/", List.of("a/vault/d/x", "a/vault/x", "a/vaults/x"));
        for (String g : List.of("*/vault", "{a,b}/vault", "{a,b}/vault/")) {
            t.put(g, List.of("a/vault/d/x", "a/vault/x", "b/vault/x"));
        }
        for (String g : List.of("**", "**/", "/**", "*/", "/*")) {
            t.put(g, FILES);
        }
        // Every mark before and after each kind of body: from the top, and at every level.
        Map<String, List<List<String>>> bodies = Map.of(
                "vault",
                List.of(List.of("vault/x"), List.of("a/vault/d/x", "a/vault/x", "b/a/vault/x", "b/vault/x", "vault/x")),
                "a/vault",
                List.of(List.of("a/vault/d/x", "a/vault/x"), List.of("a/vault/d/x", "a/vault/x", "b/a/vault/x")),
                "a/*",
                List.of(
                        List.of("a/b/y", "a/vault/d/x", "a/vault/x", "a/vaults/x", "a/x"),
                        List.of("a/b/y", "a/vault/d/x", "a/vault/x", "a/vaults/x", "a/x", "b/a/vault/x")),
                "{a,b}/x",
                List.of(List.of("a/x", "b/x"), List.of("a/x", "b/x", "c/b/x/k")));
        bodies.forEach((body, denied) -> {
            for (String prefix : List.of("", "/", "./", "**/", "/**/", "./**/")) {
                for (String suffix : List.of("", "/", "/**")) {
                    boolean everywhere = prefix.contains("**")
                            || prefix.isEmpty() && (body.equals("vault") || suffix.contains("**"));
                    t.put(prefix + body + suffix, denied.get(everywhere ? 1 : 0));
                }
            }
        });
        for (String g : List.of("", "/", "./", ".", "//", "../vault")) {
            t.put(g, List.of());
        }
        return t;
    }

    @TempDir
    Path tmp;

    Path root;
    Path home;
    Workspace ws;

    @BeforeEach
    void setUp() throws Exception {
        root = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        home = Files.createDirectories(tmp.resolve("home")).toRealPath();
        plant(root);
        ws = new Workspace(root);
    }

    private static void plant(Path dir) throws Exception {
        for (String f : FILES) {
            Files.createDirectories(dir.resolve(f).getParent());
            Files.writeString(dir.resolve(f), "TEXT\n");
        }
    }

    private FilePolicy policy(String glob, Path... mounts) {
        return new FilePolicy(ws, List.of(mounts), List.of(glob), home);
    }

    private ProcessRunner runner() {
        return new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, TestSandboxes.in(root));
    }

    private static List<String> without(List<String> denied) {
        return FILES.stream().filter(f -> !denied.contains(f)).toList();
    }

    private static List<String> found(Search s, Path dir) {
        TreeSet<String> listed = new TreeSet<>();
        for (JsonNode n : s.listFiles(dir, null, 100).get("files")) {
            listed.add(n.asText());
        }
        TreeSet<String> matched = new TreeSet<>();
        for (JsonNode n : s.grep("TEXT", dir, null, false, 100).get("matches")) {
            matched.add(n.get("path").asText());
        }
        assertEquals(listed, matched, s.engine() + ": listFiles and grep");
        return List.copyOf(listed);
    }

    @Test
    void callsByNameAndResults() {
        TABLE.forEach((glob, denied) -> {
            FilePolicy p = policy(glob);
            for (String f : FILES) {
                boolean refused = false;
                try {
                    p.read(f);
                } catch (Workspace.PathException e) {
                    refused = true;
                }
                assertEquals(denied.contains(f), refused, "read, \"" + glob + "\": " + f);
                assertEquals(denied.contains(f), p.hidden(f), "hidden, \"" + glob + "\": " + f);
            }
        });
    }

    @Test
    void theJavaSearch() {
        TABLE.forEach((glob, denied) -> assertEquals(
                without(denied), found(new JavaSearch(ws, policy(glob).denyList()), root), "\"" + glob + "\""));
    }

    @Test
    void ripgrep() {
        Optional<Executable> rg = Executables.resolve("rg", root);
        assumeTrue(rg.isPresent(), "rg not installed; CI covers this path");
        ProcessRunner runner = runner();
        assumeTrue(runner.sandbox().available(), "no OS sandbox here");
        TABLE.forEach((glob, denied) -> {
            FilePolicy p = policy(glob);
            List<String> raw =
                    found(new RipgrepSearch(runner, rg.get(), ws, Duration.ofSeconds(60), p.denyList()), root);
            List<String> also = RG_ALSO_FINDS.getOrDefault(glob, List.of());
            assertEquals(
                    FILES.stream()
                            .filter(f -> !denied.contains(f) || also.contains(f))
                            .toList(),
                    raw,
                    "rg, \"" + glob + "\"");
            assertEquals(
                    without(denied),
                    raw.stream().filter(f -> !p.hidden(f)).toList(),
                    "what the agent gets, \"" + glob + "\"");
        });
    }

    @Test
    void theSandboxsWalk() {
        TABLE.forEach((glob, denied) -> {
            var p = new ChildSandbox.Policy(root, tmp.resolve("t"), List.of(), new DenyList(List.of(glob)));
            List<Path> hidden = ChildSandbox.deniedInWorkspace(p, List.of());
            assertEquals(
                    denied,
                    FILES.stream()
                            .filter(f -> hidden.stream().anyMatch(root.resolve(f)::startsWith))
                            .toList(),
                    "\"" + glob + "\"");
        });
    }

    @Test
    void gitOutput() throws Exception {
        Executable git = Executables.resolve("git", root).orElseThrow();
        host(git, "init", "-q", "-b", "main");
        host(git, "add", "-A");
        host(
                git,
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "user.name=Test",
                "commit",
                "-q",
                "--no-verify",
                "-m",
                "files");
        ProcessRunner runner = runner();
        assumeTrue(runner.sandbox().available(), "no OS sandbox here");
        GitOperations ops = new GitOperations(runner, git, ws, Duration.ofSeconds(30));
        Pattern file = Pattern.compile("(?m)^\\+\\+\\+ b/(.+)$");
        TABLE.forEach((glob, denied) -> {
            ProcessResult r = ops.run(Json.parseObject("{\"op\": \"show\", \"rev\": \"HEAD\"}"), policy(glob)::hidden);
            assertEquals(0, r.exitCode(), r.output());
            List<String> shown = new ArrayList<>();
            Matcher m = file.matcher(r.full());
            while (m.find()) {
                shown.add(m.group(1));
            }
            assertEquals(without(denied), shown, "\"" + glob + "\"");
        });
    }

    /** In a mount the globs count from the mount's top, also for a search of a folder in it. */
    @Test
    void aMountedFolder() throws Exception {
        Path mount = Files.createDirectories(tmp.resolve("docs")).toRealPath();
        plant(mount);
        TABLE.forEach((glob, denied) -> {
            FilePolicy p = policy(glob, mount);
            Search java = new JavaSearch(ws, p.denyList(), p::mounts);
            for (String f : FILES) {
                assertEquals(denied.contains(f), p.hidden(mount.resolve(f).toString()), "\"" + glob + "\": " + f);
            }
            for (String dir : List.of("", "a", "b")) {
                if (!dir.isEmpty() && p.hidden(mount.resolve(dir).toString())) {
                    continue;
                }
                List<String> expected = without(denied).stream()
                        .filter(f -> dir.isEmpty() || f.startsWith(dir + "/"))
                        .map(f -> mount.resolve(f).toString())
                        .toList();
                assertEquals(expected, found(java, mount.resolve(dir)), "\"" + glob + "\" in " + dir);
            }
        });
    }

    /** Test setup only: git outside the sandbox and outside ProcessRunner. */
    private void host(Executable git, String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of(git.path().toString(), "-c", "core.hooksPath=/dev/null"));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd)
                .directory(root.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), String.join(" ", cmd) + ": " + out);
    }
}
