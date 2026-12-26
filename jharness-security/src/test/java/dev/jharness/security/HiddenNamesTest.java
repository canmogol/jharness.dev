package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.jharness.events.SecondPath;
import dev.jharness.testing.Tries;
import dev.jharness.testing.Tries.Gen;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * {@link FilePolicy#hidden} doesn't look up what isn't there: past the last folder of a path that exists, its names alone
 * decide. The answer must be the one that looking at every step gives, for any name, wherever the workspace, the home, the
 * mounts and links lie.
 */
class HiddenNamesTest {

    @TempDir
    Path tmp;

    /** Names of what is there, of what isn't, of what the lists name, in other spellings, and what isn't a name. */
    private static final List<String> SEGMENTS = List.of(
            "..",
            ".",
            "",
            "a",
            "b",
            "none",
            "two words",
            "ws",
            "home",
            "in",
            "up",
            "out",
            "dangling",
            "loop",
            "f.txt",
            "envlink",
            ".env",
            ".ENV",
            ".env.local",
            "x.key",
            "id_rsa.pub",
            "vault",
            "VAULT",
            "conf",
            "prod.yaml",
            "dev.yaml",
            ".jharness",
            ".Jharness",
            "settings.json",
            ".ssh",
            "id",
            ".aws",
            "credentials",
            ".config",
            "gh",
            "hosts.yml",
            ".git",
            "config",
            "target",
            "node_modules",
            "Target",
            "caf\u00e9.txt",
            "cafe\u0301.txt",
            "\u200d.env",
            "a\\b",
            "line\nbreak",
            "x".repeat(300),
            "~",
            "-",
            "*");

    private static void tree(Path root) throws IOException {
        for (String f : List.of(
                "a/f.txt",
                "a/b/.env",
                ".env",
                "vault/f.txt",
                "conf/prod.yaml",
                "conf/dev.yaml",
                "target/x.key",
                "node_modules/a/.env",
                ".jharness/settings.json",
                ".git/config",
                "caf\u00e9.txt")) {
            Files.createDirectories(root.resolve(f).getParent());
            Files.writeString(root.resolve(f), f);
        }
        Files.createSymbolicLink(root.resolve("in"), root.resolve("a"));
        Files.createSymbolicLink(root.resolve("up"), root.getParent());
        Files.createSymbolicLink(root.resolve("dangling"), root.resolve("nowhere"));
        Files.createSymbolicLink(root.resolve("loop"), root.resolve("loop"));
        Files.createSymbolicLink(root.resolve("envlink"), root.resolve(".env"));
        Files.createSymbolicLink(root.resolve("a/target"), root.resolve("target"));
    }

    private Map<String, FilePolicy> policies() throws IOException {
        Path base = tmp.toRealPath();
        Path ws = Files.createDirectories(base.resolve("ws"));
        tree(ws);
        Path home = Files.createDirectories(base.resolve("home"));
        Files.createDirectories(home.resolve(".ssh"));
        Files.writeString(home.resolve(".ssh/id"), "x");
        Files.createSymbolicLink(ws.resolve("out"), home);
        // A home whose own places are links into the workspace, and one that is reached by a link.
        Path moved = Files.createDirectories(base.resolve("moved"));
        Files.createSymbolicLink(moved.resolve(".jharness"), ws.resolve("a/b"));
        Files.createSymbolicLink(moved.resolve(".aws"), ws.resolve("none"));
        Path linked = Files.createSymbolicLink(base.resolve("linked"), ws);
        Path mount = Files.createDirectories(base.resolve("mount"));
        tree(mount);
        List<String> deny = List.of("vault", "conf/prod.yaml", "**/dev.yaml", "caf\u00e9.txt", "two words/**");
        Workspace w = new Workspace(ws);
        Map<String, FilePolicy> all = new LinkedHashMap<>();
        all.put("beside the home", new FilePolicy(w, List.of(mount), deny, home));
        all.put("the home", new FilePolicy(w, List.of(), deny, ws));
        all.put("in the home", new FilePolicy(w, List.of(home), List.of(), base));
        all.put("holds the home", new FilePolicy(new Workspace(base), List.of(), deny, home));
        all.put("a home of links", new FilePolicy(w, List.of(moved), deny, moved));
        all.put("a home by a link", new FilePolicy(w, List.of(), deny, linked));
        all.put("in a build folder", new FilePolicy(new Workspace(ws.resolve("target")), List.of(), deny, home));
        all.put("no list", new FilePolicy(new Workspace(Path.of("/")), List.of(), List.of(), home));
        return all;
    }

    private static String path(Gen g, List<String> starts) {
        List<String> parts = new ArrayList<>();
        for (int n = g.between(1, 6); n > 0; n--) {
            parts.add(g.of(SEGMENTS));
        }
        return (g.chance(3) ? g.of(starts) + "/" : "") + String.join("/", parts);
    }

    @Test
    void theAnswerIsTheOneThatLookingAtEveryStepGives() throws Exception {
        Path base = tmp.toRealPath();
        for (Map.Entry<String, FilePolicy> e : policies().entrySet()) {
            FilePolicy policy = e.getValue();
            List<String> starts = List.of(
                    base.resolve("ws").toString(),
                    base.resolve("home").toString(),
                    base.resolve("mount").toString(),
                    base.resolve("linked").toString(),
                    base.resolve("moved").toString(),
                    base.toString(),
                    "",
                    "/none",
                    "../ws");
            List<String> edges = new ArrayList<>(SEGMENTS);
            for (String s : starts) {
                SEGMENTS.forEach(x -> edges.add(s + "/" + x));
            }
            // Nothing at the end of a way through links that leaves the workspace.
            edges.addAll(
                    List.of("out/.ssh/none", "up/home/.ssh/none/x", "in/none", "up/home/none", "a/target/x.key/none"));
            int[] hidden = new int[2];
            Tries.forAll(e.getKey(), 4000, edges, g -> path(g, starts), p -> {
                boolean want = policy.hidden(p, true);
                hidden[want ? 1 : 0]++;
                assertEquals(want, policy.hidden(p), p);
            });
            assertTrue(hidden[0] > 300 && hidden[1] > 300, e.getKey() + ": " + hidden[0] + " and " + hidden[1]);
        }
    }

    /** A folder that the disk shows at a second path, which no link tells: what isn't there in it counts as well. */
    @Test
    void whatIsntThereIsHiddenAtASecondPathToo() throws Exception {
        Path top = tmp.toRealPath();
        Path home = Files.createDirectories(top.resolve("home"));
        Files.createDirectories(home.resolve(".ssh"));
        Files.createDirectories(home.resolve("project"));
        try (SecondPath unknown = new SecondPath(top, false)) {
            unknown.show();
            for (Path ws : List.of(home.resolve("project"), unknown.of(home), home)) {
                FilePolicy policy = new FilePolicy(new Workspace(ws), List.of(unknown.of(home)), List.of(), home);
                for (String name :
                        List.of(".ssh/none", ".ssh/none/x", ".aws/none", ".jharness/none", "none", "project/none")) {
                    for (Path at : List.of(home.resolve(name), unknown.of(home).resolve(name))) {
                        boolean want = policy.hidden(at.toString(), true);
                        assertEquals(want, policy.hidden(at.toString()), ws + ": " + at);
                        assertEquals(name.startsWith("."), want, ws + ": " + at);
                    }
                }
            }
        }
    }

    /** What is made after a first answer counts at once: a name that was free may be a link now. */
    @Test
    void whatIsMadeLaterCounts() throws Exception {
        Path ws = Files.createDirectories(tmp.toRealPath().resolve("ws"));
        Files.createDirectories(ws.resolve("vault"));
        FilePolicy policy = new FilePolicy(new Workspace(ws), List.of(), List.of("vault"), tmp.resolve("home"));
        assertEquals(false, policy.hidden("new/x"));
        Files.createSymbolicLink(ws.resolve("new"), ws.resolve("vault"));
        assertEquals(true, policy.hidden("new/x"));
        assertEquals(true, policy.hidden("new"));
    }
}
