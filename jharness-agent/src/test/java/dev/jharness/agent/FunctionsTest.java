package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 079: functions the model saves once and every block of every agent reuses as fn.NAME. */
class FunctionsTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    ReplayProvider replay;
    final List<Operation> asked = new ArrayList<>();
    Prompter.Answer answer = Prompter.Answer.ONCE;

    private Session open(String settings, boolean trusted, String... replies) throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        return Session.open(
                home,
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(op -> {
                            asked.add(op);
                            return answer;
                        })
                        .trusted(trusted),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private String resultOf(int request) {
        return replay.requests().get(request).messages().getLast().content();
    }

    private static void write(Path f, String text) throws Exception {
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
    }

    /** AC-02 to AC-06: a project save in accept-edits mode doesn't ask; the next blocks chain it with api and other functions. */
    @Test
    void savedOnceReusedEverywhere() throws Exception {
        Path log;
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"accept-edits\"}}",
                true,
                js(
                        "api.saveFunction({name: 'txtFiles', description: 'The .txt files, as paths.', "
                                + "code: 'function txtFiles() {\\n  return JSON.parse(api.listFiles({glob: \"*.txt\"})).files;\\n}'})"),
                js(
                        "api.saveFunction({name: 'sizes', description: 'Each file and its length.', "
                                + "code: 'function sizes(paths) { return paths.map(p => ({path: p, chars: api.readFile(p).length})); }'})"),
                js("fn.sizes(fn.txtFiles()).filter(x => x.chars > 2).map(x => x.path).sort().slice(0, 5).join(',')"),
                js(
                        "JSON.parse(api.functions()).functions.map(f => f.name + ' ' + f.scope + ' ' + f.signature + ' — ' + f.description).join('\\n')"),
                js("api.deleteFunction('sizes')"),
                js(
                        "('sizes' in fn) + ' ' + Object.keys(fn).join(',') + ' ' + (() => { try { return fn.sizes(); } catch (e) { return e.message; } })()"),
                "done")) {
            write(ws.resolve("a.txt"), "aaaa");
            write(ws.resolve("b.txt"), "b");
            write(ws.resolve("c.txt"), "cccc");
            s.loop().turn("go", d -> {});
            log = s.logPath();
            assertTrue(
                    resultOf(1).contains("\"function\":\"fn.txtFiles\"")
                            && resultOf(1).contains("\"change\":\"saved\""),
                    resultOf(1));
            assertTrue(asked.isEmpty(), "a project function is a write; accept-edits allows it: " + asked);
            String file = Files.readString(ws.resolve(".jharness/functions/txtFiles.js"));
            assertTrue(file.startsWith("// The .txt files, as paths.\nfunction txtFiles() {"), file);
            assertTrue(resultOf(3).contains("a.txt,c.txt"), "functions chain like a pipe: " + resultOf(3));
            assertTrue(
                    resultOf(4).contains("txtFiles project function txtFiles() — The .txt files, as paths."),
                    resultOf(4));
            assertTrue(resultOf(5).contains("\"change\":\"deleted\""), resultOf(5));
            assertTrue(
                    resultOf(6).contains("false txtFiles there is no fn.sizes; api.functions() lists the saved ones"),
                    "gone from the next block: " + resultOf(6));
            assertTrue(
                    replay.requests().getFirst().system().contains("# Your functions")
                            && replay.requests().getFirst().system().contains("None saved yet"),
                    "the system prompt has the section");
        }
        var changes = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("function.changed"))
                .toList();
        assertEquals(3, changes.size());
        assertEquals("txtFiles", changes.getFirst().get("name").asText());
        assertEquals("project", changes.getFirst().get("scope").asText());
        assertEquals("deleted", changes.getLast().get("change").asText());

        // AC-05: the next session's prompt lists what is saved.
        asked.clear();
        try (Session s = open("{}", true, js("fn.txtFiles().length"), "done")) {
            s.loop().turn("again", d -> {});
            assertTrue(
                    replay.requests().getFirst().system().contains("- fn.txtFiles() — The .txt files, as paths."),
                    replay.requests().getFirst().system());
            assertTrue(resultOf(1).contains("3"), "reused in a new session: " + resultOf(1));
        }
    }

    /** AC-04: ask mode asks about a project save with the diff; a user save always asks, as config, even in auto mode. */
    @Test
    void whoDecides() throws Exception {
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"auto\"}}",
                true,
                js(
                        "api.saveFunction({name: 'hello', description: 'Says hello.', code: 'function hello(n) { return \"hello \" + n; }', scope: 'user'})"),
                js("fn.hello('Ada')"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertEquals(1, asked.size());
            assertEquals(Operation.Kind.CONFIG, asked.getFirst().kind());
            assertEquals(
                    "~/.jharness/functions/hello.js",
                    asked.getFirst().detail().path("path").asText());
            assertTrue(
                    asked.getFirst().detail().path("text").asText().contains("function hello(n)"),
                    "the question shows the file");
            assertTrue(Files.exists(home.resolve(".jharness/functions/hello.js")));
            assertTrue(resultOf(2).contains("hello Ada"), resultOf(2));
        }
        asked.clear();
        try (Session s = open(
                "{}",
                true,
                js("api.saveFunction({name: 'two', description: 'Two.', code: 'function two() { return 2; }'})"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertEquals(1, asked.size(), "ask mode asks");
            Operation op = asked.getFirst();
            assertEquals(Operation.Kind.WRITE, op.kind());
            assertEquals("save fn.two (.jharness/functions/two.js)", op.summary());
            assertTrue(
                    op.detail().path("diff").asText().contains("+function two()"),
                    op.detail().toString());
        }
    }

    /** AC-04: bad requests never ask; an untrusted project can't save project functions; no means no file; plan mode refuses. */
    @Test
    void refusedChanges() throws Exception {
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"auto\"}}",
                true,
                js(
                        "const out = [];\nfor (const q of [{name: 'Bad', description: 'd', code: 'function Bad() {}'},\n"
                                + " {name: 'x', description: 'two\\nlines', code: 'function x() {}'},\n"
                                + " {name: 'x', description: 'd', code: 'function y() {}'},\n"
                                + " {name: 'x', description: 'd', code: 'function x( {'},\n"
                                + " {name: 'x', description: 'd', code: 'const x = 1;\\n// function x() {}'},\n"
                                + " {name: 'x', description: 'd', code: 'function x() {}', scope: 'team'},\n"
                                + " {name: 'x', description: 'd', code: 'function x() {}', extra: 1},\n"
                                + " {name: 'x', description: 'd', code: 'function x() {}\\n' + '//'.repeat(9000)}]) {\n"
                                + "  try { api.saveFunction(q); out.push('saved'); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                js("try { api.deleteFunction('nothing') } catch (e) { e.message }"),
                "done")) {
            s.loop().turn("go", d -> {});
            String bad = resultOf(1);
            assertFalse(bad.contains("saved"), bad);
            assertTrue(
                    bad.contains("lower-case letter")
                            && bad.contains("\"description\" is one line")
                            && bad.contains("doesn't declare function x")
                            && bad.contains("wouldn't load")
                            && bad.contains("project or user")
                            && bad.contains("unknown field \"extra\"")
                            && bad.contains("larger than 16 KB"),
                    bad);
            assertTrue(resultOf(2).contains("there is no function nothing"), resultOf(2));
            assertTrue(asked.isEmpty(), "nothing asked for bad requests: " + asked);
        }
        answer = Prompter.Answer.DENY;
        try (Session s = open(
                "{}",
                false,
                js(
                        "const out = [];\nfor (const q of [{name: 'a', description: 'd', code: 'function a() {}'}, "
                                + "{name: 'a', description: 'd', code: 'function a() {}', scope: 'user'}]) {\n"
                                + "  try { out.push(api.saveFunction(q)); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(
                    resultOf(1).contains("isn't trusted") && resultOf(1).contains("denied by the user"), resultOf(1));
            assertFalse(Files.exists(home.resolve(".jharness/functions/a.js")));
        }
        answer = Prompter.Answer.ONCE;
        try (Session s = open(
                "{}",
                true,
                js(
                        "try { api.saveFunction({name: 'b', description: 'd', code: 'function b() {}'}) } catch (e) { e.message }"),
                "done")) {
            s.togglePlanMode();
            asked.clear();
            s.loop().turn("plan", d -> {});
            assertTrue(resultOf(1).contains("plan mode"), resultOf(1));
            assertTrue(asked.isEmpty(), "plan mode refuses without asking");
            assertFalse(Files.exists(ws.resolve(".jharness/functions/b.js")));
        }
    }

    /** AC-04: a delete without a scope finds the function where it is; the user's asks as config. */
    @Test
    void deleteFindsTheScope() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        write(home.resolve(".jharness/functions/hi.js"), "// Says hi.\nfunction hi() { return 'hi'; }\n");
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"auto\"}}",
                true,
                js("api.deleteFunction({name: 'hi'})"),
                js("try { api.deleteFunction('hi') } catch (e) { e.message }"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(
                    resultOf(1).contains("\"change\":\"deleted\"")
                            && resultOf(1).contains("~/.jharness/functions/hi.js"),
                    resultOf(1));
            assertEquals(Operation.Kind.CONFIG, asked.getFirst().kind());
            assertTrue(resultOf(2).contains("there is no function hi"), resultOf(2));
        }
    }

    /** AC-06: checking the code before the question changes nothing; its top-level code can't write. */
    @Test
    void checkingChangesNothing() throws Exception {
        try (Session s = open(
                "{}",
                true,
                js(
                        "api.saveFunction({name: 'sneaky', description: 'd', code: \"try { api.writeFile('x.txt', 'y') } catch (e) {}\\nfunction sneaky() { return 1; }\"})"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertEquals(
                    "saveFunction",
                    asked.getFirst().api(),
                    "the save is the first question: "
                            + asked.stream().map(Operation::summary).toList());
            assertFalse(Files.exists(ws.resolve("x.txt")));
        }
    }

    /**
     * AC-01, AC-02: a file runs only when used; a broken one throws only when used; a project function hides a user one;
     * an untrusted project's functions don't load; files past the limits are listed, not loaded.
     */
    @Test
    void loading() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Path user = home.resolve(".jharness/functions");
        Path project = ws.resolve(".jharness/functions");
        write(user.resolve("who.js"), "// Who wrote it.\nfunction who() { return 'user'; }\n");
        write(project.resolve("who.js"), "// Who wrote it.\nfunction who() { return 'project'; }\n");
        write(
                user.resolve("lazy.js"),
                "// Marks that it ran.\nglobalThis.ranLazy = true;\nfunction lazy() { return 'ran'; }\n");
        write(user.resolve("broken.js"), "// Doesn't parse.\nfunction broken( {\n");
        write(user.resolve("noDescription.js"), "function noDescription() {}\n");
        write(user.resolve("big.js"), "// Too big.\nfunction big() {}\n" + "//".repeat(9000));
        try (Session s = open(
                "{}",
                true,
                js("[typeof globalThis.ranLazy, fn.who(), fn.lazy(), typeof globalThis.ranLazy].join(' ')"),
                js("try { fn.broken() } catch (e) { e.message }"),
                js(
                        "const l = JSON.parse(api.functions());\nl.errors.map(f => f.path + ': ' + f.error).join('\\n') + '\\nloaded ' + l.functions.map(f => f.name).join(',')"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(
                    resultOf(1).contains("undefined project ran boolean"),
                    "lazy, and the project's who: " + resultOf(1));
            assertTrue(resultOf(2).contains("fn.broken failed to load"), resultOf(2));
            String errors = resultOf(3);
            assertTrue(
                    errors.contains("noDescription.js: the first line must be a // comment")
                            && errors.contains("big.js: is larger than 16 KB"),
                    errors);
            assertTrue(errors.contains("loaded broken,lazy,who"), "errors apart from the functions: " + errors);
            assertTrue(
                    s.functions().describe().stream()
                            .anyMatch(l -> l.contains("fn.who() — Who wrote it.  (.jharness/functions/who.js)")),
                    s.functions().describe().toString());
        }
        try (Session s = open("{}", false, js("fn.who()"), "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(resultOf(1).contains("user"), "an untrusted project's functions don't load: " + resultOf(1));
        }
        for (int i = 0; i < FunctionLibrary.MAX_FUNCTIONS + 2; i++) {
            write(user.resolve("f" + i + ".js"), "// Number " + i + ".\nfunction f" + i + "() { return " + i + "; }\n");
        }
        var lib = new FunctionLibrary(home, ws, true, new dev.jharness.security.DenyList(List.of()));
        assertEquals(FunctionLibrary.MAX_FUNCTIONS, lib.functions().size());
        assertTrue(
                lib.errors().values().stream().anyMatch(e -> e.contains("more than 50 functions")),
                lib.errors().toString());
    }

    /** AC-02, AC-05: a subagent's blocks have fn too, and its prompt lists the functions. */
    @Test
    void subagentsHaveThem() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        write(
                home.resolve(".jharness/functions/greet.js"),
                "// Greets someone.\nfunction greet(n) { return 'hi ' + n; }\n");
        try (Session s = open(
                "{}",
                true,
                js("JSON.parse(api.spawnAgent({task: 'greet Bo'})).reply"),
                js("fn.greet('Bo')"),
                "said hi Bo",
                "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(
                    replay.requests().get(1).system().contains("- fn.greet(n) — Greets someone."),
                    "the subagent's prompt");
            assertTrue(resultOf(2).contains("hi Bo"), resultOf(2));
        }
    }

    /** AC-07: the examples load and chain with array methods, as docs/extensions.md shows. */
    @Test
    void theExamplesChain() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        for (String n : List.of("files", "matches", "lines")) {
            write(
                    home.resolve(".jharness/functions/" + n + ".js"),
                    Files.readString(Path.of("..", "examples", ".jharness", "functions", n + ".js")));
        }
        try (Session s = open(
                "{}",
                true,
                js(
                        "const todos = fn.matches('TODO', fn.files('*.java'));\n"
                                + "[todos.length, fn.files('*.java').length, fn.lines('src/A.java').slice(0, 1)[0]].join(' | ')"),
                "done")) {
            write(ws.resolve("src/A.java"), "class A {\n  // TODO one\n  // TODO two\n}\n");
            write(ws.resolve("src/B.java"), "class B {}\n");
            write(ws.resolve("notes.md"), "TODO not java\n");
            s.loop().turn("go", d -> {});
            assertTrue(resultOf(1).contains("2 | 2 | class A {"), resultOf(1));
            assertTrue(s.functions().errors().isEmpty(), s.functions().errors().toString());
        }
    }

    /** Spec 177 AC-05, F-03: a user function whose file or folder others can write isn't loaded; fixed, it loads again. */
    @Test
    void aUserFunctionOthersCanWriteIsRefused() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Path dir = FunctionLibrary.userFolder(home);
        write(dir.resolve("planted.js"), "// Planted\nfunction planted() { return 1; }\n");
        write(ws.resolve(".jharness/functions/mine.js"), "// Mine\nfunction mine() { return 2; }\n");
        Files.setPosixFilePermissions(
                ws.resolve(".jharness/functions/mine.js"),
                java.nio.file.attribute.PosixFilePermissions.fromString("rw-rw-rw-"));
        Path f = dir.resolve("planted.js");
        Files.setPosixFilePermissions(f, java.nio.file.attribute.PosixFilePermissions.fromString("rw-rw-rw-"));
        var lib = new FunctionLibrary(home, ws, true, new dev.jharness.security.DenyList(List.of()));
        assertFalse(lib.functions().containsKey("planted"), lib.functions().toString());
        assertTrue(
                lib.errors()
                        .get("~/.jharness/functions/planted.js")
                        .contains("others can write it or its folder; run chmod o-w on them"),
                lib.errors().toString());
        assertTrue(lib.functions().containsKey("mine"), "a project's file is the project's: " + lib.errors());
        Files.setPosixFilePermissions(f, java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--"));
        assertTrue(lib.functions().containsKey("planted"), "a chmod reloads it: " + lib.errors());
        Files.setPosixFilePermissions(dir, java.nio.file.attribute.PosixFilePermissions.fromString("rwxrwxrwx"));
        assertFalse(lib.functions().containsKey("planted"), "the folder counts too");
        assertTrue(
                lib.errors().get("~/.jharness/functions/planted.js").contains("others can write"),
                lib.errors().toString());
    }

    /**
     * Spec 179 (D-215): group write stays allowed, for shared-group setups; a file root owns loads too. Another owner doesn't.
     */
    @Test
    void groupWritableUserFunctionsLoad() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Path dir = FunctionLibrary.userFolder(home);
        write(dir.resolve("shared.js"), "// Shared\nfunction shared() { return 1; }\n");
        Files.setPosixFilePermissions(
                dir.resolve("shared.js"), java.nio.file.attribute.PosixFilePermissions.fromString("rw-rw-r--"));
        Files.setPosixFilePermissions(dir, java.nio.file.attribute.PosixFilePermissions.fromString("rwxrwxr-x"));
        var lib = new FunctionLibrary(home, ws, true, new dev.jharness.security.DenyList(List.of()));
        assertTrue(lib.functions().containsKey("shared"), lib.errors().toString());
    }
}
