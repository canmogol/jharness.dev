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
import java.util.Locale;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 079: api.stat, api.moveFile, and one request object for each file method. */
class FileCallsTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    ReplayProvider replay;
    final List<Operation> asked = new ArrayList<>();
    Prompter.Answer answer = Prompter.Answer.ONCE;

    private Session open(String settings, String... replies) throws Exception {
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
                        .trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private String resultOf(int request) {
        return replay.requests().get(request).messages().getLast().content();
    }

    /** AC-09: stat says whether a path exists, its type, size and time; a missing path is a result, a denied one an error. */
    @Test
    void stat() throws Exception {
        try (Session s = open(
                "{}",
                js(
                        "['a.txt', 'src', 'nope.txt'].map(p => { const x = JSON.parse(api.stat(p)); return p + ' ' + x.exists + ' ' + x.type + ' ' + x.bytes; }).join('\\n')"),
                js("const x = JSON.parse(api.stat({path: 'a.txt'}));\nx.modified.length > 10"),
                js("try { api.stat('.env') } catch (e) { e.message }"),
                "done")) {
            Files.writeString(ws.resolve("a.txt"), "abc");
            Files.createDirectories(ws.resolve("src"));
            Files.writeString(ws.resolve(".env"), "SECRET=1");
            s.loop().turn("go", d -> {});
            String r = resultOf(1);
            assertTrue(
                    r.contains("a.txt true file 3")
                            && r.contains("src true folder undefined")
                            && r.contains("nope.txt false null undefined"),
                    r);
            assertTrue(resultOf(2).contains("true"), resultOf(2));
            assertFalse(resultOf(3).contains("SECRET"), resultOf(3));
            assertTrue(
                    resultOf(3).toLowerCase(Locale.ROOT).contains("denied")
                            || resultOf(3).contains("deny"),
                    resultOf(3));
            assertTrue(asked.isEmpty(), "a read never asks");
        }
    }

    /** AC-09: a move is a write of both paths; the target must not exist; /undo brings both back; events say so. */
    @Test
    void moveFile() throws Exception {
        Path log;
        try (Session s = open(
                "{}",
                js("api.moveFile('a.txt', 'docs/b.txt')"),
                js(
                        "const out = [];\nfor (const [f, t] of [['docs/b.txt', 'c.txt'], ['docs', 'd'], ['nope.txt', 'x.txt'], ['c.txt', 'c.txt'],"
                                + " ['c.txt', '.jharness/x.txt'], ['c.txt', '../out.txt']]) {\n"
                                + "  try { api.moveFile(f, t); out.push('moved'); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                js("api.moveFile({from: 'c.txt', to: 'e.txt'})"),
                "done")) {
            Files.writeString(ws.resolve("a.txt"), "hello\n");
            Files.writeString(ws.resolve("c.txt"), "see\n");
            s.loop().turn("go", d -> {});
            log = s.logPath();
            assertTrue(
                    resultOf(1).contains("\"from\":\"a.txt\"") && resultOf(1).contains("\"to\":\"docs/b.txt\""),
                    resultOf(1));
            assertEquals("hello\n", Files.readString(ws.resolve("docs/b.txt")));
            assertFalse(Files.exists(ws.resolve("a.txt")));
            Operation q = asked.getFirst();
            assertEquals(Operation.Kind.WRITE, q.kind());
            assertEquals("move a.txt to docs/b.txt (6 bytes)", q.summary());
            String bad = resultOf(2);
            assertFalse(bad.contains("moved"), bad);
            assertTrue(bad.contains("c.txt already exists") || bad.contains("already exists"), bad);
            assertTrue(
                    bad.contains("is a folder")
                            && bad.contains("no such file: nope.txt")
                            && bad.contains("the same file")
                            && bad.contains("JHarness project configuration")
                            && bad.contains("outside"),
                    bad);
            assertTrue(Files.exists(ws.resolve("e.txt")), "the object form works");
            assertEquals(
                    2,
                    asked.size(),
                    "bad requests never ask: "
                            + asked.stream().map(Operation::summary).toList());
            var u = s.loop().undo(false);
            assertTrue(
                    Files.exists(ws.resolve("a.txt")) && Files.exists(ws.resolve("c.txt")),
                    "undo brought the sources back: " + u.message());
            assertFalse(
                    Files.exists(ws.resolve("docs/b.txt")) || Files.exists(ws.resolve("e.txt")),
                    "and removed the targets");
        }
        var changed = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("file.changed"))
                .toList();
        assertTrue(
                changed.stream()
                        .anyMatch(e -> e.get("path").asText().equals("a.txt")
                                && e.path("movedTo").asText().equals("docs/b.txt")),
                changed.toString());
        assertTrue(
                changed.stream()
                        .anyMatch(e -> e.get("path").asText().equals("docs/b.txt")
                                && e.get("diff").asText().contains("+hello")),
                changed.toString());
    }

    /** AC-09: accept-edits allows a move; an "always" for a move saves no rule, so the next move still asks. */
    @Test
    void movesAndSavedRules() throws Exception {
        try (Session s =
                open("{\"permissions\":{\"mode\":\"accept-edits\"}}", js("api.moveFile('a.txt', 'b.txt')"), "done")) {
            Files.writeString(ws.resolve("a.txt"), "a");
            s.loop().turn("go", d -> {});
            assertTrue(asked.isEmpty());
            assertTrue(Files.exists(ws.resolve("b.txt")));
        }
        answer = Prompter.Answer.ALWAYS;
        try (Session s =
                open("{}", js("api.moveFile('b.txt', 'c.txt')"), js("api.moveFile('c.txt', 'b.txt')"), "done")) {
            s.loop().turn("go", d -> {});
            assertEquals(
                    2,
                    asked.size(),
                    "no rule was saved for a move: "
                            + asked.stream().map(Operation::summary).toList());
            assertTrue(Files.exists(ws.resolve("b.txt")));
        }
    }

    /** AC-10: each file method takes one request object too; a field it doesn't know is an error. */
    @Test
    void requestObjects() throws Exception {
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"accept-edits\"}}",
                js(
                        "api.writeFile({path: 'a.txt', content: 'one\\ntwo\\n'});\napi.editFile({path: 'a.txt', oldText: 'two', newText: 'TWO'});\n"
                                + "[api.readFile({path: 'a.txt', fromLine: 2, lines: 1}), JSON.parse(api.readBytes({path: 'a.txt', encoding: 'hex', length: 2})).content].join(' ')"),
                js("api.deleteFile({path: 'a.txt'});\nJSON.parse(api.stat({path: 'a.txt'})).exists"),
                js("try { api.writeFile({path: 'b.txt', content: 'x', mode: 'append'}) } catch (e) { e.message }"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(resultOf(1).contains("TWO") && resultOf(1).contains("6f6e"), resultOf(1));
            assertTrue(resultOf(2).contains("false"), resultOf(2));
            assertTrue(resultOf(3).contains("unknown field \"mode\"; expected path, content"), resultOf(3));
            assertFalse(Files.exists(ws.resolve("b.txt")));
        }
    }

    /** Spec 090: options after a request object are merged, never dropped; other request objects take nothing more. */
    @Test
    void nothingAfterARequestObjectIsDropped() throws Exception {
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"accept-edits\"}}",
                js(
                        "api.writeFile('a.txt', 'one\\ntwo\\n');\n"
                                + "[JSON.parse(api.readBytes({path: 'a.txt'}, {encoding: 'hex', length: 2})).content, api.readFile({path: 'a.txt'}, {fromLine: 2, lines: 1})].join(' ')"),
                js("const r = [];\n"
                        + "for (const f of [() => api.readBytes({path: 'a.txt', length: 1}, {length: 2}), () => api.readBytes({path: 'a.txt'}, {path: 'b.txt'}),\n"
                        + "    () => api.readFile({path: 'a.txt'}, 'fromLine'), () => api.writeFile({path: 'a.txt', content: 'x'}, 'y'),\n"
                        + "    () => api.editFile({path: 'a.txt', oldText: 'one', newText: 'ONE'}, 'two'), () => api.moveFile({from: 'a.txt', to: 'c.txt'}, 'd.txt')]) {\n"
                        + "  try { r.push(f()); } catch (e) { r.push(e.message); }\n}\nr.join('\\n')"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(resultOf(1).contains("6f6e two"), "the options counted: " + resultOf(1));
            String r = resultOf(2);
            assertTrue(
                    r.contains("readBytes: \"length\" is given twice")
                            && r.contains("readBytes: \"path\" is given twice")
                            && r.contains("readFile: the second argument must be an options object")
                            && r.contains("writeFile takes its request object alone")
                            && r.contains("editFile takes its request object alone")
                            && r.contains("moveFile takes its request object alone"),
                    r);
            assertEquals("one\ntwo\n", Files.readString(ws.resolve("a.txt")), "nothing changed");
            assertFalse(Files.exists(ws.resolve("c.txt")));
        }
    }
}
