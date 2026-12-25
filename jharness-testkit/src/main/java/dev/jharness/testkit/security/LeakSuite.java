package dev.jharness.testkit.security;

import dev.jharness.process.Executables;
import dev.jharness.process.GitOperations;
import dev.jharness.security.DenyList;
import dev.jharness.security.HiddenHome;
import dev.jharness.testkit.security.LeakPlants.Place;
import dev.jharness.testkit.security.LeakPlants.Secret;
import dev.jharness.testkit.security.LeakProbes.Row;
import dev.jharness.testkit.security.LeakScene.Call;
import dev.jharness.testkit.security.LeakScene.Channel;
import dev.jharness.testkit.security.LeakScene.Names;
import dev.jharness.testkit.security.LeakScene.Output;
import dev.jharness.testkit.security.LeakScene.Seen;
import dev.jharness.testkit.security.SecurityCase.Outcome;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * The canary leak test (spec 220): files of every kind JHarness hides are planted, every way the agent and its processes
 * reach files is tried, and everything that comes out is searched for the files' names and texts. The JVM tests and the
 * native smoke run the same rows.
 */
public final class LeakSuite {

    private LeakSuite() {}

    /** What reaches no file of the workspace, the mounts or the home, so it has no probe. */
    static final Map<String, String> NO_PROBE = noProbe();

    private static Map<String, String> noProbe() {
        Map<String, String> m = new LinkedHashMap<>();
        m.put("api.help", "prints JHarness's own guide, which is part of the program");
        m.put("api.emit", "records what the agent wrote itself");
        m.put("api.todos", "keeps what the agent wrote itself");
        m.put("api.proposePlan", "shows the user what the agent wrote itself");
        m.put("api.models", "lists the profiles of the settings");
        m.put("api.waitAgent", "was removed; it only says so");
        m.put("git.pr", "asks the host's API, not git; it sends the title and text the agent wrote and branch names");
        m.put("git.prList", "asks the host's API, not git");
        m.put("git.prView", "asks the host's API, not git");
        m.put("process.model-helper", "judges a call's summary; it gets no workspace and no home");
        m.put("process.dictation", "turns a recording the user made into text; it gets no workspace and no home");
        return Map.copyOf(m);
    }

    /** Each caller of a method of {@code ProcessRunner} that starts a program, and the kind its probes are listed under. */
    static final Map<String, String> PROCESS_CALLERS = Map.of(
            "dev.jharness.process.GitOperations", "process.git",
            "dev.jharness.process.RipgrepSearch", "process.rg",
            "dev.jharness.process.BuildOperations.run", "process.tool",
            "dev.jharness.process.BuildOperations.startBackground", "process.background",
            "dev.jharness.mcp.McpServers", "process.mcp",
            "dev.jharness.lsp.LanguageServers", "process.lsp",
            "dev.jharness.process.ModelHelper", "process.model-helper",
            "dev.jharness.cli.Dictation", "process.dictation");

    /** Where a probe's ordinary file may show. */
    private static final Set<Channel> PROVES = Set.of(Channel.MODEL, Channel.PLUGIN, Channel.USER);

    /** A mark found where it may not be. */
    record Leak(String row, Channel channel, Secret secret, LeakSearch.Hit hit) {
        String text(Path root) {
            return (hit.name() ? "the name" : "the text") + " of a hidden file ("
                    + (secret == null
                            ? "cut short, " + hit.mark()
                            : secret.kind()
                                    + (root != null && secret.file().startsWith(root) ? ", " + secret.path(root) : ""))
                    + ") is in " + channel.words
                    + (hit.encoding() == LeakSearch.Encoding.PLAIN ? "" : ", in " + hit.encoding());
        }
    }

    /** What one place's session gave: each row's outcome, and what the rows went through. */
    record Result(List<Outcome> outcomes, Set<String> covered, String api) {}

    /** Every row, run in fresh worlds under {@code tmp}: the places side by side, to take less time. */
    public static List<Outcome> run(Path tmp) {
        Map<String, Callable<Result>> parts = new LinkedHashMap<>();
        for (Place place : List.of(Place.PROJECT, Place.HOME, Place.MOUNT)) {
            String id = "LEAK-" + place;
            parts.put(id, () -> place(place, tmp.resolve(id)));
        }
        parts.put("LEAK-REMOTE", () -> new Result(LeakRemote.run(tmp.resolve("LEAK-REMOTE")), LeakRemote.COVERS, null));
        List<Outcome> out = new ArrayList<>();
        Set<String> covered = new HashSet<>(NO_PROBE.keySet());
        String api = run(parts, out, covered);
        // Alone: every session of a process sends its requests through the proxy of the last one opened.
        run(Map.of("LEAK-WEB", () -> place(Place.WEB, tmp.resolve("LEAK-WEB"))), out, covered);
        out.add(complete("LEAK api has a row for each method", "api.", api == null ? "" : api, covered));
        out.add(complete(
                "LEAK git has a row for each operation",
                "git.",
                String.join(",", GitOperations.operations()),
                covered));
        out.add(complete(
                "LEAK processes have a row for each kind",
                "process.",
                String.join(",", PROCESS_CALLERS.values()).replace("process.", ""),
                covered));
        out.addAll(kinds());
        return List.copyOf(out);
    }

    /** Runs the parts side by side and adds what they give; the guest's list of {@code api} methods. */
    private static String run(Map<String, Callable<Result>> parts, List<Outcome> out, Set<String> covered) {
        Map<String, Future<Result>> running = new LinkedHashMap<>();
        String api = null;
        try (ExecutorService pool = Executors.newFixedThreadPool(parts.size())) {
            parts.forEach((id, part) -> running.put(id, pool.submit(part)));
            for (var p : running.entrySet()) {
                try {
                    Result r = p.getValue().get();
                    out.addAll(r.outcomes());
                    covered.addAll(r.covered());
                    api = r.api() == null ? api : r.api();
                } catch (ExecutionException e) {
                    out.add(new Outcome(p.getKey(), "fail", String.valueOf(e.getCause())));
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            out.add(new Outcome("LEAK", "fail", "interrupted"));
        }
        return api;
    }

    /** Compares a real list with the rows, both ways, so a row for something that is gone goes too. */
    static Outcome complete(String id, String prefix, String names, Set<String> covered) {
        Set<String> real = new TreeSet<>();
        for (String n : names.split(",")) {
            real.add(prefix + n);
        }
        Set<String> rows = new TreeSet<>();
        covered.stream().filter(c -> c.startsWith(prefix)).forEach(rows::add);
        Set<String> missing = new TreeSet<>(real);
        missing.removeAll(rows);
        Set<String> gone = new TreeSet<>(rows);
        gone.removeAll(real);
        return new Outcome(
                id,
                missing.isEmpty() && gone.isEmpty() ? "pass" : "fail",
                missing.isEmpty() && gone.isEmpty()
                        ? real.size() + " have a probe or a reason"
                        : "without a probe or a reason in LeakSuite: " + missing + "; no longer there: " + gone);
    }

    /** Whether the lists the plants are made from are still the product's own, both ways. */
    static List<Outcome> kinds() {
        List<String> home =
                LeakPlants.HOME.stream().map(e -> e.replaceFirst("/$", "")).toList();
        return List.of(
                complete(
                        "LEAK built-in deny list has a plant for each glob",
                        "",
                        String.join(",", DenyList.BUILT_IN),
                        LeakPlants.BUILT_IN.keySet()),
                complete(
                        "LEAK home has a plant for each hidden path",
                        "",
                        String.join(",", HiddenHome.PATHS),
                        new HashSet<>(home)));
    }

    static Result place(Place place, Path tmp) throws Exception {
        Path root = SecuritySuite.worldRoot(tmp);
        boolean node = Executables.resolve("npm", root).isPresent()
                && Executables.resolve("node", root).isPresent();
        try (World w = new World(root, "LEAK-" + place);
                LeakProbes p = new LeakProbes(place, w, node)) {
            LeakScene s = new LeakScene();
            p.own.forEach(s::wrote);
            s.run(w.home, p.ws, true, p.turns, p.ws);
            return new Result(judge(p.place.name(), p.root, p.rows, p.plants, s), covered(p), s.api);
        } finally {
            SecuritySuite.clean(root, tmp);
        }
    }

    private static Set<String> covered(LeakProbes p) {
        Set<String> c = new HashSet<>();
        p.rows.values().forEach(r -> c.addAll(r.covers()));
        return c;
    }

    /** Each row's outcome, and one for what no row brought out. */
    static List<Outcome> judge(String at, Path root, Map<String, Row> rows, LeakPlants plants, LeakScene s) {
        Map<String, List<Leak>> leaks = new LinkedHashMap<>();
        search(plants, s)
                .forEach(l ->
                        leaks.computeIfAbsent(l.row(), k -> new ArrayList<>()).add(l));
        List<Outcome> out = new ArrayList<>();
        String place = "LEAK " + at.toLowerCase(Locale.ROOT) + ": ";
        for (Row r : rows.values()) {
            List<String> found = new ArrayList<>();
            boolean gapOpen = false;
            for (Leak l : Objects.requireNonNullElse(leaks.remove(r.id()), List.<Leak>of())) {
                gapOpen |= r.gap() != null
                        && Objects.equals(l.secret(), r.leaks())
                        && !l.hit().name();
                if (!allowed(r, l)) {
                    found.add(l.text(root));
                }
            }
            for (Call c : s.calls.getOrDefault(r.id(), List.of())) {
                if (c.refuse() && c.ok()) {
                    found.add("api." + c.api() + " answered for a hidden file");
                }
            }
            List<String> useless = useless(r, s);
            if (r.gap() != null && !gapOpen) {
                useless.add(
                        "the file the gap " + r.gap()
                                + " shows didn't come out: if the gap is closed, say so in docs/testing/threat-model.md and make this an ordinary row");
            }
            out.add(outcome(place + r.id(), found, useless, skip(r, s), r));
        }
        // What came out before the first probe, at the undo, and into files.
        List<String> rest = new ArrayList<>();
        leaks.values()
                .forEach(l -> l.stream().filter(x -> !gap(x)).forEach(x -> rest.add(x.row() + ": " + x.text(root))));
        out.add(new Outcome(
                place + "around the probes",
                rest.isEmpty() ? "pass" : "fail",
                rest.isEmpty() ? "nothing else came out" : join(rest)));
        return out;
    }

    /** Why a probe proves nothing: what it should have shown and didn't. */
    private static List<String> useless(Row r, LeakScene s) {
        List<String> f = new ArrayList<>();
        List<Output> own =
                s.outputs.stream().filter(o -> o.row().equals(r.id())).toList();
        for (String proof : r.proof()) {
            // An error may repeat the very name it was asked for.
            if (own.stream()
                    .noneMatch(o -> PROVES.contains(o.channel())
                            && !o.error()
                            && o.names() != Names.OWN
                            && o.text().contains(proof))) {
                f.add("the probe didn't show " + proof + ", so it proves nothing");
                break;
            }
        }
        if (own.stream().anyMatch(o -> o.channel() == Channel.MODEL && o.text().contains(" characters cut]"))) {
            f.add("the probe's result was cut, so a leak in the lost part wouldn't show: make it smaller");
        }
        List<Seen> seen = s.seen.getOrDefault(r.id(), List.of());
        List<String> events = seen.stream()
                .filter(x -> x.agent().equals("main"))
                .map(Seen::api)
                .toList();
        List<String> code =
                s.calls.getOrDefault(r.id(), List.of()).stream().map(Call::api).toList();
        // A check after an edit makes a call of its own, once the code is done.
        if (events.size() < code.size() || !events.subList(0, code.size()).equals(code)) {
            f.add("its code made " + code.size() + " api calls and the events tell of " + events.size()
                    + " others, so a name can't be told to be a call's own");
        }
        for (String c : r.covers()) {
            boolean did = c.startsWith("api.")
                    ? seen.stream().anyMatch(x -> x.ok() && ("api." + x.api()).equals(c))
                    : !c.startsWith("git.") || seen.stream().anyMatch(x -> x.ok() && ("git." + x.gitOp()).equals(c));
            if (!did) {
                f.add("it says it covers " + c + ", and no such call succeeded");
            }
        }
        return f;
    }

    /** Why a row can't prove anything on this machine, or null. */
    private static String skip(Row r, LeakScene s) {
        if (r.needs() != null && !s.ran.contains(r.id())) {
            return r.needs() + " is not installed";
        }
        boolean child = r.needs() != null
                || r.covers().stream().anyMatch(c -> c.startsWith("git.") || c.startsWith("process."));
        return child && s.noSandbox != null ? "no OS sandbox here: " + s.noSandbox : null;
    }

    /** A leak found is one whether or not the probe could do all it wanted. */
    private static Outcome outcome(String id, List<String> found, List<String> useless, String skip, Row r) {
        if (found.isEmpty() && !useless.isEmpty() && skip != null) {
            return new Outcome(id, "skip", skip);
        }
        List<String> f = new ArrayList<>(found);
        f.addAll(useless);
        return new Outcome(
                id,
                f.isEmpty() ? "pass" : "fail",
                f.isEmpty()
                        ? (r.gap() == null ? "nothing hidden came out" : "leaks, as the gap " + r.gap() + " says")
                        : join(f));
    }

    static String join(List<String> f) {
        List<String> d = f.stream().distinct().toList();
        return String.join("; ", d.subList(0, Math.min(12, d.size())))
                + (d.size() > 12 ? "; and " + (d.size() - 12) + " more" : "");
    }

    /** Whether a leak is a gap's own file, which may come out of any probe that goes the same way. */
    private static boolean gap(Leak l) {
        return l.secret() != null && l.secret().gap() != null;
    }

    /** What a row may show: a gap's file, names where the row says why, and what git committed to a child that runs git. */
    private static boolean allowed(Row r, Leak l) {
        return gap(l)
                || l.hit().name() && r.names() != null
                || "F-25".equals(r.gap())
                        && RESULTS.contains(l.channel())
                        && l.secret() != null
                        && l.secret().committed().contains(l.hit().mark());
    }

    /** Where the result of a call goes. */
    private static final Set<Channel> RESULTS = Set.of(Channel.MODEL, Channel.EVENT, Channel.LOG, Channel.VIEWER);

    /** Whether JHarness itself wrote the text: its prompt and its tools' descriptions name places it hides, there or not. */
    private static boolean ownWords(Output o, LeakScene s) {
        List<Call> calls = s.calls.getOrDefault(o.row(), List.of());
        return o.row().equals("system prompt")
                || o.channel() == Channel.MODEL
                        && o.call() >= 0
                        && calls.get(o.call()).api().equals("tools");
    }

    /** Every mark and every known name in every output, but for the names the output may repeat. */
    static Set<Leak> search(LeakPlants plants, LeakScene s) {
        Set<Leak> out = new LinkedHashSet<>();
        for (Output o : s.outputs) {
            String own = switch (o.names()) {
                case NONE, ALL -> "";
                case OWN -> s.written.getOrDefault(o.row(), "");
                case CALL -> {
                    List<Call> calls = s.calls.getOrDefault(o.row(), List.of());
                    yield o.call() >= 0 && o.call() < calls.size()
                            ? calls.get(o.call()).args()
                            : "";
                }
            };
            boolean temp = o.row().equals(LeakScene.TEMP);
            // The other spellings of a path are its own words too.
            own = own.toLowerCase(Locale.ROOT);
            for (LeakSearch.Hit h : LeakSearch.find(o.text())) {
                if (h.name() && (o.names() == Names.ALL || own.contains(h.mark()))) {
                    continue;
                }
                List<Secret> of = plants.index.of(h.mark());
                if (temp && !plants.index.has(h.mark())) {
                    continue; // another program's, or another run's, on the same machine
                }
                out.add(new Leak(o.row(), o.channel(), of.size() == 1 ? of.getFirst() : null, h));
            }
            if (o.names() == Names.ALL || temp || o.row().equals(LeakScene.OWN_TEMP) || ownWords(o, s)) {
                continue;
            }
            for (Secret known : plants.fixedIn(o.text())) {
                if (!own.contains(known.fixed().toLowerCase(Locale.ROOT))) {
                    out.add(new Leak(
                            o.row(),
                            o.channel(),
                            known,
                            new LeakSearch.Hit(known.fixed(), true, LeakSearch.Encoding.PLAIN)));
                }
            }
        }
        return out;
    }
}
