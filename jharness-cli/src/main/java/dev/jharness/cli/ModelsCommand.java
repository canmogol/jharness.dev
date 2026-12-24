package dev.jharness.cli;

import dev.jharness.agent.Session;
import dev.jharness.config.ConfigException;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.events.SessionLog;
import dev.jharness.net.EgressProxy;
import dev.jharness.net.NetworkRules;
import dev.jharness.net.Rule;
import dev.jharness.net.RulesEditor;
import dev.jharness.net.RulesFile;
import dev.jharness.net.http.HttpClients;
import dev.jharness.net.models.LocalModel;
import dev.jharness.net.models.LocalModels;
import dev.jharness.net.models.ModelStore;
import dev.jharness.security.Prompter;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;
import picocli.CommandLine.Parameters;
import picocli.CommandLine.ParentCommand;

/**
 * {@code jharness models [list|pull NAME|remove NAME]} (spec 075, AC-02): the models the local action reviewer (Laya) and
 * dictation (Whisper, spec 111) use.
 * A pull asks first, adds the allow rules it needs to {@code ~/.jharness/network.rules}, and downloads through the
 * egress proxy. Its events go to a log in the models folder ({@code jharness log --cwd ~/.cache/jharness/models}).
 * Exit codes: 0; 1 when a download fails; 2 for a bad argument or a refused question.
 */
@Command(
        name = "models",
        mixinStandardHelpOptions = true,
        description = {"List, download or remove the local models.", "They are kept in ~/.cache/jharness/models/."})
final class ModelsCommand implements Callable<Integer>, HelpLayout.Actions {

    /** The help's actions (spec 087). */
    static final List<String[]> ACTIONS = List.of(
            new String[] {"list", "Each model, its size and license, and whether it is downloaded. The default."},
            new String[] {"pull NAME", "Download the model, after asking; --yes skips the question."},
            new String[] {"remove NAME", "Delete the model."});

    @ParentCommand
    Main parent;

    @Parameters(index = "0", arity = "0..1", paramLabel = "ACTION", description = "list, pull or remove")
    String verb = "list";

    @Parameters(index = "1", arity = "0..1", paramLabel = "NAME", description = "The model to pull or remove.")
    String name;

    @Option(names = "--yes", description = "Download without asking.")
    boolean yes;

    @Option(
            names = "--home",
            hidden = true,
            paramLabel = "DIR",
            description = "Tests only: use DIR instead of the home folder.")
    Path home;

    @Option(
            names = "--url",
            hidden = true,
            paramLabel = "URL",
            description = "Tests only: download from URL instead of the pinned address.")
    String url;

    @Override
    public List<String[]> actions() {
        return ACTIONS;
    }

    @Override
    public Integer call() {
        PrintStream out = parent.out;
        PrintStream err = parent.err;
        Path h = home != null ? home : parent.home != null ? parent.home : Path.of(System.getProperty("user.home"));
        String unnamed = Main.unnamedFolder(h, null);
        if (unnamed != null) {
            err.println("jharness: " + TerminalSafe.escape(unnamed));
            return 2;
        }
        ModelStore store = new ModelStore(ModelStore.folder(h));
        switch (verb) {
            case "list" -> {
                if (name != null) {
                    return usage(err);
                }
                TextTable t = new TextTable("NAME", "SIZE", "LICENSE", "STATUS", "DESCRIPTION");
                for (LocalModel m : LocalModels.all()) {
                    t.row(
                            m.name(),
                            m.size(),
                            m.license(),
                            store.present(m) ? "downloaded" : "not downloaded",
                            m.description());
                }
                t.lines().forEach(out::println);
                out.println("Folder: " + store.folder() + ". Download one with jharness models pull NAME.");
                return 0;
            }
            case "pull", "remove" -> {
                if (name == null) {
                    return usage(err);
                }
                LocalModel m = LocalModels.find(name).orElse(null);
                if (m == null) {
                    err.println("jharness models: no model " + name + " (known: "
                            + String.join(
                                    ", ",
                                    LocalModels.all().stream()
                                            .map(LocalModel::name)
                                            .toList()) + ")");
                    return 2;
                }
                return verb.equals("pull")
                        ? pull(h, store, url == null ? m : withUrl(m, url), out, err)
                        : remove(h, store, m, out, err);
            }
            default -> {
                return usage(err);
            }
        }
    }

    private int pull(Path h, ModelStore store, LocalModel m, PrintStream out, PrintStream err) {
        if (store.present(m)) {
            out.println(m.name() + " is already downloaded: " + store.path(m));
            return 0;
        }
        if (parent.offline) {
            err.println("jharness models: offline mode downloads nothing; run without --offline");
            return 2;
        }
        Path rulesPath = Session.generalNetworkRules(h);
        RulesFile rules;
        try {
            rules = RulesFile.load(rulesPath);
        } catch (ConfigException e) {
            err.println("jharness models: " + e.getMessage());
            return 2;
        }
        List<String> missing = ModelStore.missingRules(rules);
        out.println("Download " + m.name() + ": " + m.description() + ".");
        out.println("  " + m.size() + ", license " + m.license() + ", from " + m.source());
        out.println("  to " + store.path(m) + ", through the egress proxy; the SHA-256 is checked.");
        if (!missing.isEmpty()) {
            out.println("  This adds to " + rulesPath + ": "
                    + String.join(", ", missing.stream().map(x -> "allow " + x).toList()));
        }
        if (!yes) {
            Boolean answer = ask(out, "Download? [y/N] ");
            if (answer == null) {
                err.println("jharness models: no terminal to ask on; run with --yes to download");
                return 2;
            }
            if (!answer) {
                out.println("Nothing downloaded.");
                return 2;
            }
        }
        String id = EventBus.newSessionId();
        EventBus bus = new EventBus(id);
        Origin o = Origin.main(0);
        Progress progress = new Progress(parent.rawErr, onTerminal(), m.bytes());
        try (SessionLog log = SessionLog.open(h, java.nio.file.Files.createDirectories(store.folder()), id)) {
            bus.subscribe(log);
            bus.publish(
                    o,
                    "session.started",
                    Json.object().put("workspace", store.folder().toString()));
            for (String x : missing) {
                String line = RulesEditor.add(rulesPath, Rule.Action.ALLOW, x);
                bus.publish(
                        o,
                        "network.rule_added",
                        Json.object()
                                .put("file", rulesPath.toString())
                                .put("line", line)
                                .put("reason", "jharness models pull " + m.name()));
            }
            EgressProxy proxy = EgressProxy.start(
                    () -> new NetworkRules(RulesFile.load(rulesPath), RulesFile.empty(rulesPath), false, List.of()),
                    Prompter.none(),
                    bus,
                    () -> o,
                    rulesPath);
            try {
                HttpClients.useProxy(proxy.address(), proxy.credentials());
                Path p = store.pull(m, HttpClients.create(), bus, o, progress::update);
                progress.done();
                out.println("Downloaded " + m.name() + " to " + p + ".");
                out.println(
                        m.equals(LocalModels.WHISPER_BASE_EN)
                                ? "Press Ctrl+G (or the key in ui.dictationKey) on the prompt to dictate; it needs whisper.cpp's whisper-cli on PATH (brew install whisper-cpp on macOS)."
                                : "Turn on the local reviewer in ~/.jharness/settings.json: \"reviewer\": {\"enabled\": true, \"model\": \"local\"}");
                return 0;
            } finally {
                HttpClients.stopProxy(proxy.address());
                proxy.close();
            }
        } catch (IOException | ConfigException | RuntimeException e) {
            progress.done();
            err.println("jharness models: " + m.name() + " was not downloaded: " + e.getMessage());
            return 1;
        }
    }

    private int remove(Path h, ModelStore store, LocalModel m, PrintStream out, PrintStream err) {
        String id = EventBus.newSessionId();
        EventBus bus = new EventBus(id);
        try {
            if (!store.present(m) && !java.nio.file.Files.exists(store.path(m))) {
                out.println(m.name() + " is not downloaded.");
                return 0;
            }
            try (SessionLog log = SessionLog.open(h, store.folder(), id)) {
                bus.subscribe(log);
                bus.publish(
                        Origin.main(0),
                        "session.started",
                        Json.object().put("workspace", store.folder().toString()));
                store.remove(m, bus, Origin.main(0));
            }
            out.println("Removed " + m.name() + ".");
            return 0;
        } catch (IOException e) {
            err.println("jharness models: cannot remove " + m.name() + ": " + e.getMessage());
            return 1;
        }
    }

    /** A y/n answer from the terminal; null when there is none. */
    // System.console() is never null on JDK 22 and later, but the null check costs nothing in a native image.
    @SuppressWarnings("SystemConsoleNull")
    private Boolean ask(PrintStream out, String question) {
        try {
            if (parent.terminal != null) {
                out.print(question);
                out.flush();
                StringBuilder sb = new StringBuilder();
                int c;
                while ((c = parent.terminal.reader().read()) >= 0 && c != '\n' && c != '\r') {
                    sb.append((char) c);
                }
                return sb.toString().strip().equalsIgnoreCase("y");
            }
            java.io.Console console = System.console();
            if (console == null || !console.isTerminal()) {
                return null;
            }
            String line = console.readLine("%s", question);
            return line != null && line.strip().equalsIgnoreCase("y");
        } catch (IOException e) {
            return null;
        }
    }

    /** Whether the progress line can redraw itself: a test's terminal, or the system's. */
    // System.console() is never null on JDK 22 and later, but the null check costs nothing in a native image.
    @SuppressWarnings("SystemConsoleNull")
    private boolean onTerminal() {
        if (parent.terminal != null) {
            return true;
        }
        java.io.Console console = System.console();
        return console != null && console.isTerminal();
    }

    private static LocalModel withUrl(LocalModel m, String url) {
        return new LocalModel(m.name(), m.file(), url, m.sha256(), m.bytes(), m.license(), m.source(), m.description());
    }

    private static int usage(PrintStream err) {
        err.println("usage: jharness models [list | pull NAME [--yes] | remove NAME]");
        return 2;
    }
}
