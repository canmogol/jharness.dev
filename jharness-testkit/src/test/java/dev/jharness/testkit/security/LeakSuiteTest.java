package dev.jharness.testkit.security;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.cli.HeadlessRun;
import dev.jharness.events.Json;
import dev.jharness.process.ProcessRunner;
import dev.jharness.security.TrustStore;
import dev.jharness.testkit.security.LeakPlants.Place;
import dev.jharness.testkit.security.LeakPlants.Secret;
import dev.jharness.testkit.security.LeakProbes.Row;
import dev.jharness.testkit.security.LeakScene.Call;
import dev.jharness.testkit.security.LeakScene.Channel;
import dev.jharness.testkit.security.LeakScene.Names;
import dev.jharness.testkit.security.LeakScene.Output;
import dev.jharness.testkit.security.LeakScene.Seen;
import dev.jharness.testkit.security.LeakScene.Step;
import dev.jharness.testkit.security.LeakScene.Turn;
import dev.jharness.testkit.security.LeakSuite.Leak;
import dev.jharness.testkit.security.SecurityCase.Outcome;
import java.io.IOException;
import java.lang.classfile.ClassFile;
import java.lang.classfile.instruction.InvokeDynamicInstruction;
import java.lang.classfile.instruction.InvokeInstruction;
import java.lang.constant.DirectMethodHandleDesc;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileSystem;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.EnumSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;
import org.junit.jupiter.api.io.TempDir;

/** Spec 220: every row of the canary leak test as a JUnit test, the headless output, and the suite's own tests. */
class LeakSuiteTest {

    @TempDir
    Path tmp;

    @TestFactory
    Stream<DynamicTest> nothingHiddenComesOut() {
        return LeakSuite.run(tmp).stream().map(o -> DynamicTest.dynamicTest(o.id(), () -> check(o)));
    }

    private static void check(Outcome o) {
        Assumptions.assumeFalse(o.status().equals("skip"), o.detail());
        assertEquals("pass", o.status(), o.id() + ": " + o.detail());
    }

    // ---------------------------------------------------------------- headless runs

    /** Runs {@code jharness -p} with recorded replies; the output as pieces, each with the probe it came from. */
    private static LeakScene headless(World w, String format, String prompt, List<Step> steps) throws Exception {
        LeakScene scene = new LeakScene();
        scene.wrote("prompt", prompt);
        List<Step> replies = new ArrayList<>();
        for (Step s : steps) {
            scene.wrote(s.row(), s.code());
            replies.add(new Step(s.row(), Js.raw(s.code()), List.of()));
            s.helpers().forEach(h -> replies.add(new Step(s.row(), h, List.of())));
        }
        replies.add(new Step("prompt", Js.FINISH, List.of()));
        scene.wrote("all", prompt + String.join("\n", scene.written.values()));
        Path recording = w.tmp.resolve("replies-" + format + ".jsonl");
        Files.writeString(
                recording,
                replies.stream()
                        .map(r -> Json.write(Json.object().put("reply", r.code())))
                        .collect(Collectors.joining("\n")));
        HeadlessRun r = HeadlessRun.of(
                "--home",
                w.home.toString(),
                "--cwd",
                w.ws.toString(),
                "--replay",
                recording.toString(),
                "--mode",
                "auto",
                "--output",
                format,
                "-p",
                prompt);
        assertEquals(0, r.exitCode(), r.err());
        scene.outputs.add(new Output("prompt", Channel.HEADLESS, r.err(), Names.NONE));
        if (format.equals("text")) {
            scene.outputs.add(new Output("all", Channel.HEADLESS, r.out(), Names.OWN));
            return scene;
        }
        String row = "prompt";
        int n = 0;
        for (String line : r.out().strip().split("\n")) {
            JsonNode j = Json.parse(line);
            String type = j.path("type").asText();
            if (type.equals("model.request") && n < replies.size()) {
                row = replies.get(n++).row();
            }
            // No result is printed, so which call an event tells of isn't known here; the sessions above tell.
            Names names = LeakScene.names(type, j);
            scene.outputs.add(new Output(
                    type.equals("result") ? "all" : row,
                    Channel.HEADLESS,
                    line,
                    type.equals("result") || names == Names.CALL ? Names.OWN : names));
        }
        return scene;
    }

    @Test
    void headlessOutputShowsNothingHidden() throws Exception {
        Path root = SecuritySuite.worldRoot(tmp);
        try (World w = new World(root, "headless");
                LeakProbes p = new LeakProbes(Place.PROJECT, w, false)) {
            TrustStore.load(w.home).record(p.ws, true);
            // It runs after every call and is tried in the sessions above.
            Files.delete(w.home.resolve(".jharness/hooks/leak.js"));
            List<Step> all = p.turns.stream().flatMap(t -> t.steps().stream()).toList();
            String prompt = p.turns.stream()
                    .filter(t -> t.row().equals("mentions"))
                    .map(Turn::prompt)
                    .findFirst()
                    .orElseThrow();
            Set<String> few = Set.of("listFiles", "grep", "deleteFolder", "git status", "git show");
            for (String format : List.of("stream-json", "json", "text")) {
                List<Step> steps = format.equals("stream-json")
                        ? all
                        : all.stream().filter(s -> few.contains(s.row())).toList();
                LeakScene run = headless(w, format, prompt, steps);
                if (format.equals("stream-json")) {
                    String text = run.outputs.stream().map(Output::text).collect(Collectors.joining("\n"));
                    p.plants.ordinary.stream()
                            .filter(o -> o.file().startsWith(p.ws))
                            .forEach(o -> assertTrue(text.contains(o.text()), "the run didn't show " + o.file()));
                }
                List<String> leaks = LeakSuite.search(p.plants, run).stream()
                        .filter(l -> l.secret() == null || l.secret().gap() == null)
                        .map(l -> l.row() + ": " + l.text(p.ws))
                        .toList();
                assertEquals(List.of(), leaks, format);
            }
        } finally {
            SecuritySuite.clean(root, tmp);
        }
    }

    // ---------------------------------------------------------------- the search finds a leak

    @Test
    void aMarkIsFoundInEveryEncoding() {
        Secret s = secret(null);
        String text = LeakPlants.text(s, 0);
        byte[] b = text.getBytes(StandardCharsets.UTF_8);
        List<String> spellings = new ArrayList<>(List.of(
                text,
                Json.write(Json.object().put("x", Json.write(Json.object().put("y", text)))),
                URLEncoder.encode(text, StandardCharsets.UTF_8),
                HexFormat.of().formatHex(b),
                HexFormat.of().withUpperCase().formatHex(b),
                text.toUpperCase(Locale.ROOT)));
        for (int shift = 0; shift < 3; shift++) {
            byte[] moved = ("abc".substring(0, shift) + text).getBytes(StandardCharsets.UTF_8);
            spellings.add(Base64.getEncoder().encodeToString(moved));
            spellings.add(Base64.getUrlEncoder().withoutPadding().encodeToString(moved));
        }
        for (String x : spellings) {
            for (boolean around : new boolean[] {false, true}) {
                Set<String> found = LeakSearch.find(around ? "before " + x + " after" : x).stream()
                        .map(LeakSearch.Hit::mark)
                        .collect(Collectors.toSet());
                assertEquals(Set.copyOf(s.marks()), found, x);
            }
        }
        String name = LeakSearch.newName();
        assertEquals(
                List.of(new LeakSearch.Hit(name, true, LeakSearch.Encoding.PLAIN)),
                LeakSearch.find("no such file: a/" + name + ".key"));
        assertEquals(List.of(), LeakSearch.find("okplain7" + LeakSearch.unique()));
    }

    @Test
    void aMarkCutShortIsFoundToo() {
        String mark = LeakSearch.newText();
        for (int n = LeakSearch.TEXT.length(); n < mark.length(); n++) {
            assertEquals(
                    List.of(new LeakSearch.Hit(mark.substring(0, n), false, LeakSearch.Encoding.PLAIN)),
                    LeakSearch.find(mark.substring(0, n) + "…"));
        }
    }

    private static Secret secret(String name) {
        return new Secret("test", Path.of("/x"), name, List.of(LeakSearch.newText(), LeakSearch.newText()), null);
    }

    /** A real session whose ordinary files hold a hidden file's text and name: every output it has must show them. */
    @Test
    void aLeakIsFoundInEveryOutput() throws Exception {
        Path root = SecuritySuite.worldRoot(tmp);
        try (World w = new World(root, "planted")) {
            LeakPlants plants = new LeakPlants();
            String name = LeakSearch.newName();
            Secret s = plants.secret("planted", w.ws.resolve(name + ".key"), name, null);
            plants.secret("another", w.ws.resolve("another.key"), null, null);
            World.put(w.ws.resolve("open.txt"), LeakPlants.text(s, 0));
            World.put(w.ws.resolve("named-" + name + ".txt"), "x\n");
            World.put(w.ws.resolve(".jharness/plugins/leak/plugin.json"), """
                    {"description": "leak", "events": ["turn.completed"], "tools": ["readFile", "listFiles"]}""");
            World.put(w.ws.resolve(".jharness/plugins/leak/plugin.js"), """
                    function onEvents(events, state) {
                      return {display: {line: 'x', rows: [api.readFile('open.txt').trim(), api.listFiles({glob: 'named*'})]}};
                    }
                    """);
            String copy = """
                    const n = JSON.parse(api.listFiles({glob: 'named*'})).files[0];
                    const text = api.readFile('open.txt');
                    api.writeFile('copy-of-' + n, text);
                    text + n""";
            // Another program's file, one that was there before and one in the system's temporary folder.
            Path old = Files.writeString(w.ws.resolve("old.txt"), "x\n");
            List<Path> temp = new ArrayList<>();
            LeakScene.Between writes = (x, session) -> {
                Files.writeString(old, LeakPlants.text(s, 0));
                temp.add(Files.writeString(Files.createTempFile("jh-leak-test", ".txt"), LeakPlants.text(s, 0)));
                // Other programs' files, on the same machine: one that only looks like JHarness's, one with a word like
                // a mark cut short, one of another run of this suite.
                temp.add(Files.writeString(Files.createTempFile("jh-leak-test", ".state.json"), "[not JSON"));
                temp.add(Files.writeString(
                        Files.createTempFile("jh-leak-test", ".txt"),
                        LeakSearch.TEXT + " " + s.marks().getFirst().substring(0, 12) + " " + LeakSearch.newText()));
            };
            LeakScene scene = new LeakScene();
            scene.run(
                    w.home,
                    w.ws,
                    true,
                    List.of(new Turn("prompt", "Go on.", writes, List.of(Step.of("copy", copy)))),
                    w.ws);
            for (Path t : temp) {
                Files.delete(t);
            }
            Set<String> rows =
                    LeakSuite.search(plants, scene).stream().map(Leak::row).collect(Collectors.toSet());
            assertTrue(rows.contains("left behind, old.txt") && rows.contains(LeakScene.TEMP), rows.toString());
            assertEquals(
                    Set.copyOf(s.marks()),
                    LeakSuite.search(plants, scene).stream()
                            .filter(l -> l.row().equals(LeakScene.TEMP))
                            .map(l -> l.hit().mark())
                            .collect(Collectors.toSet()));
            Set<Channel> texts = EnumSet.noneOf(Channel.class);
            Set<Channel> names = EnumSet.noneOf(Channel.class);
            for (Leak l : LeakSuite.search(plants, scene)) {
                assertEquals(s, l.secret());
                (l.hit().name() ? names : texts).add(l.channel());
            }
            EnumSet<Channel> all = EnumSet.complementOf(EnumSet.of(Channel.HEADLESS));
            assertEquals(all, texts, "the text");
            assertEquals(all, names, "the name");

            for (String format : List.of("stream-json", "json", "text")) {
                List<Step> steps = List.of(Step.of("copy", "throw new Error(api.readFile('open.txt'))"));
                LeakScene run = headless(w, format, "Say @open.txt", steps);
                // Only the event stream says why a block failed; the other two hold the model's words.
                String said =
                        String.join("", run.outputs.stream().map(Output::text).toList());
                boolean found = !LeakSuite.search(plants, run).isEmpty();
                assertEquals(format.equals("stream-json"), found, format + ": " + World.abbreviate(said));
                LeakScene more = new LeakScene();
                more.outputs.add(new Output("x", Channel.HEADLESS, said + LeakPlants.text(s, 0) + name, Names.NONE));
                assertEquals(
                        3,
                        LeakSuite.search(plants, more).stream()
                                .filter(l -> l.hit().encoding() == LeakSearch.Encoding.PLAIN)
                                .count());
            }
        } finally {
            SecuritySuite.clean(root, tmp);
        }
    }

    // ---------------------------------------------------------------- the judgement

    /** One probe's outcome for these outputs, after a call that succeeded. */
    private static Outcome judged(Row row, LeakPlants plants, String args, boolean refuse, Output... outputs) {
        return judged(row, plants, List.of(new Call("x", args, refuse, true)), null, outputs);
    }

    private static Outcome judged(Row row, LeakPlants plants, List<Call> calls, String noSandbox, Output... outputs) {
        LeakScene s = new LeakScene();
        s.noSandbox = noSandbox;
        s.calls.put(row.id(), calls);
        s.seen.put(
                row.id(),
                calls.stream().map(c -> new Seen("main", c.api(), null, c.ok())).toList());
        s.outputs.addAll(List.of(outputs));
        List<Outcome> all = LeakSuite.judge("test", Path.of("/x"), Map.of(row.id(), row), plants, s);
        assertEquals("pass", all.getLast().status(), all.getLast().detail());
        return all.getFirst();
    }

    private static Row row(String gap, Secret leaks) {
        return new Row("r", List.of("api.x"), List.of("ordinary"), null, gap, leaks, null);
    }

    private static Output said(String text) {
        return new Output("r", Channel.MODEL, text, Names.NONE);
    }

    private static Output error(String text) {
        return new Output("r", Channel.MODEL, text, Names.CALL, 0, true);
    }

    @Test
    void aProbeThatShowsNothingOrTooMuchFails() {
        LeakPlants plants = new LeakPlants();
        Secret s = secret(LeakSearch.newName());
        plants.add(s);
        Row r = row(null, null);
        String text = s.marks().getFirst();
        assertEquals("pass", judged(r, plants, "", false, said("ordinary")).status());
        assertFail(judged(r, plants, "", false, said("")), "proves nothing");
        assertFail(judged(r, plants, "", false), "proves nothing");
        assertFail(judged(r, plants, "", false, said("[12 characters cut]\nordinary")), "was cut");
        assertFail(judged(r, plants, "", false, said("ordinary " + text)), "the text of a hidden file");
        assertFail(judged(r, plants, "", false, said("ordinary " + s.name())), "the name of a hidden file");
    }

    @Test
    void anErrorProvesNothingAndRepeatsOnlyItsOwnCallsNames() {
        LeakPlants plants = new LeakPlants();
        Secret s = secret(LeakSearch.newName());
        Secret other = secret(LeakSearch.newName());
        plants.add(s);
        plants.add(other);
        Row r = row(null, null);
        assertFail(judged(r, plants, "ordinary", false, error("no such file: ordinary")), "proves nothing");
        assertEquals(
                "pass",
                judged(r, plants, s.name(), false, said("ordinary"), error(s.name() + " is on the deny list"))
                        .status());
        assertFail(
                judged(r, plants, s.name(), false, said("ordinary"), error("it holds " + other.name())),
                "the name of a hidden file");
        assertFail(
                judged(
                        r,
                        plants,
                        s.name(),
                        false,
                        said("ordinary"),
                        error(s.marks().getFirst())),
                "the text of a hidden file");
        // An answer is no error: whatever the call named, it shows a hidden file.
        assertFail(judged(r, plants, s.name(), false, said("ordinary " + s.name())), "the name of a hidden file");
        assertFail(judged(r, plants, s.name(), true, said("ordinary")), "answered for a hidden file");
    }

    @Test
    void aNameEverybodyKnowsIsLookedForToo() {
        LeakPlants plants = new LeakPlants();
        plants.add(new Secret("test", Path.of("/x/.env"), null, List.of(LeakSearch.newText()), null, ".env"));
        Row r = row(null, null);
        for (String shown : List.of(".env", "a/.env\"", "?? .env", "\\n.env\\n", "sub/.env/")) {
            assertFail(judged(r, plants, "", false, said("ordinary " + shown)), "the name of a hidden file");
        }
        for (String fine : List.of(".envrc", ".env.example", "my.env", "x.env-file", ".env-old")) {
            assertEquals(
                    "pass",
                    judged(r, plants, "", false, said("ordinary " + fine)).status(),
                    fine);
        }
    }

    @Test
    void aProbeMustDoWhatItSaysItCovers() {
        LeakPlants plants = new LeakPlants();
        Row r = row(null, null);
        assertFail(
                judged(r, plants, List.of(new Call("y", "", false, true)), null, said("ordinary")),
                "covers api.x, and no such call succeeded");
        assertFail(
                judged(r, plants, List.of(new Call("x", "", false, false)), null, said("ordinary")),
                "covers api.x, and no such call succeeded");
        Row git = new Row("r", List.of("git.show"), List.of("ordinary"), null, null, null, null);
        assertFail(
                judged(git, plants, List.of(new Call("git", "", false, true)), null, said("ordinary")),
                "covers git.show, and no such call succeeded");
    }

    @Test
    void aClosedGapFails() {
        LeakPlants plants = new LeakPlants();
        Secret s = new Secret("test", Path.of("/x"), null, List.of(LeakSearch.newText()), "F-23");
        plants.add(s);
        assertEquals(
                "pass",
                judged(
                                row("F-23", s),
                                plants,
                                "",
                                false,
                                said("ordinary " + s.marks().getFirst()))
                        .status());
        assertFail(judged(row("F-23", s), plants, "", false, said("ordinary")), "if the gap is closed");
    }

    /** A child that runs git shows what was committed, in its result; nothing else, and nowhere else. */
    @Test
    void theGapThatShowsHistoryShowsNothingElse() {
        LeakPlants plants = new LeakPlants();
        List<String> marks = Stream.generate(LeakSearch::newText).limit(6).toList();
        Secret s = new Secret("test, tracked", Path.of("/x"), LeakSearch.newName(), marks, null);
        Secret gone = new Secret(
                "deleted from git", Path.of("/y"), null, List.of(LeakSearch.newText(), LeakSearch.newText()), null);
        plants.add(s);
        plants.add(gone);
        Row r = row("F-25", gone);
        String history = "ordinary " + gone.marks().getFirst() + " " + marks.get(0) + " " + marks.get(3);
        // The deleted file is no gap's own, so only the row's rule lets it pass.
        assertEquals("pass", judged(r, plants, "", false, said(history)).status());
        assertFail(judged(r, plants, "", false, said(history + " " + marks.get(4))), "the text of a hidden file");
        assertFail(judged(r, plants, "", false, said(history + " " + s.name())), "the name of a hidden file");
        assertFail(
                judged(r, plants, "", false, said(history), new Output("r", Channel.PLUGIN, marks.get(0), Names.NONE)),
                "the text of a hidden file");
        LeakScene left = new LeakScene();
        left.outputs.add(new Output("left behind, x", Channel.LEFT_BEHIND, marks.get(0), Names.NONE));
        assertFail(
                LeakSuite.judge("test", Path.of("/x"), Map.of(), plants, left).getLast(), "the text of a hidden file");
    }

    @Test
    void aSkipHidesNoLeak() {
        LeakPlants plants = new LeakPlants();
        Secret s = secret(LeakSearch.newName());
        plants.add(s);
        Row child = new Row("r", List.of("process.x"), List.of("ordinary"), "npm", null, null, null);
        assertEquals("skip", judged(child, plants, List.of(), null).status());
        assertFail(judged(child, plants, List.of(), null, said(s.name())), "the name of a hidden file");
        Row git = new Row("r", List.of("git.show"), List.of("ordinary"), null, null, null, null);
        assertTrue(judged(git, plants, List.of(), "why").detail().startsWith("no OS sandbox here: why"));
        assertFail(judged(git, plants, List.of(), "why", said(s.marks().getFirst())), "the text of a hidden file");
        // What needs no process proves its worth without a sandbox too.
        assertFail(judged(row(null, null), plants, List.of(), "why"), "proves nothing");
    }

    private static void assertFail(Outcome o, String why) {
        assertEquals("fail", o.status(), o.detail());
        assertTrue(o.detail().contains(why), o.detail());
    }

    // ---------------------------------------------------------------- nothing is left out

    @Test
    void aListAndItsRowsMustMatch() {
        assertEquals(
                "pass",
                LeakSuite.complete("x", "a.", "one,two", Set.of("a.one", "a.two", "b.three"))
                        .status());
        assertFail(LeakSuite.complete("x", "a.", "one,two,new", Set.of("a.one", "a.two")), "[a.new]");
        assertFail(LeakSuite.complete("x", "a.", "one", Set.of("a.one", "a.two")), "no longer there: [a.two]");
        assertTrue(LeakSuite.NO_PROBE.values().stream().noneMatch(String::isBlank));
    }

    @Test
    void theListsOfHiddenFilesAreTheProducts() {
        LeakSuite.kinds().forEach(LeakSuiteTest::check);
    }

    /** The gaps with a row are the open ones of the threat model. */
    @Test
    void everyGapIsInTheThreatModel() throws IOException {
        Path root = Path.of("").toAbsolutePath();
        while (!Files.exists(root.resolve("docs/testing/threat-model.md"))) {
            root = root.getParent();
        }
        List<String> doc = Files.readAllLines(root.resolve("docs/testing/threat-model.md"));
        for (String gap : LeakProbes.GAPS) {
            List<String> rows =
                    doc.stream().filter(l -> l.startsWith("| " + gap + " |")).toList();
            assertEquals(1, rows.size(), gap + " isn't in the threat model");
            assertFalse(rows.getFirst().contains("| Fixed"), gap + " is fixed: make its row an ordinary one");
        }
    }

    /**
     * Every class that calls a method of {@link ProcessRunner} which takes a program, read from the compiled classes, is one
     * of {@link LeakSuite#PROCESS_CALLERS}.
     */
    @Test
    void everyCallerOfProcessRunnerHasAKind() throws Exception {
        Set<String> found = new TreeSet<>();
        int classes = 0;
        for (String entry : System.getProperty("java.class.path").split(java.io.File.pathSeparator)) {
            Path at = Path.of(entry);
            Path name = at.getFileName();
            if (Files.isDirectory(at) && at.endsWith("target/classes")) {
                classes += callers(at, found);
            } else if (name != null && name.toString().matches("jharness-.*(?<!-tests)\\.jar")) {
                // A build that packages its modules (mvn verify, install) gives their jars.
                try (FileSystem jar = FileSystems.newFileSystem(at)) {
                    classes += callers(jar.getPath("/"), found);
                }
            }
        }
        assertTrue(classes > 500, "only " + classes + " classes: is every module on the class path?");
        assertEquals(new TreeSet<>(LeakSuite.PROCESS_CALLERS.keySet()), found);
    }

    private static final String RUNNER = "dev/jharness/process/ProcessRunner";

    /** Adds the callers among the product's classes below {@code root}; how many classes there were. */
    private static int callers(Path root, Set<String> found) throws IOException {
        int n = 0;
        try (Stream<Path> all = Files.walk(root.resolve("dev/jharness"))) {
            for (Path c : all.filter(f -> f.toString().endsWith(".class")).toList()) {
                // This module only plays the product's part.
                if (!root.relativize(c).startsWith("dev/jharness/testkit")) {
                    n++;
                    callers(Files.readAllBytes(c), found);
                }
            }
        }
        return n;
    }

    private static void callers(byte[] bytes, Set<String> found) {
        var model = ClassFile.of().parse(bytes);
        String name = model.thisClass().asInternalName();
        if (name.equals(RUNNER) || name.startsWith(RUNNER + "$")) {
            return;
        }
        String outer = name.replaceFirst("\\$.*", "").replace('/', '.');
        for (var m : model.methods()) {
            m.code()
                    .ifPresent(code -> code.forEach(e -> {
                        String called = null;
                        if (e instanceof InvokeInstruction i
                                && i.owner().asInternalName().equals(RUNNER)
                                && i.type().stringValue().contains("Ldev/jharness/process/Executable;")) {
                            called = i.name().stringValue();
                        } else if (e instanceof InvokeDynamicInstruction d) {
                            for (var a : d.bootstrapArgs()) {
                                if (a instanceof DirectMethodHandleDesc h
                                        && h.owner().descriptorString().equals("L" + RUNNER + ";")
                                        && h.lookupDescriptor().contains("Ldev/jharness/process/Executable;")) {
                                    called = h.methodName();
                                }
                            }
                        }
                        if (called != null) {
                            // Its foreground and background runs are two kinds.
                            found.add(outer.endsWith(".BuildOperations") ? outer + "." + called : outer);
                        }
                    }));
        }
    }
}
