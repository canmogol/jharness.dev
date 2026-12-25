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
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 122: skills, instructions the agent reads when a task matches, with helpers and files of their own. */
class SkillsTest {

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

    private static String skill(String name, String description, String body) {
        return "---\nname: " + name + "\ndescription: " + description + "\n---\n" + body + "\n";
    }

    /** AC-01, AC-02: what loads, what doesn't and why; a project skill hides a user one; an untrusted project's don't load. */
    @Test
    void loading() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Path user = home.resolve(".jharness/skills");
        Path project = ws.resolve(".jharness/skills");
        write(user.resolve("deploy/SKILL.md"), skill("deploy", "user deploy steps", "Run the user's steps."));
        write(project.resolve("deploy/SKILL.md"), skill("deploy", "project deploy steps", "Run the project's steps."));
        write(user.resolve("nodesc/SKILL.md"), "---\nname: nodesc\n---\nBody.\n");
        write(user.resolve("nofront/SKILL.md"), "Just text.\n");
        write(user.resolve("other/SKILL.md"), skill("different", "d", "Body."));
        write(user.resolve("empty/SKILL.md"), skill("empty", "d", ""));
        write(user.resolve("big/SKILL.md"), skill("big", "d", "x".repeat(70_000)));
        write(user.resolve("Upper/SKILL.md"), skill("Upper", "d", "Body."));
        write(user.resolve("nomd/notes.md"), "no SKILL.md\n");
        write(tmp.resolve("elsewhere/SKILL.md"), skill("linked", "d", "Body."));
        Files.createSymbolicLink(user.resolve("linked"), tmp.resolve("elsewhere"));
        write(user.resolve("linkmd/real.md"), skill("linkmd", "d", "Body."));
        Files.createSymbolicLink(user.resolve("linkmd/SKILL.md"), user.resolve("linkmd/real.md"));

        var lib = new SkillLibrary(home, ws, true, new dev.jharness.security.DenyList(List.of()), null, null);
        assertEquals(
                List.of("deploy"),
                List.copyOf(lib.skills().keySet()),
                lib.errors().toString());
        assertEquals("project", lib.skills().get("deploy").scope());
        assertEquals("project deploy steps", lib.skills().get("deploy").description());
        var e = lib.errors();
        assertTrue(e.get("~/.jharness/skills/nodesc/").contains("\"description\""), e.toString());
        assertTrue(e.get("~/.jharness/skills/nofront/").contains("front matter"), e.toString());
        assertTrue(e.get("~/.jharness/skills/other/").contains("must match"), e.toString());
        assertTrue(e.get("~/.jharness/skills/empty/").contains("no instructions"), e.toString());
        assertTrue(e.get("~/.jharness/skills/big/").contains("larger than 64 KB"), e.toString());
        assertTrue(e.get("~/.jharness/skills/Upper/").contains("lower-case"), e.toString());
        assertTrue(e.get("~/.jharness/skills/nomd/").contains("no SKILL.md"), e.toString());
        assertTrue(e.get("~/.jharness/skills/linked/").contains("link"), e.toString());
        assertTrue(e.get("~/.jharness/skills/linkmd/").contains("not a link"), e.toString());

        var untrusted = new SkillLibrary(home, ws, false, new dev.jharness.security.DenyList(List.of()), null, null);
        assertEquals("user", untrusted.skills().get("deploy").scope(), "an untrusted project's skills don't load");
        assertEquals(List.of("deploy"), SkillLibrary.projectSkills(home, ws), "the trust question lists them");
        assertEquals(List.of("deploy"), Session.projectSkills(home, ws));

        for (int i = 0; i < SkillLibrary.MAX_SKILLS + 2; i++) {
            write(
                    user.resolve(String.format("s%03d/SKILL.md", i)),
                    skill(String.format("s%03d", i), "number " + i, "Body."));
        }
        var many = new SkillLibrary(home, ws, true, new dev.jharness.security.DenyList(List.of()), null, null);
        assertEquals(SkillLibrary.MAX_SKILLS, many.skills().size());
        assertTrue(
                many.errors().values().stream().anyMatch(x -> x.contains("more than 100 skills")),
                many.errors().toString());
    }

    /** AC-03: the prompt lists names and descriptions only, at most 20, each cut at 120 characters; past that it says where the rest are. */
    @Test
    void thePromptListsACappedIndex() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        assertEquals(
                "",
                new SkillLibrary(home, ws, true, new dev.jharness.security.DenyList(List.of()), null, null).prompt(),
                "no section without skills");
        Path user = home.resolve(".jharness/skills");
        for (int i = 0; i < 25; i++) {
            write(
                    user.resolve(String.format("skill-%02d-%s/SKILL.md", i, "x".repeat(28))),
                    skill(String.format("skill-%02d-%s", i, "x".repeat(28)), "d".repeat(200), "SECRET BODY " + i));
        }
        String p = new SkillLibrary(home, ws, true, new dev.jharness.security.DenyList(List.of()), null, null).prompt();
        assertTrue(p.startsWith("\n# Your skills\n"), p);
        assertTrue(p.contains("- skill-00-" + "x".repeat(28) + ": " + "d".repeat(120) + "…\n"), p);
        assertTrue(p.contains("- skill-19-"), p);
        assertFalse(p.contains("- skill-20-"), "at most 20 listed");
        assertTrue(p.contains("- … 5 more: api.skills() lists them all."), p);
        assertFalse(p.contains("SECRET BODY"), "the body stays out of the prompt");
        assertTrue(p.contains("not permission"), "a skill approves nothing");
        // The whole section, at its largest, stays small next to the rest of the prompt.
        assertTrue(p.length() < 4_000, "the listing is capped: " + p.length());
        assertTrue(
                SystemPrompt.build("{}").length() + p.length() < 29_000,
                "the prompt stays within its budget with the largest listing");
    }

    /**
     * AC-04, AC-05, AC-06: api.skill returns the body and files and defines the helpers from the next block on; files are
     * read only inside the folder; every load is an event; /clear forgets the helpers.
     */
    @Test
    void loadingASkillAndItsFiles() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        Path dir = home.resolve(".jharness/skills/greet");
        write(dir.resolve("SKILL.md"), skill("greet", "greets people politely", "Greet with hello(name)."));
        write(dir.resolve("helpers.js"), "function hello(n) { return 'hello ' + n; }\n");
        write(dir.resolve("refs/style.md"), "Be warm.\n");
        write(dir.resolve(".hidden"), "no\n");
        write(dir.resolve("big.txt"), "y".repeat((1 << 20) + 1));
        Files.write(dir.resolve("bin.dat"), new byte[] {(byte) 0xff, (byte) 0xfe, 0});
        write(tmp.resolve("secret.txt"), "TOP SECRET\n");
        Files.createSymbolicLink(dir.resolve("leak.md"), tmp.resolve("secret.txt"));
        Files.createSymbolicLink(dir.resolve("out"), tmp);
        Path log;
        try (Session s = open(
                "{}",
                true,
                js("typeof hello"),
                js(
                        "const k = JSON.parse(api.skill('greet'));\n[k.name, k.scope, k.body, k.files.join(','), k.helpers, typeof hello].join(' | ')"),
                js(
                        "hello('Ada') + ' | ' + JSON.parse(api.skill('greet', {file: 'refs/style.md'})).text + ' | ' + JSON.parse(api.skill({name: 'greet', file: 'refs/style.md'})).file"),
                js(
                        "const out = [];\nfor (const f of ['../../secret.txt', '/etc/passwd', 'leak.md', 'out/secret.txt', '.hidden', 'refs/../SKILL.md', 'big.txt', 'bin.dat', 'nope.md', '']) {\n"
                                + "  try { api.skill('greet', {file: f}); out.push(f + ': read'); } catch (e) { out.push(f + ': ' + e.message); }\n}\nout.join('\\n')"),
                js(
                        "const out = [];\nfor (const n of ['nope', '']) { try { api.skill(n); } catch (e) { out.push(e.message); } }\n"
                                + "try { api.skill('greet', {path: 'x'}) } catch (e) { out.push(e.message); }\nout.join('\\n')"),
                js("JSON.parse(api.skills()).skills.map(k => k.name + ' ' + k.helpers).join(',')"),
                "done",
                js("typeof hello"),
                "done")) {
            s.loop().turn("go", d -> {});
            log = s.logPath();
            assertTrue(resultOf(1).contains("undefined"), "no helpers before the skill is loaded: " + resultOf(1));
            assertTrue(
                    resultOf(2)
                            .contains(
                                    "greet | user | Greet with hello(name). | SKILL.md,big.txt,bin.dat,helpers.js,refs/style.md | true | undefined"),
                    "the body, the files without links or hidden ones, the helpers from the next block: "
                            + resultOf(2));
            assertTrue(resultOf(3).contains("hello Ada | Be warm.\n | refs/style.md"), resultOf(3));
            String bad = resultOf(4);
            assertFalse(bad.contains(": read"), bad);
            assertFalse(bad.contains("TOP SECRET"), bad);
            for (String f : List.of(
                    "../../secret.txt",
                    "/etc/passwd",
                    "leak.md",
                    "out/secret.txt",
                    ".hidden",
                    "refs/../SKILL.md",
                    "big.txt",
                    "bin.dat",
                    "nope.md")) {
                assertTrue(bad.contains(f + ": "), f + " is refused: " + bad);
            }
            assertTrue(
                    bad.contains("leak.md: leak.md is a link")
                            && bad.contains("out/secret.txt: out/secret.txt is a link"),
                    bad);
            assertTrue(
                    bad.contains("1048577 bytes") && bad.contains("not UTF-8") && bad.contains("has no file nope.md"),
                    bad);
            assertTrue(
                    resultOf(5).contains("there is no skill nope (skills: greet)")
                            && resultOf(5).contains("needs a skill's name")
                            && resultOf(5).contains("unknown field \"path\""),
                    resultOf(5));
            assertTrue(resultOf(6).contains("greet true"), resultOf(6));
            assertTrue(
                    replay.requests().getFirst().system().contains("- greet: greets people politely"),
                    "the prompt lists it");
            assertTrue(asked.isEmpty(), "reading a skill is a read: " + asked);
            s.clear();
            s.loop().turn("again", d -> {});
            assertTrue(resultOf(8).contains("undefined"), "/clear forgets the helpers: " + resultOf(8));
        }
        var loads = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("skill.loaded"))
                .toList();
        assertEquals(3, loads.size(), "failed reads emit nothing: " + loads);
        assertEquals("greet", loads.getFirst().get("name").asText());
        assertEquals("user", loads.getFirst().get("scope").asText());
        assertTrue(loads.getFirst().get("helpers").asBoolean());
        assertEquals("refs/style.md", loads.get(1).get("file").asText());
        assertEquals("main", loads.getFirst().get("agent").asText());
        assertTrue(
                SessionLog.read(log).stream()
                        .anyMatch(e -> e.get("type").asText().equals("api.call")
                                && e.path("api").asText().equals("skill")
                                && e.path("summary").asText().equals("read the skill greet")),
                "the call is recorded like any other");
    }

    /** AC-04: helpers that fail are named in the output and the block still runs; an untrusted project's skills don't load. */
    @Test
    void brokenHelpersAndTrust() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        write(home.resolve(".jharness/skills/bad/SKILL.md"), skill("bad", "has broken helpers", "Body."));
        write(home.resolve(".jharness/skills/bad/helpers.js"), "throw new Error('boom');\n");
        write(ws.resolve(".jharness/skills/proj/SKILL.md"), skill("proj", "a project skill", "Body."));
        try (Session s = open(
                "{}",
                false,
                js("JSON.parse(api.skill('bad')).helpers"),
                js("1 + 1"),
                js("try { api.skill('proj') } catch (e) { e.message }"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(
                    resultOf(2).contains("the skill bad's helpers.js failed")
                            && resultOf(2).contains("boom")
                            && resultOf(2).contains("2"),
                    resultOf(2));
            assertTrue(resultOf(3).contains("there is no skill proj"), "untrusted: " + resultOf(3));
            assertFalse(replay.requests().getFirst().system().contains("- proj:"), "nor in the prompt");
        }
    }

    /** AC-08, AC-06: saveSkill always asks as config, even in auto mode and after "always"; shows the whole skill; no means no file. */
    @Test
    void savingAlwaysAsks() throws Exception {
        Path log;
        answer = Prompter.Answer.ALWAYS;
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"auto\"}}",
                true,
                js(
                        "api.saveSkill({name: 'notes', description: 'write release notes', body: '# Notes\\nList the changes.', helpers: 'function two() { return 2; }'})"),
                js(
                        "api.saveSkill({name: 'notes', description: 'write release notes, v2', body: 'List them.', scope: 'project'})"),
                js("JSON.parse(api.skill('notes')).helpers"),
                "done")) {
            write(ws.resolve(".jharness/skills/notes/template.md"), "kept\n");
            s.loop().turn("go", d -> {});
            log = s.logPath();
            assertEquals(2, asked.size(), "both saves ask, the second after \"always\": " + asked);
            Operation op = asked.getFirst();
            assertEquals(Operation.Kind.CONFIG, op.kind());
            assertEquals("save the skill notes (.jharness/skills/notes/)", op.summary());
            String text = op.detail().path("text").asText();
            assertTrue(
                    text.contains(
                                    "SKILL.md:\n---\nname: notes\ndescription: write release notes\n---\n# Notes\nList the changes.")
                            && text.contains("helpers.js:\nfunction two() { return 2; }"),
                    "the question shows it whole: " + text);
            assertEquals(
                    "replace the skill notes (.jharness/skills/notes/)",
                    asked.get(1).summary());
            assertTrue(
                    asked.get(1).detail().path("text").asText().contains("helpers.js: removed"),
                    asked.get(1).detail().toString());
            assertTrue(
                    resultOf(1).contains("\"change\":\"saved\"") && resultOf(2).contains("\"change\":\"replaced\""),
                    resultOf(2));
            assertEquals(
                    "---\nname: notes\ndescription: write release notes, v2\n---\nList them.\n",
                    Files.readString(ws.resolve(".jharness/skills/notes/SKILL.md")));
            assertFalse(Files.exists(ws.resolve(".jharness/skills/notes/helpers.js")), "a save is the whole skill");
            assertEquals(
                    "kept\n", Files.readString(ws.resolve(".jharness/skills/notes/template.md")), "other files stay");
            assertTrue(resultOf(3).contains("false"), resultOf(3));
        }
        var changes = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("skill.changed"))
                .toList();
        assertEquals(2, changes.size());
        assertEquals("notes", changes.getFirst().get("name").asText());
        assertEquals("project", changes.getFirst().get("scope").asText());
        assertEquals("replaced", changes.getLast().get("change").asText());

        // No means no file; a user save goes to ~/.jharness/skills/.
        asked.clear();
        answer = Prompter.Answer.DENY;
        try (Session s = open(
                "{}", true, js("api.saveSkill({name: 'mine', description: 'd', body: 'b', scope: 'user'})"), "done")) {
            s.loop().turn("go", d -> {});
            assertEquals(
                    "save the skill mine (~/.jharness/skills/mine/)",
                    asked.getFirst().summary());
            assertTrue(resultOf(1).contains("denied"), resultOf(1));
            assertFalse(Files.exists(home.resolve(".jharness/skills/mine")));
        }
    }

    /** AC-08: bad requests never ask; an untrusted project can't save project skills; plan mode refuses; file calls can't write them. */
    @Test
    void refusedSaves() throws Exception {
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"auto\"}}",
                true,
                js(
                        "const out = [];\nfor (const q of [{name: 'Bad', description: 'd', body: 'b'},\n"
                                + " {name: 'x', description: 'two\\nlines', body: 'b'},\n"
                                + " {name: 'x', description: '', body: 'b'},\n"
                                + " {name: 'x', description: 'd', body: '  '},\n"
                                + " {name: 'x', description: 'd', body: 'b', scope: 'team'},\n"
                                + " {name: 'x', description: 'd', body: 'b', extra: 1},\n"
                                + " {name: 'x', description: 'd', body: 'b'.repeat(70000)},\n"
                                + " {name: 'x', description: 'd', body: 'b', helpers: 'x'.repeat(40000)}]) {\n"
                                + "  try { api.saveSkill(q); out.push('saved'); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                js("try { api.writeFile('.jharness/skills/x/SKILL.md', 'x') } catch (e) { e.message }"),
                "done")) {
            s.loop().turn("go", d -> {});
            String bad = resultOf(1);
            assertFalse(bad.contains("saved"), bad);
            assertTrue(
                    bad.contains("lower-case letters")
                            && bad.contains("one line of 1 to 200")
                            && bad.contains("\"body\" holds")
                            && bad.contains("project or user")
                            && bad.contains("unknown field \"extra\"")
                            && bad.contains("larger than 64 KB")
                            && bad.contains("larger than 32 KB"),
                    bad);
            assertTrue(resultOf(2).contains("use api.saveSkill"), resultOf(2));
            assertTrue(asked.isEmpty(), "nothing asked for bad requests: " + asked);
        }
        try (Session s = open(
                "{}",
                false,
                js("try { api.saveSkill({name: 'a', description: 'd', body: 'b'}) } catch (e) { e.message }"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(resultOf(1).contains("isn't trusted"), resultOf(1));
            assertTrue(asked.isEmpty());
        }
        try (Session s = open(
                "{}",
                true,
                js("try { api.saveSkill({name: 'b', description: 'd', body: 'b'}) } catch (e) { e.message }"),
                "done")) {
            s.togglePlanMode();
            asked.clear();
            s.loop().turn("plan", d -> {});
            assertTrue(resultOf(1).contains("plan mode"), resultOf(1));
            assertTrue(asked.isEmpty(), "plan mode refuses without asking");
            assertFalse(Files.exists(ws.resolve(".jharness/skills/b")));
        }
    }

    /** AC-07: /s-NAME ARGS is a prompt that names the skill and passes the arguments; an unknown one fails. */
    @Test
    void invoking() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        write(home.resolve(".jharness/skills/review/SKILL.md"), skill("review", "review a change", "Look for bugs."));
        try (Session s = open("{}", true, "done")) {
            assertEquals(
                    "Use the skill \"review\": call api.skill(\"review\") and follow it.",
                    s.skills().invoke("review", ""));
            assertEquals(
                    "Use the skill \"review\": call api.skill(\"review\") and follow it.\n\nsrc/Main.java only",
                    s.skills().invoke("review", " src/Main.java only "));
            assertThrows(IllegalArgumentException.class, () -> s.skills().invoke("nope", ""));
            var x = s.extensions("skills");
            assertEquals(List.of(List.of("/s-review", "review a change", "~/.jharness/skills/review/")), x.rows());
            assertEquals(List.of("review"), s.extensionNames("skills"));
            var d = s.extension("skills", "/s-review");
            assertEquals("SKILL.md", d.files().getFirst().name());
            assertTrue(d.files().getFirst().text().contains("Look for bugs."));
        }
    }

    /** AC-04: a subagent's prompt lists the skills, and the helpers it loads are its own. */
    @Test
    void subagentsLoadTheirOwn() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        write(home.resolve(".jharness/skills/greet/SKILL.md"), skill("greet", "greets people", "Use hi(n)."));
        write(home.resolve(".jharness/skills/greet/helpers.js"), "function hi(n) { return 'hi ' + n; }\n");
        try (Session s = open(
                "{}",
                true,
                js("JSON.parse(api.spawnAgent({task: 'greet Bo'})).reply"),
                js("JSON.parse(api.skill('greet')).helpers"),
                js("hi('Bo')"),
                "said hi Bo",
                js("typeof hi"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(replay.requests().get(1).system().contains("- greet: greets people"), "the subagent's prompt");
            assertTrue(resultOf(3).contains("hi Bo"), resultOf(3));
            assertTrue(resultOf(5).contains("undefined"), "the main agent didn't load it: " + resultOf(5));
        }
    }

    /** AC-11: the example skill loads, and its helpers and template work in a git project. */
    @Test
    void theExampleWorks() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        Path src = Path.of("..", "examples", ".jharness", "skills", "release-notes");
        for (String f : List.of("SKILL.md", "helpers.js", "template.md")) {
            write(home.resolve(".jharness/skills/release-notes/" + f), Files.readString(src.resolve(f)));
        }
        try (Session s = open(
                "{}",
                true,
                js("JSON.parse(api.skill('release-notes')).files.join(',')"),
                js(
                        "commitsSince('v1').map(c => c.subject).join(',') + ' | ' + JSON.parse(api.skill('release-notes', {file: 'template.md'})).text.split('\\n')[0]"),
                "done")) {
            for (String[] c : new String[][] {
                {"init", "-q"}, {"config", "user.email", "t@example.com"}, {"config", "user.name", "T"}
            }) {
                git(c);
            }
            write(ws.resolve("a.txt"), "a\n");
            git("add", ".");
            git("commit", "-q", "-m", "First");
            git("tag", "v1");
            write(ws.resolve("b.txt"), "b\n");
            git("add", ".");
            git("commit", "-q", "-m", "Add b");
            s.loop().turn("go", d -> {});
            assertTrue(s.skills().errors().isEmpty(), s.skills().errors().toString());
            assertTrue(resultOf(1).contains("SKILL.md,helpers.js,template.md"), resultOf(1));
            assertTrue(resultOf(2).contains("Add b | ## Added"), resultOf(2));
        }
    }

    private void git(String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of("git", "-C", ws.toString()));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
        assertTrue(p.waitFor(30, TimeUnit.SECONDS));
        assertEquals(
                0,
                p.exitValue(),
                new String(p.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
    }

    /** Spec 177 AC-05, F-03: a user skill whose files or folders others can write isn't loaded; fixed, it loads again. */
    @Test
    void aUserSkillOthersCanWriteIsRefused() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Path skills = home.resolve(".jharness/skills");
        for (String n : List.of("md", "helpers", "folder", "fine")) {
            write(skills.resolve(n + "/SKILL.md"), "---\ndescription: Use for " + n + "\n---\nDo " + n + ".\n");
        }
        write(skills.resolve("helpers/helpers.js"), "function h() { return 1; }\n");
        var rw = java.nio.file.attribute.PosixFilePermissions.fromString("rw-rw-rw-");
        Files.setPosixFilePermissions(skills.resolve("md/SKILL.md"), rw);
        Files.setPosixFilePermissions(skills.resolve("helpers/helpers.js"), rw);
        Files.setPosixFilePermissions(
                skills.resolve("folder"), java.nio.file.attribute.PosixFilePermissions.fromString("rwxrwxrwx"));
        var lib = new SkillLibrary(home, ws, true, new dev.jharness.security.DenyList(List.of()), null, null);
        assertEquals(
                java.util.Set.of("fine"), lib.skills().keySet(), lib.errors().toString());
        for (String n : List.of("md", "helpers", "folder")) {
            assertTrue(
                    lib.errors()
                            .get("~/.jharness/skills/" + n + "/")
                            .contains("others can write it or its folder; run chmod o-w on them"),
                    n + ": " + lib.errors());
        }
        Files.setPosixFilePermissions(
                skills.resolve("md/SKILL.md"), java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--"));
        assertTrue(lib.skills().containsKey("md"), "a chmod reloads it: " + lib.errors());
        Files.setPosixFilePermissions(skills, java.nio.file.attribute.PosixFilePermissions.fromString("rwxrwxrwx"));
        assertTrue(lib.skills().isEmpty(), "the skills folder counts too: " + lib.skills());
    }

    /** Spec 179 (D-215): group write stays allowed for a user skill's files and folders, for shared-group setups. */
    @Test
    void groupWritableUserSkillsLoad() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Path skills = home.resolve(".jharness/skills");
        write(skills.resolve("shared/SKILL.md"), "---\ndescription: Use for shared\n---\nDo shared.\n");
        write(skills.resolve("shared/helpers.js"), "function h() { return 1; }\n");
        var rw = java.nio.file.attribute.PosixFilePermissions.fromString("rw-rw-r--");
        var rwx = java.nio.file.attribute.PosixFilePermissions.fromString("rwxrwxr-x");
        Files.setPosixFilePermissions(skills.resolve("shared/SKILL.md"), rw);
        Files.setPosixFilePermissions(skills.resolve("shared/helpers.js"), rw);
        Files.setPosixFilePermissions(skills.resolve("shared"), rwx);
        Files.setPosixFilePermissions(skills, rwx);
        var lib = new SkillLibrary(home, ws, true, new dev.jharness.security.DenyList(List.of()), null, null);
        assertEquals(
                java.util.Set.of("shared"), lib.skills().keySet(), lib.errors().toString());
    }
}
