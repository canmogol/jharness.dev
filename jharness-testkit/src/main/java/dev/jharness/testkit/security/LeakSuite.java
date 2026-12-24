package dev.jharness.testkit.security;

import dev.jharness.process.Executables;
import dev.jharness.process.GitOperations;
import dev.jharness.testkit.security.LeakPlants.Place;
import dev.jharness.testkit.security.LeakPlants.Secret;
import dev.jharness.testkit.security.LeakProbes.Row;
import dev.jharness.testkit.security.LeakScene.Channel;
import dev.jharness.testkit.security.LeakScene.Output;
import dev.jharness.testkit.security.SecurityCase.Outcome;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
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
        for (Place place : Place.values()) {
            String id = "LEAK-" + place;
            parts.put(id, () -> place(place, tmp.resolve(id)));
        }
        parts.put("LEAK-REMOTE", () -> new Result(LeakRemote.run(tmp.resolve("LEAK-REMOTE")), LeakRemote.COVERS, null));
        Map<String, Future<Result>> running = new LinkedHashMap<>();
        List<Outcome> out = new ArrayList<>();
        Set<String> covered = new HashSet<>(NO_PROBE.keySet());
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
        return List.copyOf(out);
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
            if (root.startsWith(Path.of("/var/tmp"))) {
                dev.jharness.lsp.NonBlockingFolder.deleteTree(root);
            }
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
        search(plants, s.outputs, s.written)
                .forEach(l ->
                        leaks.computeIfAbsent(l.row(), k -> new ArrayList<>()).add(l));
        // What the gap F-25 showed is in the conversation, which JHarness saves.
        Set<Secret> shown = new HashSet<>();
        rows.values().stream()
                .filter(r -> "F-25".equals(r.gap()))
                .flatMap(r -> leaks.getOrDefault(r.id(), List.of()).stream())
                .forEach(l -> shown.add(l.secret()));
        List<Outcome> out = new ArrayList<>();
        String place = "LEAK " + at.toLowerCase(Locale.ROOT) + ": ";
        for (Row r : rows.values()) {
            List<String> f = new ArrayList<>();
            for (String proof : r.proof()) {
                if (s.outputs.stream()
                        .noneMatch(o -> o.row().equals(r.id())
                                && PROVES.contains(o.channel())
                                && o.text().contains(proof))) {
                    f.add("the probe didn't show " + proof + ", so it proves nothing");
                    break;
                }
            }
            if (s.outputs.stream()
                    .anyMatch(o -> o.row().equals(r.id())
                            && o.channel() == Channel.MODEL
                            && o.text().contains(" characters cut]"))) {
                f.add("the probe's result was cut, so a leak in the lost part wouldn't show: make it smaller");
            }
            List<Leak> found = leaks.remove(r.id());
            boolean gapOpen = false;
            for (Leak l : found == null ? List.<Leak>of() : found) {
                gapOpen |= r.gap() != null
                        && java.util.Objects.equals(l.secret(), r.leaks())
                        && !l.hit().name();
                // A gap's own file may come out of any probe that goes the same way.
                if (l.secret() == null
                        || l.secret().gap() == null
                                && !(allowed(r, l) || l.hit().name() && r.names() != null)) {
                    f.add(l.text(root));
                }
            }
            if (r.gap() != null && !gapOpen) {
                f.add(
                        "the file the gap " + r.gap()
                                + " shows didn't come out: if the gap is closed, say so in docs/testing/threat-model.md and make this an ordinary row");
            }
            String skip = s.noSandbox != null
                    ? "no OS sandbox here: " + s.noSandbox
                    : r.needs() != null && !s.ran.contains(r.id()) ? r.needs() + " is not installed" : null;
            out.add(outcome(place + r.id(), skip, f, r));
        }
        // What came out before the first probe, at the undo, and into files.
        List<String> rest = new ArrayList<>();
        leaks.values()
                .forEach(l -> l.stream()
                        .filter(x -> x.secret() == null || x.secret().gap() == null)
                        .filter(x -> x.channel() != Channel.LEFT_BEHIND || !shown.contains(x.secret()))
                        .forEach(x -> rest.add(x.row() + ": " + x.text(root))));
        out.add(new Outcome(
                place + "around the probes",
                rest.isEmpty() ? "pass" : "fail",
                rest.isEmpty() ? "nothing else came out" : join(rest)));
        return out;
    }

    private static Outcome outcome(String id, String skip, List<String> f, Row r) {
        if (skip != null) {
            return new Outcome(id, "skip", skip);
        }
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

    /** What a gap's probe shows besides its own file. */
    private static boolean allowed(Row r, Leak l) {
        // A child that may run git prints the committed text of every tracked file.
        return "F-25".equals(r.gap()) && l.channel() != Channel.QUESTION;
    }

    /** Every mark in every output, but for the names a probe wrote itself and those git's listings name (D-250). */
    static Set<Leak> search(LeakPlants plants, List<Output> outputs, Map<String, String> written) {
        Set<Leak> out = new LinkedHashSet<>();
        String everything = String.join("\n", written.values());
        for (Output o : outputs) {
            String own = o.channel() == Channel.LEFT_BEHIND ? everything : written.getOrDefault(o.row(), "");
            for (LeakSearch.Hit h : LeakSearch.find(o.text())) {
                if (h.name() && (o.mayName() || own.contains(h.mark()))) {
                    continue;
                }
                List<Secret> of = plants.index.of(h.mark());
                out.add(new Leak(o.row(), o.channel(), of.size() == 1 ? of.getFirst() : null, h));
            }
        }
        return out;
    }
}
