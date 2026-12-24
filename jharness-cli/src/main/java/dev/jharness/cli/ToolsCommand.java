package dev.jharness.cli;

import dev.jharness.process.Executables;
import dev.jharness.process.ToolDefinition;
import dev.jharness.process.ToolDefinitions;
import dev.jharness.security.TrustStore;
import java.io.PrintStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;
import picocli.CommandLine.Parameters;
import picocli.CommandLine.ParentCommand;

/**
 * {@code jharness tools [list|show NAME|check|reset [NAME]|update [NAME]]} (spec 028, D-066; update: spec 149, D-184). Exit codes: 0; 1 when
 * {@code check} finds a broken file; 2 for a bad argument.
 */
@Command(
        name = "tools",
        mixinStandardHelpOptions = true,
        description = {
            "List, show, check, reset or update the tool definitions.",
            "They are kept in ~/.jharness/tools/ and in the project's .jharness/tools/."
        })
final class ToolsCommand implements Callable<Integer>, HelpLayout.Actions {

    /** The help's actions (spec 087). */
    static final List<String[]> ACTIONS = List.of(
            new String[] {"list", "Each tool, where it comes from and whether it runs here. The default."},
            new String[] {"show NAME", "The tool's definition in use."},
            new String[] {"check", "Check every tool file and say what is wrong."},
            new String[] {"reset [NAME]", "Write the shipped definition again: of NAME, or of every shipped tool."},
            new String[] {
                "update [NAME]",
                "Add the shipped operations your file lacks, keeping your changes: of NAME, or of every shipped tool."
            });

    @ParentCommand
    Main parent;

    @Parameters(index = "0", arity = "0..1", paramLabel = "ACTION", description = "list, show, check, reset or update")
    String verb = "list";

    @Parameters(index = "1", arity = "0..1", paramLabel = "NAME", description = "The tool to show, reset or update.")
    String arg;

    @Option(names = "--cwd", paramLabel = "DIR", description = "Workspace folder (default: the current folder).")
    Path cwd;

    @Option(
            names = "--home",
            hidden = true,
            paramLabel = "DIR",
            description = "Tests only: use DIR instead of the home folder.")
    Path home;

    @Override
    public List<String[]> actions() {
        return ACTIONS;
    }

    @Override
    public Integer call() {
        PrintStream out = parent.out;
        PrintStream err = parent.err;
        Path h = home != null ? home : parent.home != null ? parent.home : Path.of(System.getProperty("user.home"));
        Path c = cwd != null ? cwd : parent.cwd;
        Path ws = (c != null ? c : Path.of("")).toAbsolutePath().normalize();
        String unnamed = Main.unnamedFolder(h, ws);
        if (unnamed != null) {
            err.println("jharness: " + TerminalSafe.escape(unnamed));
            return 2;
        }
        List<Path> seeded = ToolDefinitions.seed(h);
        if (!seeded.isEmpty()) {
            out.println("Wrote the shipped tools to "
                    + TerminalSafe.escape(ToolDefinitions.userFolder(h).toString()) + ".");
        }
        boolean trusted =
                Files.isDirectory(ws) && TrustStore.load(h).trusted(ws).orElse(false);
        List<ToolDefinitions.Writes> writes = serverWrites(h);
        switch (verb) {
            case "list" -> {
                if (arg != null) {
                    return usage(err);
                }
                ToolDefinitions t = ToolDefinitions.load(h, ws, trusted, writes);
                if (t.tools().isEmpty() && t.errors().isEmpty()) {
                    out.println("No tools. Add NAME.json files to "
                            + TerminalSafe.escape(ToolDefinitions.userFolder(h).toString())
                            + ", or run jharness tools reset to write the shipped ones.");
                }
                // One row per tool, columns as wide as their longest value (spec 045).
                TextTable table = new TextTable("NAME", "SOURCE", "EXECUTABLE", "STATUS", "OPERATIONS");
                List<String> differs = new java.util.ArrayList<>();
                for (ToolDefinition d : t.tools().values()) {
                    String where = d.source() == ToolDefinition.Source.PROJECT ? "project" : "user";
                    boolean found = Executables.resolve(d.executable(), ws).isPresent();
                    table.row(
                            d.name(),
                            where,
                            d.executable(),
                            found ? "ok" : "not found on PATH",
                            String.join(", ", d.operations().keySet()));
                    if (d.source() == ToolDefinition.Source.USER && ToolDefinitions.differsFromDefault(h, d.name())) {
                        differs.add(d.name());
                    }
                }
                t.errors().keySet().forEach(n -> table.row(n, "", "", "broken", ""));
                if (!t.tools().isEmpty() || !t.errors().isEmpty()) {
                    table.lines().forEach(out::println);
                }
                if (!differs.isEmpty()) {
                    out.println("Differs from the shipped default: " + TerminalSafe.escape(String.join(", ", differs))
                            + " (jharness tools reset NAME writes it again).");
                }
                t.errors().forEach((n, e) -> out.println(TerminalSafe.escape(n + " is broken: " + e)));
                if (!trusted && !ToolDefinitions.describeProject(h, ws).isEmpty()) {
                    out.println(
                            "This project defines tools in .jharness/tools/; they count once you trust the project.");
                }
                return 0;
            }
            case "show" -> {
                if (arg == null) {
                    return usage(err);
                }
                ToolDefinitions t = ToolDefinitions.load(h, ws, trusted, writes);
                ToolDefinition d = t.get(arg);
                if (d == null) {
                    if (ToolDefinitions.DEFAULTS.contains(arg)) {
                        out.println("# " + arg + " is not in use; the shipped default:");
                        out.print(TerminalSafe.text(ToolDefinitions.defaultText(arg)));
                        return 0;
                    }
                    err.println("jharness tools: no tool " + TerminalSafe.escape(arg)
                            + (t.errors().containsKey(arg)
                                    ? ": " + TerminalSafe.escape(t.errors().get(arg))
                                    : ""));
                    return 2;
                }
                Path f = d.source() == ToolDefinition.Source.PROJECT
                        ? ToolDefinitions.projectFolder(ws).resolve(arg + ".json")
                        : ToolDefinitions.userFolder(h).resolve(arg + ".json");
                out.println("# " + TerminalSafe.escape(f.toString()));
                try {
                    out.print(TerminalSafe.text(Files.readString(f)));
                } catch (java.io.IOException e) {
                    err.println(
                            "jharness tools: cannot read " + TerminalSafe.escape(f.toString()) + ": " + e.getMessage());
                    return 2;
                }
                return 0;
            }
            case "check" -> {
                if (arg != null) {
                    return usage(err);
                }
                ToolDefinitions user = ToolDefinitions.load(h, ws, false, writes);
                int broken = user.errors().size();
                user.errors().values().forEach(e -> out.println(TerminalSafe.escape(e)));
                for (var p : ToolDefinitions.describeProject(h, ws)) {
                    if (p.error() != null) {
                        broken++;
                        out.println(TerminalSafe.escape(p.error()));
                    }
                }
                out.println(broken == 0 ? "All tool files are valid." : broken + " tool file(s) have problems.");
                return broken == 0 ? 0 : 1;
            }
            case "reset" -> {
                List<String> names = arg == null ? ToolDefinitions.DEFAULTS : List.of(arg);
                for (String n : names) {
                    if (!ToolDefinitions.DEFAULTS.contains(n)) {
                        err.println("jharness tools: " + TerminalSafe.escape(n) + " is not a shipped tool (shipped: "
                                + String.join(", ", ToolDefinitions.DEFAULTS) + ")");
                        return 2;
                    }
                    out.println("Wrote "
                            + TerminalSafe.escape(ToolDefinitions.reset(h, n).toString()) + ".");
                }
                return 0;
            }
            case "update" -> {
                List<String> names = arg == null ? ToolDefinitions.DEFAULTS : List.of(arg);
                if (arg != null && !ToolDefinitions.DEFAULTS.contains(arg)) {
                    err.println("jharness tools: " + TerminalSafe.escape(arg) + " is not a shipped tool (shipped: "
                            + String.join(", ", ToolDefinitions.DEFAULTS) + ")");
                    return 2;
                }
                int failed = 0;
                for (String n : names) {
                    ToolDefinitions.Update u = ToolDefinitions.update(h, n);
                    String f = TerminalSafe.escape(u.file().toString());
                    if (u.error() != null) {
                        failed++;
                        err.println("jharness tools: " + f + " was not changed: " + TerminalSafe.escape(u.error()));
                    } else if (u.replaced()) {
                        out.println("Wrote the shipped " + f
                                + (u.added().isEmpty() ? "" : " (new: " + String.join(", ", u.added()) + ")")
                                + "; it had no changes of yours.");
                    } else if (u.added().isEmpty()) {
                        out.println(f + " already has every shipped operation.");
                    } else {
                        out.println("Added " + String.join(", ", u.added()) + " to " + f
                                + "; your other changes are kept.");
                    }
                }
                return failed == 0 ? 0 : 1;
            }
            default -> {
                return usage(err);
            }
        }
    }

    private static int usage(PrintStream err) {
        err.println("jharness tools: usage: jharness tools [list | show NAME | check | reset [NAME] | update [NAME]]");
        return 2;
    }

    /**
     * Review S2 of PR #308: the folders the user's MCP and language servers may write, as the session counts them, so
     * {@code check} refuses the same {@code reads} entries; none when the settings don't parse (the session wouldn't start).
     */
    static List<ToolDefinitions.Writes> serverWrites(Path home) {
        try {
            dev.jharness.config.Settings s = dev.jharness.config.Settings.load(home);
            return ToolDefinitions.serverWrites(s.mcp(), s.languageServers());
        } catch (dev.jharness.config.ConfigException e) {
            return List.of();
        }
    }
}
