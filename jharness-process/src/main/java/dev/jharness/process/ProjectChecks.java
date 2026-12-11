package dev.jharness.process;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

import dev.jharness.security.Workspace;

/**
 * Checks of project files that a tool reads as instructions (spec 118). A requirements file and a
 * {@code .yarnrc.yml} are project content, possibly from a repository the user hasn't read; each can
 * turn an install into running code, which the tool's flags and variables don't stop.
 */
final class ProjectChecks {

    /** The largest requirements file read. */
    static final int MAX_REQUIREMENTS = 1 << 20;

    private static final String NAME = "[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?";
    private static final String EXTRAS = "\\[\\s*(?:" + NAME + "(?:\\s*,\\s*" + NAME + ")*)?\\s*\\]";
    private static final String SPEC = "(?:===|==|!=|~=|<=|>=|<|>)\\s*[A-Za-z0-9.*+!_-]+";
    private static final String SPECS = SPEC + "(?:\\s*,\\s*" + SPEC + ")*";
    /** Environment markers: names, quoted values, comparisons and parentheses; never {@code @ / \ : $}. */
    private static final String MARKER = ";[A-Za-z0-9_.\\s'\"<>=!~(),*+-]*";
    private static final String HASH = "--hash=(?:sha256|sha384|sha512):[0-9a-fA-F]{64,128}";
    /** One requirement by name: no option line, path, URL, direct reference or include. */
    static final Pattern REQUIREMENT = Pattern.compile("\\s*" + NAME + "\\s*(?:" + EXTRAS + ")?\\s*(?:" + SPECS + "|\\(\\s*" + SPECS + "\\s*\\))?\\s*(?:"
            + MARKER + ")?(?:\\s+" + HASH + ")*\\s*");
    private static final Pattern COMMENT = Pattern.compile("(^|\\s+)#.*$");
    private static final Pattern YARN_PLUGINS = Pattern.compile("(?m)^\\s*[\"']?plugins[\"']?\\s*:");

    private ProjectChecks() {}

    /**
     * Refuses a requirements file with anything but requirements by name (pip reads options such as
     * {@code --no-binary :all:}, {@code -e}, {@code --find-links}, {@code -r} and local paths from the file itself,
     * and those make it build source code).
     */
    static void pipRequirements(Workspace workspace, String file) {
        Path p;
        try {
            p = workspace.resolve(file);
        } catch (RuntimeException e) {
            throw new OperationException(e.getMessage());
        }
        if (!Files.isRegularFile(p)) {
            throw new OperationException(file + " is not a file in the project");
        }
        String text;
        try {
            if (Files.size(p) > MAX_REQUIREMENTS) {
                throw new OperationException(file + " is larger than 1 MB");
            }
            text = Files.readString(p, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new OperationException("cannot read " + file + ": " + e.getMessage());
        }
        String err = requirementsError(text);
        if (err != null) {
            throw new OperationException(file + " " + err + ". pip installs only packages named in it, with versions, extras, markers and"
                    + " --hash: options (such as --no-binary, -e, --find-links, -r), paths and URLs would make it build code");
        }
    }

    /** Why the requirements text isn't only requirements by name, or null. */
    static String requirementsError(String text) {
        List<String> lines = new ArrayList<>();
        List<Integer> numbers = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        int first = 0;
        String[] raw = text.split("\r?\n", -1);
        for (int i = 0; i < raw.length; i++) {
            String l = raw[i];
            if (cur.isEmpty()) {
                first = i + 1;
            }
            if (l.endsWith("\\")) {
                cur.append(l, 0, l.length() - 1).append(' ');
                continue;
            }
            cur.append(l);
            lines.add(cur.toString());
            numbers.add(first);
            cur.setLength(0);
        }
        if (!cur.isEmpty()) {
            lines.add(cur.toString());
            numbers.add(first);
        }
        for (int i = 0; i < lines.size(); i++) {
            String l = COMMENT.matcher(lines.get(i)).replaceFirst("");
            if (l.isBlank()) {
                continue;
            }
            if (!REQUIREMENT.matcher(l).matches()) {
                String shown = l.strip();
                return "line " + numbers.get(i) + " is not a requirement by name (\"" + (shown.length() > 80 ? shown.substring(0, 80) + "…" : shown) + "\")";
            }
        }
        return null;
    }

    /** Refuses a project whose {@code .yarnrc.yml} loads Yarn plugins: Yarn runs them as soon as it starts, before any flag applies. */
    static void yarnPlugins(Workspace workspace) {
        yarnPlugins(workspace, workspace.root());
    }

    /** As above, for the {@code .yarnrc.yml} in folder {@code dir} of the workspace (spec 150). */
    static void yarnPlugins(Workspace workspace, Path dir) {
        Path rc = dir.resolve(".yarnrc.yml");
        if (!Files.exists(rc)) {
            return;
        }
        String name = workspace.relative(dir).equals(".") ? ".yarnrc.yml" : workspace.relative(dir) + "/.yarnrc.yml";
        String text;
        try {
            if (Files.size(rc) > MAX_REQUIREMENTS) {
                throw new OperationException(name + " is larger than 1 MB");
            }
            text = Files.readString(rc, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new OperationException("cannot read " + name + ": " + e.getMessage());
        }
        if (YARN_PLUGINS.matcher(text).find()) {
            throw new OperationException("the project's " + name + " loads Yarn plugins, which run as soon as yarn starts; JHarness doesn't run them."
                    + " Run yarn yourself, or remove the plugins");
        }
    }
}
