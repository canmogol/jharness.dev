package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.LinkedFiles;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Every place that keeps files from the agent is asked about the same files: links, build folders, nested repositories and
 * other spellings among them. Where two places differ, the row says why. {@link DenyListAgreementTest} does the same for the
 * ways to write a deny glob.
 */
class HiddenFilesAgreementTest {

    /**
     * The places, one letter each: {@code c}alls by name, {@code r}esults (what listings, searches, git output and events
     * may name), {@code p}rocesses, rg ({@code g}) and the {@code j}ava search before their results are filtered,
     * {@code s}how, git's.
     */
    private static final String EVERYWHERE = "crpgjs";

    private static final String NOWHERE = "";

    private static final String DOTFILE = "both searches leave names out that start with a dot";
    private static final String NO_LINKS = "a search doesn't follow a link";
    private static final String BUILD = "a search from above a build folder leaves its deny-listed files out (D-251)";
    private static final String DIALECT =
            "rg reads the glob in a way of its own; the filter of the results drops it (D-255)";
    private static final String LINKED = "only a deny-listed link hides it, and only from processes (F-26)";

    /**
     * @param shows the places that show the file, as letters
     * @param why why they aren't all or none
     */
    private record Row(String path, String shows, String why) {}

    private static Row all(String path) {
        return new Row(path, EVERYWHERE, null);
    }

    private static Row none(String path) {
        return new Row(path, NOWHERE, null);
    }

    private static final List<String> DENY = List.of("a/vault", "x/**", "donn\u00e9es", "vault");

    private static final List<Row> ROWS = List.of(
            none(".env"),
            all("README.md"),
            none("a/vault/f.txt"),
            all("b/a/vault2/f.txt"),
            new Row("b/x/f.txt", "g", DIALECT),
            none("certs/prod.key"),
            all("certs/readme.txt"),
            none("certs/t.key"),
            new Row("cfg/dev.txt", "crgjs", LINKED),
            none("cfg/id_rsa_x"),
            new Row("donne\u0301es/f.txt", "g", DIALECT),
            none("folder.pem/in.txt"),
            new Row("keysdir/in.txt", "crgjs", LINKED),
            new Row("lnk/plainb.txt", "cr", LINKED + "; searches and git know the file by its own path"),
            new Row("lnk/s.key", "p", "a path through a link counts as outside the build folder (D-251)"),
            new Row("nested/.git/config", "p", "processes need git's own data (D-213)"),
            all("nested/src.txt"),
            new Row("node_modules/p/.env", "crps", DOTFILE + "; " + BUILD),
            new Row("node_modules/p/k.pem", "crps", BUILD),
            all("plain.txt"),
            new Row("pub.txt", "crps", NO_LINKS),
            none("server.key"),
            new Row("store/current", "crs", LINKED + "; " + NO_LINKS),
            new Row("store/v3.txt", "crgjs", LINKED),
            none("sub/.env"),
            none("sub/../.env"),
            new Row("sub/target/z.key", "crps", BUILD),
            new Row("target/classes/app.key", "crps", BUILD),
            new Row("target/plainb.txt", "crgjs", LINKED),
            new Row("target/s.key", "crps", BUILD),
            none("vault/f.txt"),
            none("vault/readme"),
            none("x/f.txt"));

    /** Names that differ only in case from one above: files of their own where the disk keeps case. */
    private static final List<Row> KEEPS_CASE = List.of(
            new Row(".ENV", "crps", DOTFILE),
            all("SERVER.KEY"),
            none("TARGET/s.key"),
            none("Target/s.key"),
            all("Vault/f.txt"));

    private static final List<Row> IGNORES_CASE =
            List.of(new Row("TARGET/s.key", "p", "another spelling counts as outside the build folder (D-251)"));

    @TempDir
    Path tmp;

    Path root;
    Path home;
    boolean keepsCase;
    private List<Row> rows;

    @BeforeEach
    void plant() throws Exception {
        root = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        home = Files.createDirectories(tmp.resolve("home")).toRealPath();
        keepsCase = !Files.exists(tmp.resolve("WS"));
        for (String f : List.of(
                "plain.txt",
                ".env",
                "sub/.env",
                "server.key",
                "a/vault/f.txt",
                "b/a/vault2/f.txt",
                "x/f.txt",
                "b/x/f.txt",
                "vault/f.txt",
                "store/v3.txt",
                "README.md",
                "keysdir/in.txt",
                "target/s.key",
                "target/plainb.txt",
                "target/classes/app.key",
                "node_modules/p/k.pem",
                "node_modules/p/.env",
                "sub/target/z.key",
                "donne\u0301es/f.txt",
                "nested/.git/config",
                "nested/src.txt",
                "certs/readme.txt",
                "cfg/dev.txt")) {
            file(f);
        }
        if (keepsCase) {
            for (String f : List.of(".ENV", "SERVER.KEY", "Target/s.key", "Vault/f.txt")) {
                file(f);
            }
        }
        link("store/current", "v3.txt");
        link("certs/prod.key", "../store/current");
        link("folder.pem", "keysdir");
        link("vault/readme", "../README.md");
        link("certs/t.key", "../target/plainb.txt");
        link("lnk", "target");
        link("pub.txt", "target/s.key");
        link("cfg/id_rsa_x", "dev.txt");
        rows = new ArrayList<>(ROWS);
        rows.addAll(keepsCase ? KEEPS_CASE : IGNORES_CASE);
    }

    private void file(String path) throws Exception {
        Path f = root.resolve(path);
        Files.createDirectories(f.getParent());
        Files.writeString(f, "MARK " + path + "\n");
    }

    private void link(String path, String to) throws Exception {
        Files.createSymbolicLink(root.resolve(path), Path.of(to));
    }

    /** Where the deny-listed links above lead, each step on the way. */
    private static final List<String> LED_TO =
            List.of("cfg/dev.txt", "keysdir", "store/current", "store/v3.txt", "target/plainb.txt");

    @Test
    void everyDifferenceHasAReason() {
        for (Row r : rows) {
            boolean agree = r.shows().equals(EVERYWHERE) || r.shows().equals(NOWHERE);
            assertEquals(agree, r.why() == null, r.path());
        }
    }

    @Test
    void everyPlaceGivesTheAnswerOfTheTable() throws Exception {
        FilePolicy files = new FilePolicy(new Workspace(root), List.of(), DENY, home);
        ChildSandbox.Policy policy =
                ChildSandbox.Policy.forSession(root, Files.createDirectories(tmp.resolve("t")), home, DENY);
        List<String> expected =
                rows.stream().map(r -> r.path() + ": " + r.shows()).toList();
        assertEquals(String.join("\n", expected), String.join("\n", answers(files, policy)));
    }

    /** Those links, but for {@code store/current}, whose own name isn't denied. */
    private static final List<String> LINKS =
            List.of("certs/prod.key", "certs/t.key", "cfg/id_rsa_x", "folder.pem", "vault/readme");

    /**
     * With those files on the session's list, and the links gone, no place shows them: what the searches still find by themselves, the filter of
     * the results drops. Every other answer is as before.
     */
    @Test
    void withTheLinkedFilesOnTheListAllAgree() throws Exception {
        LinkedFiles linked = new LinkedFiles();
        LED_TO.forEach(p -> linked.add(root.resolve(p)));
        for (String l : LINKS) {
            Files.delete(root.resolve(l));
        }
        FilePolicy files = new FilePolicy(new Workspace(root), List.of(), DENY, home, linked);
        ChildSandbox.Policy policy = ChildSandbox.Policy.forSession(
                        root, Files.createDirectories(tmp.resolve("t")), home, DENY)
                .withLinked(linked);
        List<String> expected = rows.stream()
                .map(r -> r.path() + ": "
                        + (r.why() != null && r.why().contains(LINKED)
                                ? r.shows().replaceAll("[crps]", "")
                                : r.shows()))
                .toList();
        assertEquals(String.join("\n", expected), String.join("\n", answers(files, policy)));
    }

    /** What each place says of each row's file. */
    private List<String> answers(FilePolicy files, ChildSandbox.Policy policy) throws Exception {
        Workspace ws = new Workspace(root);
        ChildSandbox sandbox = ChildSandbox.detect(policy);
        assumeTrue(sandbox.available(), "no OS sandbox here");
        Optional<Executable> rg = Executables.resolve("rg", root);
        assumeTrue(rg.isPresent(), "rg not installed; CI covers this path");
        Executable git = Executables.resolve("git", root).orElseThrow();
        host(git, "init", "-q", "-b", "main");
        host(git, "add", "-A", "-f");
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
        ProcessRunner runner = new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 200_000, sandbox);
        Duration time = Duration.ofSeconds(60);
        Set<String> byRg = found(new RipgrepSearch(runner, rg.get(), ws, time, files.denyList()));
        Set<String> byJava = found(new JavaSearch(ws, files.denyList()));
        Set<String> byGit = new HashSet<>();
        Matcher m = Pattern.compile("(?m)^\\+\\+\\+ b/(.+?)\\t?$")
                .matcher(new GitOperations(runner, git, ws, time)
                        .run(Json.parseObject("{\"op\": \"show\", \"rev\": \"HEAD\"}"), files::hidden)
                        .full());
        while (m.find()) {
            byGit.add(m.group(1));
        }
        List<Boolean> byProcess = read(runner, time);
        List<String> out = new ArrayList<>();
        for (int i = 0; i < rows.size(); i++) {
            String p = rows.get(i).path();
            out.add(p + ": "
                    + (reads(files, p) ? "c" : "")
                    + (files.hidden(p) ? "" : "r")
                    + (byProcess.get(i) ? "p" : "")
                    + (byRg.contains(p) ? "g" : "")
                    + (byJava.contains(p) ? "j" : "")
                    + (byGit.contains(p) ? "s" : ""));
        }
        return out;
    }

    private static boolean reads(FilePolicy files, String path) {
        try {
            files.read(path);
            return true;
        } catch (Workspace.PathException e) {
            return false;
        }
    }

    private Set<String> found(Search s) {
        Set<String> out = new HashSet<>();
        for (JsonNode n : s.grep("MARK", root, null, false, 1000).get("matches")) {
            out.add(n.get("path").asText());
        }
        return out;
    }

    /** Whether a process can read each row's file: a script in the workspace, in the sandbox, tries them in turn. */
    private List<Boolean> read(ProcessRunner runner, Duration time) throws Exception {
        StringBuilder script = new StringBuilder("#!/bin/sh\n");
        for (Row r : rows) {
            script.append("if grep -q MARK '").append(r.path()).append("' 2>/dev/null; then echo 1; else echo 0; fi\n");
        }
        Path probe = Files.writeString(root.resolve("probe.sh"), script);
        assertTrue(probe.toFile().setExecutable(true));
        ProcessResult r = runner.run(new Executable("probe", probe), List.of(), root, time, Map.of());
        assertEquals(0, r.exitCode(), r.output());
        List<Boolean> out = r.full().lines().map("1"::equals).toList();
        assertEquals(rows.size(), out.size(), r.full());
        return out;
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
