package dev.jharness.agent;

import dev.jharness.sandbox.AgentIsolate;
import dev.jharness.security.DenyList;
import dev.jharness.security.UserFiles;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Pattern;

/**
 * Spec 079: the functions the model writes, {@code NAME.js} in {@code ~/.jharness/functions/} and, in a trusted project,
 * {@code .jharness/functions/}. A file's first line is a {@code //} description; the rest declares {@code function NAME(…)}.
 * A project function hides a user one of the same name. The folders are read again when a file in them changed, so a
 * function saved or edited by hand is in the next block.
 */
public final class FunctionLibrary {

    static final Pattern NAME = Pattern.compile("[a-z][A-Za-z0-9]{0,39}");
    static final int MAX_FILE_BYTES = 16 * 1024;
    static final int MAX_FUNCTIONS = 50;
    static final int MAX_DESCRIPTION = 200;

    /** One loaded function. {@code signature} is its {@code function NAME(…)} line. */
    public record Function(String name, String scope, String description, String signature, Path file, String code) {

        /** How the system prompt shows it: {@code fn.files(glob) — Lists files}. */
        public String line() {
            return call() + " — " + description;
        }

        /** Spec 081: the call, {@code fn.files(glob)}. */
        public String call() {
            String params = signature.substring(signature.indexOf('('));
            int close = params.indexOf(')');
            return "fn." + name + (close >= 0 ? params.substring(0, close + 1) : "()");
        }

        /** The path as the model and the user see it. */
        public String shown() {
            return (scope.equals("user") ? "~/.jharness/functions/" : ".jharness/functions/") + name + ".js";
        }
    }

    private final Path userDir;
    private final Path projectDir;
    private Map<String, Function> functions = Map.of();
    private Map<String, String> errors = Map.of();
    /** The files the deny list names, apart from {@link #errors}, which the agent reads too. */
    private Map<String, String> denied = Map.of();

    private final DenyList deny;
    private String stamp;

    FunctionLibrary(Path home, Path workspace, boolean trusted, DenyList deny) {
        this.deny = deny;
        this.userDir = userFolder(home);
        this.projectDir = trusted && !dev.jharness.config.ProjectFolder.isUsers(home, workspace, "functions")
                ? projectFolder(workspace)
                : null;
    }

    /** Whether the project's folder is behind a link now, so nothing in it loads. */
    private boolean linked() {
        return dev.jharness.config.ProjectFolder.link(projectDir) != null;
    }

    static Path userFolder(Path home) {
        return home.resolve(".jharness").resolve("functions");
    }

    static Path projectFolder(Path workspace) {
        return workspace.resolve(".jharness").resolve("functions");
    }

    /** The loaded functions by name, reading the folders again if a file changed. */
    public synchronized Map<String, Function> functions() {
        refresh();
        return functions;
    }

    /** Files that didn't load, by shown path, with the reason; not those the deny list names. */
    public synchronized Map<String, String> errors() {
        refresh();
        return errors;
    }

    /** As {@link #errors}, for the user: those the deny list names too. */
    public synchronized Map<String, String> allErrors() {
        refresh();
        Map<String, String> all = new TreeMap<>(errors);
        all.putAll(denied);
        return all;
    }

    /** What every block gets as {@code fn}. */
    public List<AgentIsolate.FunctionSource> sources() {
        return functions().values().stream()
                .map(f -> new AgentIsolate.FunctionSource(f.name(), f.code()))
                .toList();
    }

    /** The system prompt's section (AC-05); empty text when there are none. */
    public String prompt() {
        var fs = functions();
        StringBuilder b = new StringBuilder(
                "\n# Your functions\n\nFunctions you or the user saved earlier. Every block has them as fn.NAME(...); "
                        + "they return plain values, so chain them with each other and with array methods. Use one before writing the same code again, "
                        + "and save code worth reusing with api.saveFunction. api.functions() lists them with their files.\n\n");
        if (fs.isEmpty()) {
            return b.append("None saved yet.\n").toString();
        }
        fs.values().forEach(f -> b.append("- ").append(f.line()).append('\n'));
        return b.toString();
    }

    /** Lines for {@code /extensions functions}. */
    public List<String> describe() {
        List<String> l = new ArrayList<>();
        functions().values().forEach(f -> l.add("  " + f.line() + "  (" + f.shown() + ")"));
        return l;
    }

    private void refresh() {
        String now = stamp(userDir) + "|" + (projectDir == null ? "" : linked() ? "link" : stamp(projectDir));
        if (now.equals(stamp)) {
            return;
        }
        Map<String, Function> fs = new TreeMap<>();
        Map<String, String> errs = new TreeMap<>();
        Map<String, String> no = new TreeMap<>();
        read(userDir, "user", fs, errs, no);
        if (projectDir != null && !linked()) {
            read(projectDir, "project", fs, errs, no);
        }
        if (fs.size() > MAX_FUNCTIONS) {
            List<String> names = new ArrayList<>(fs.keySet());
            for (String n : names.subList(MAX_FUNCTIONS, names.size())) {
                errs.put(fs.remove(n).shown(), "more than " + MAX_FUNCTIONS + " functions; this one isn't loaded");
            }
        }
        functions = java.util.Collections.unmodifiableMap(fs);
        errors = java.util.Collections.unmodifiableMap(errs);
        denied = java.util.Collections.unmodifiableMap(no);
        stamp = now;
    }

    /** The folder's file names, sizes and times, so a change shows. */
    private static String stamp(Path dir) {
        if (!Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS)) {
            return "-";
        }
        // Spec 177: and the modes, so a chmod that fixes a refused function reloads it.
        StringBuilder b = new StringBuilder(UserFiles.mode(dir)).append('|');
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(dir, "*.js")) {
            List<Path> files = new ArrayList<>();
            ds.forEach(files::add);
            files.sort(null);
            for (Path f : files) {
                b.append(f.getFileName())
                        .append(':')
                        .append(Files.size(f))
                        .append(':')
                        .append(Files.getLastModifiedTime(f, LinkOption.NOFOLLOW_LINKS)
                                .toMillis())
                        .append(':')
                        .append(UserFiles.mode(f))
                        .append(';');
            }
        } catch (IOException e) {
            return "!";
        }
        return b.toString();
    }

    private void read(
            Path dir, String scope, Map<String, Function> fs, Map<String, String> errs, Map<String, String> no) {
        if (!Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS)) {
            return;
        }
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(dir, "*.js")) {
            for (Path f : ds) {
                String file = f.getFileName().toString();
                String name = file.substring(0, file.length() - 3);
                String shown = (scope.equals("user") ? "~/.jharness/functions/" : ".jharness/functions/") + file;
                if (DeniedDefinitions.of(deny, "functions", scope).names(file)) {
                    no.put(shown, DeniedDefinitions.WHY);
                    continue;
                }
                try {
                    if (!Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
                        throw new IOException("isn't a regular file");
                    }
                    if (Files.size(f) > MAX_FILE_BYTES) {
                        throw new IOException("is larger than 16 KB");
                    }
                    if (scope.equals("user")) {
                        // Spec 177, F-03: a function another user could change would run in every block.
                        UserFiles.check(dir, f);
                    }
                    fs.put(name, parse(name, scope, f, Files.readString(f, StandardCharsets.UTF_8)));
                } catch (IOException | RuntimeException e) {
                    errs.put(shown, e.getMessage());
                }
            }
        } catch (IOException e) {
            errs.put(dir.toString(), "can't be read: " + e.getMessage());
        }
    }

    /** Checks a function file's shape (AC-01); throws {@link IOException} with the reason. */
    static Function parse(String name, String scope, Path file, String text) throws IOException {
        if (!NAME.matcher(name).matches()) {
            throw new IOException("the name must be a lower-case letter, then letters and digits, at most 40");
        }
        String t = text.replace("\r\n", "\n");
        int nl = t.indexOf('\n');
        String first = (nl < 0 ? t : t.substring(0, nl)).strip();
        if (!first.startsWith("//") || first.substring(2).isBlank()) {
            throw new IOException("the first line must be a // comment that describes the function");
        }
        String description = first.substring(2).strip();
        if (description.length() > MAX_DESCRIPTION) {
            description = description.substring(0, MAX_DESCRIPTION) + "…";
        }
        var m = Pattern.compile("^\\s*function\\s+" + Pattern.quote(name) + "\\s*\\([^\\n]*", Pattern.MULTILINE)
                .matcher(t);
        if (!m.find()) {
            throw new IOException("it doesn't declare function " + name + "(…)");
        }
        String signature = m.group().strip();
        int brace = signature.indexOf('{');
        if (brace > 0) {
            signature = signature.substring(0, brace).strip();
        }
        return new Function(name, scope, description, signature, file, t);
    }
}
