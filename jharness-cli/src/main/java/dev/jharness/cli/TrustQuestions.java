package dev.jharness.cli;

import java.nio.file.Path;
import java.util.List;
import org.jline.reader.EndOfFileException;
import org.jline.reader.LineReader;
import org.jline.reader.UserInterruptException;

/** Part of {@link Tui} (spec 105). */
final class TrustQuestions {

    private final Tui tui;

    TrustQuestions(Tui tui) {
        this.tui = tui;
    }

    /** Spec 067: reads an answer such as y or n, which stays out of the prompt's history. */
    private String answerLine(String prompt) {
        Object history = tui.reader.getVariable(LineReader.DISABLE_HISTORY);
        tui.reader.setVariable(LineReader.DISABLE_HISTORY, true);
        try {
            return tui.reader.readLine(prompt);
        } finally {
            tui.reader.setVariable(LineReader.DISABLE_HISTORY, history == null ? false : history);
        }
    }

    /** The trust question (AC-01, AC-02); end of input means no. */
    boolean askTrust(Path workspace) {
        return askTrust(workspace, List.of());
    }

    /** The trust question, listing the tools the project defines (spec 028, D-066). */
    boolean askTrust(Path workspace, List<dev.jharness.process.ToolDefinitions.ProjectTool> tools) {
        return askTrust(workspace, tools, List.of());
    }

    /** The trust question, listing the project's tools and its hooks (specs 028, 034). */
    boolean askTrust(Path workspace, List<dev.jharness.process.ToolDefinitions.ProjectTool> tools, List<String> hooks) {
        return askTrust(workspace, tools, hooks, List.of());
    }

    /** The trust question, listing the project's tools, hooks and skills (specs 028, 034, 122). */
    boolean askTrust(
            Path workspace,
            List<dev.jharness.process.ToolDefinitions.ProjectTool> tools,
            List<String> hooks,
            List<String> skills) {
        return askTrust(workspace, tools, hooks, skills, List.of());
    }

    /** The trust question, listing the project's tools, hooks, skills and plugins with the api each asks for (spec 128). */
    boolean askTrust(
            Path workspace,
            List<dev.jharness.process.ToolDefinitions.ProjectTool> tools,
            List<String> hooks,
            List<String> skills,
            List<String> plugins) {
        tui.out.println(tui.wrap("Do you trust " + workspace + "?"));
        tui.out.println(
                tui.wrap(
                        "Trusting it lets its .jharness/settings.json loosen JHarness rules (permission mode, sandbox limits, mounts, models)."));
        if (!tools.isEmpty()) {
            tui.out.println(tui.wrap("It also lets JHarness run the tools the project defines in .jharness/tools/:"));
            tools.forEach(t -> tui.out.println(tui.wrap("  " + t.line())));
        }
        if (!hooks.isEmpty()) {
            tui.out.println(tui.wrap("It also runs the project's hooks on every api call (.jharness/hooks/): "
                    + String.join(", ", hooks)));
        }
        if (!skills.isEmpty()) {
            tui.out.println(tui.wrap(
                    "It also gives the agent the project's skills, instructions it may follow (.jharness/skills/): "
                            + String.join(", ", skills)));
        }
        if (!plugins.isEmpty()) {
            tui.out.println(tui.wrap(
                    "It also runs the project's plugins on the session's events (.jharness/plugins/); their api calls follow your mode: "
                            + String.join("; ", plugins)));
        }
        tui.out.println(tui.wrap("Untrusted projects can only make JHarness stricter."));
        tui.out.flush();
        while (true) {
            String a;
            try {
                a = answerLine("[y] trust  [n] don't trust: ");
            } catch (UserInterruptException | EndOfFileException e) {
                return false;
            }
            switch (a.strip().toLowerCase(java.util.Locale.ROOT)) {
                case "y", "yes" -> {
                    return true;
                }
                case "n", "no" -> {
                    return false;
                }
                default -> {
                    tui.out.println("Please answer y or n.");
                    tui.out.flush();
                }
            }
        }
    }

    /**
     * A trusted project's tool files are new or changed since the user confirmed them (D-066).
     *
     * @return true to use the project's tools this session
     */
    boolean askProjectTools(List<dev.jharness.process.ToolDefinitions.ProjectTool> changed) {
        tui.out.println(
                tui.wrap("This project's tools are new or changed since you last confirmed them (.jharness/tools/):"));
        changed.forEach(t -> tui.out.println(tui.wrap("  " + t.line())));
        tui.out.flush();
        while (true) {
            String a;
            try {
                a = answerLine("Use the project's tools this session? [y] yes  [n] no, only mine: ");
            } catch (UserInterruptException | EndOfFileException e) {
                return false;
            }
            switch (a.strip().toLowerCase(java.util.Locale.ROOT)) {
                case "y", "yes" -> {
                    return true;
                }
                case "n", "no" -> {
                    return false;
                }
                default -> {
                    tui.out.println("Please answer y or n.");
                    tui.out.flush();
                }
            }
        }
    }
}
