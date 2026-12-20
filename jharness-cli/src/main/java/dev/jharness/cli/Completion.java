package dev.jharness.cli;

import dev.jharness.agent.Session;
import dev.jharness.config.UiSettings;
import dev.jharness.net.EgressProxy;
import dev.jharness.net.Rule;
import dev.jharness.net.RulesFile;
import java.util.List;
import org.jline.reader.LineReader;

/** Tab completion of commands and their arguments. Part of {@link Tui} (spec 105). */
final class Completion {

    private Completion() {}

    /** Command names for a first word that starts with {@code /} (spec 024 AC-02); nothing otherwise. */
    static void completeCommand(LineReader r, org.jline.reader.ParsedLine line, List<org.jline.reader.Candidate> out) {
        if (line.word().startsWith("@")) {
            // A file or folder to attach (spec 040); a folder stays open so Tab can go on into it.
            Session s = current;
            if (s != null) {
                s.completeMention(line.word())
                        .forEach(w -> out.add(
                                new org.jline.reader.Candidate(w, w, null, null, null, null, !w.endsWith("/"))));
            }
            return;
        }
        if (line.wordIndex() > 0) {
            // A command's arguments (spec 041): its fixed choices, or names from the session.
            List<String> words = line.words();
            String cmd = Tui.ALIASES.getOrDefault(words.getFirst(), words.getFirst());
            Session ms = current;
            if (cmd.equals("/mount") && line.wordIndex() == 1 && ms != null) {
                // Spec 089: folders, left open so Tab goes on into the one chosen.
                for (String f : MountChoices.folders(line.word(), ms.workspace().root(), ms.home())) {
                    out.add(new org.jline.reader.Candidate(f, f, null, null, null, null, false));
                }
                return;
            }
            List<String> choices = argChoices(cmd, words.subList(1, line.wordIndex()), current);
            for (int i = 0; i < choices.size(); i++) {
                String c = choices.get(i);
                out.add(new org.jline.reader.Candidate(c, c, null, null, null, null, true, i));
            }
            return;
        }
        if (!line.word().startsWith("/")) {
            return;
        }
        Tui.COMMANDS.forEach(
                (name, desc) -> out.add(new org.jline.reader.Candidate(name, name, null, desc, null, null, true)));
        Session s = current;
        if (s != null) {
            s.commands()
                    .commands()
                    .values()
                    .forEach(c -> out.add(new org.jline.reader.Candidate(
                            "/c-" + c.name(), "/c-" + c.name(), null, c.description(), null, null, true)));
            // Spec 072: custom agents, which /a-NAME TASK starts in the background; no space is added, so the task
            // follows.
            s.customAgents()
                    .forEach((name, desc) -> out.add(
                            new org.jline.reader.Candidate("/a-" + name, "/a-" + name, null, desc, null, null, true)));
            // Spec 122: skills, which /s-NAME [ARGS] asks the agent to use.
            if (s.skills() != null) {
                s.skills()
                        .skills()
                        .values()
                        .forEach(k -> out.add(new org.jline.reader.Candidate(
                                "/s-" + k.name(), "/s-" + k.name(), null, k.description(), null, null, true)));
            }
        }
    }

    /**
     * The choices for the next argument of a command (spec 041 AC-03 to AC-05), in order.
     *
     * @param before the arguments already typed before the one being completed
     * @param s the running session, or null
     */
    static List<String> argChoices(String cmd, List<String> before, Session s) {
        int n = before.size();
        if (!cmd.startsWith("/")) {
            return List.of();
        }
        switch (cmd) {
            case "/events" -> {
                return n == 0 ? List.copyOf(UiSettings.EVENT_LEVELS) : List.of();
            }
            case "/theme" -> {
                return n == 0
                        ? s == null
                                ? List.copyOf(UiSettings.THEMES)
                                : dev.jharness.config.Themes.list(s.home()).themes().stream()
                                        .map(dev.jharness.config.Theme::name)
                                        .toList()
                        : List.of();
            }
            case "/model" -> {
                return n == 0 && s != null ? List.copyOf(s.models().all().keySet()) : List.of();
            }
            case "/agents" -> {
                return n == 0 ? subagentNames(s) : List.of();
            }
            case "/follow" -> {
                // Spec 176: as the browser's Agent select: main, each subagent, all.
                return n == 0 ? plus(plus(List.of("main"), subagentNames(s)), FollowAll.ALL) : List.of();
            }
            case "/answer" -> {
                if (n > 0 || s == null) {
                    return List.of();
                }
                // Spec 095: by the name Tab offers elsewhere.
                List<String> held = offered(s.subagents(), s.heldSubagents());
                return mainHeld.getAsBoolean() ? plus(List.of("main"), held) : held;
            }
            case "/stop" -> {
                return n == 0 ? plus(subagentNames(s), "all") : List.of();
            }
            case "/close" -> {
                // Spec 148: the idle ones, then idle.
                if (n > 0 || s == null) {
                    return n > 0 ? List.of() : List.of("idle");
                }
                List<Session.Subagent> all = s.subagents();
                List<String> names = subagentChoices(all);
                List<String> idle = new java.util.ArrayList<>();
                for (int i = 0; i < all.size(); i++) {
                    if (TuiCommands.openLabel(all.get(i)).equals("idle")) {
                        idle.add(names.get(i));
                    }
                }
                return plus(idle, "idle");
            }
            case "/copy" -> {
                return n == 0 ? copyChoices.get() : List.of();
            }
            case "/mode" -> {
                return n == 0 ? Tui.MODES : List.of();
            }
            case "/checks", "/lsp" -> {
                return n == 0 ? List.of("off", "on") : List.of();
            }
            case "/processes" -> {
                // Spec 092: stop, then the ids.
                if (n == 0) {
                    return List.of("stop");
                }
                if (n == 1 && before.getFirst().equals("stop") && s != null) {
                    List<String> c = new java.util.ArrayList<>(s.backgroundProcesses().stream()
                            .filter(p -> p.process().alive())
                            .map(p -> p.id())
                            .toList());
                    c.add("all");
                    return c;
                }
                return List.of();
            }
            case "/plugins" -> {
                // Spec 128: a plugin or off/on, then a plugin's actions or a plugin.
                if (s == null) {
                    return List.of();
                }
                List<String> names = s.plugins().stream()
                        .map(dev.jharness.agent.Session.Plugin::name)
                        .toList();
                if (n == 0) {
                    return plus(names, List.of("off", "on", "reload"));
                }
                if (n == 1
                        && (before.getFirst().equals("off") || before.getFirst().equals("on"))) {
                    return names;
                }
                if (n == 1) {
                    return s.plugins().stream()
                            .filter(p -> p.name().equals(before.getFirst()))
                            .flatMap(p ->
                                    p.actions().stream().map(a -> a.path("id").asText()))
                            .toList();
                }
                return List.of();
            }
            case "/todos" -> {
                // Spec 091: an agent, then an action.
                if (n == 0) {
                    List<String> c = new java.util.ArrayList<>(List.of("main"));
                    if (s != null) {
                        c.addAll(subagentChoices(s.subagents()));
                    }
                    c.addAll(Tui.TODO_ACTIONS);
                    return c;
                }
                return n == 1 && !Tui.TODO_ACTIONS.contains(before.getFirst()) ? Tui.TODO_ACTIONS : List.of();
            }
            case "/unmount" -> {
                return n == 0 && s != null && s.mounts() != null
                        ? s.mounts().list().stream()
                                .map(m -> m.path().toString())
                                .toList()
                        : List.of();
            }
            case "/extensions" -> {
                // Spec 081: then the names of that kind.
                return n == 0
                        ? List.of(
                                "agents", "commands", "functions", "skills", "hooks", "plugins", "mcp", "git", "reload")
                        : n == 1 && s != null ? s.extensionNames(before.getFirst()) : List.of();
            }
            case "/hook-from-rule" -> {
                // Spec 167: the numbers of the rules it lists, and --project.
                if (s == null || n > 1) {
                    return List.of();
                }
                List<String> numbers = java.util.stream.IntStream.rangeClosed(
                                1, s.instructionRules().size())
                        .mapToObj(String::valueOf)
                        .toList();
                if (n == 0) {
                    return plus(numbers, "--project");
                }
                return before.getFirst().equals("--project")
                        ? numbers
                        : before.getFirst().matches("[0-9]+") ? List.of("--project") : List.of();
            }
            case "/switch" -> {
                return n == 0
                        ? java.util.stream.Stream.concat(java.util.stream.Stream.of("main"), subagentNames(s).stream())
                                .toList()
                        : List.of();
            }
            case "/rewind" -> {
                if (n == 0) {
                    return s == null
                            ? List.of()
                            : s.loop().turns().stream().map(String::valueOf).toList();
                }
                return n == 1 ? List.of("--force") : List.of();
            }
            case "/network" -> {
                if (n == 0) {
                    return List.of("allow", "deny", "remove", "reload");
                }
                String sub = before.getFirst();
                if (sub.equals("remove") && n == 1) {
                    return ruleTargets(s);
                }
                if (List.of("allow", "deny", "remove").contains(sub) && n == 2 && !before.contains("--project")) {
                    return List.of("--project");
                }
                return List.of();
            }
            default -> {
                if (Tui.COMMANDS.containsKey(cmd) || s == null || n > 0 || !cmd.startsWith("/c-")) {
                    return List.of();
                }
                var c = s.commands().get(cmd.substring(3));
                return c == null ? List.of() : c.args();
            }
        }
    }

    private static List<String> subagentNames(Session s) {
        return s == null ? List.of() : subagentChoices(s.subagents());
    }

    /**
     * Spec 094: one name per subagent, in order. A subagent that ran as a custom agent no other subagent ran as goes by that
     * agent's name; the others go by {@code sub-N}. Every {@code sub-N} is still accepted when typed.
     */
    static List<String> subagentChoices(List<Session.Subagent> all) {
        var counts = all.stream()
                .collect(java.util.stream.Collectors.groupingBy(
                        Session.Subagent::customAgent, java.util.stream.Collectors.counting()));
        return all.stream()
                .map(a -> ownName(a.customAgent()) && counts.get(a.customAgent()) == 1 ? a.customAgent() : a.name())
                .toList();
    }

    /** Spec 095: the names Tab offers for these subagents ({@code sub-N}), in the given order. */
    static List<String> offered(List<Session.Subagent> all, List<String> names) {
        List<String> choices = subagentChoices(all);
        var byName = new java.util.HashMap<String, String>();
        for (int i = 0; i < all.size(); i++) {
            byName.put(all.get(i).name(), choices.get(i));
        }
        return names.stream().map(n -> byName.getOrDefault(n, n)).toList();
    }

    static boolean ownName(String agent) {
        return !agent.equals("default") && !agent.equals("main") && !agent.equals("all") && !agent.matches("sub-\\d+");
    }

    static String subagentFor(List<Session.Subagent> all, String name, java.util.function.Consumer<String> say) {
        if (name.isEmpty() || name.equals("main") || name.equals("all") || name.matches("sub-\\d+")) {
            return name;
        }
        List<Session.Subagent> as =
                all.stream().filter(x -> x.customAgent().equals(name)).toList();
        List<Session.Subagent> running = as.stream()
                .filter(x -> x.status().equals("running") || x.status().equals("waiting"))
                .toList();
        if (running.size() > 1) {
            say.accept(name + " is running as "
                    + String.join(
                            " and ",
                            running.stream().map(Session.Subagent::name).toList()) + "; name one of them.");
            return null;
        }
        if (running.size() == 1) {
            return running.getFirst().name();
        }
        return as.isEmpty() ? name : as.getLast().name();
    }

    static List<String> plus(List<String> a, String b) {
        var out = new java.util.ArrayList<String>(a);
        out.add(b);
        return List.copyOf(out);
    }

    static List<String> plus(List<String> a, List<String> b) {
        var out = new java.util.ArrayList<String>(a);
        out.addAll(b);
        return List.copyOf(out);
    }

    /** Whether the running TUI holds a main-agent question (spec 055), for Tab completion. */
    static volatile java.util.function.BooleanSupplier mainHeld = () -> false;
    /** {@code /copy}'s choices (spec 068): {@code code}, then the kept code blocks' numbers, newest first. */
    static volatile java.util.function.Supplier<List<String>> copyChoices = List::of;

    /** The hosts, suffixes and ranges named in both rules files, for {@code /network remove}. */
    private static List<String> ruleTargets(Session s) {
        EgressProxy p = s == null ? null : s.proxy();
        if (p == null) {
            return List.of();
        }
        var out = new java.util.LinkedHashSet<String>();
        for (RulesFile f : List.of(p.rules().general(), p.rules().project())) {
            for (Rule r : f.rules()) {
                String[] w = r.line().split("\\s+", 2);
                if (w.length == 2) {
                    out.add(w[1]);
                }
            }
        }
        return List.copyOf(out);
    }

    /** The running session, for Tab completion of the user's own commands. */
    static volatile Session current;
}
