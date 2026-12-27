package dev.jharness.security;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import dev.jharness.config.Glob;
import java.io.BufferedWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Supplier;

/** JHarness's own answers to the questions in a file made by compare.ts, one line each, in order. */
public final class Answers {
    interface Lines {
        void write(String line) throws java.io.IOException;
    }

    static List<String> strings(JsonNode n) {
        List<String> out = new ArrayList<>();
        n.forEach(x -> out.add(x.asText()));
        return out;
    }

    static String tried(Supplier<String> s) {
        try {
            return s.get();
        } catch (Workspace.PathException e) {
            return "no: " + e.getMessage();
        } catch (RuntimeException e) {
            return "error";
        }
    }

    public static void main(String[] args) throws Exception {
        JsonNode in = new ObjectMapper().readTree(Path.of(args[0]).toFile());
        try (BufferedWriter file = Files.newBufferedWriter(Path.of(args[1]), StandardCharsets.UTF_8)) {
            Lines out = line -> file.write(line.substring(0, line.length() - 1).replace("\n", "\\n") + "\n");
            for (JsonNode q : in.get("lists")) {
                List<String> globs = strings(q.get("globs"));
                DenyList d;
                DenyList only;
                try {
                    d = DenyList.withCase(globs, q.get("ignoreCase").asBoolean());
                    only = DenyList.only(globs);
                } catch (RuntimeException e) {
                    out.write("bad glob\n");
                    continue;
                }
                StringBuilder b = new StringBuilder("rg " + d.ripgrepGlobs() + " " + d.ripgrepGlobsInMount() + " ");
                String folder = q.get("folder").asText();
                for (String p : strings(q.get("paths"))) {
                    b.append(d.denied(p) ? 1 : 0)
                            .append(only.denied(p) ? 1 : 0)
                            .append(d.deniedInWorkspace(p, x -> true) ? 1 : 0)
                            .append(d.deniedInWorkspace(p, x -> x.length() % 2 == 0) ? 1 : 0)
                            .append(only.deniedInWorkspace(p, x -> true) ? 1 : 0)
                            .append(d.inBuildFolder(p, x -> true) ? 1 : 0)
                            .append(d.namesEntry(folder, p, true) ? 1 : 0)
                            .append(d.namesEntry(folder, p, false) ? 1 : 0);
                    b.append(tried(() -> d.deniedEntry(Path.of(p)) ? "1" : "0")).append(' ');
                }
                out.write(b.append('\n').toString());
            }
            // Each glob by itself, as the JDK reads it where that has no line break and takes no minutes, else as Glob does.
            for (JsonNode q : in.get("globs")) {
                String glob = q.get("glob").asText();
                Glob ours;
                try {
                    ours = Glob.of(glob, q.get("ignoreCase").asBoolean());
                } catch (RuntimeException e) {
                    out.write("bad glob\n");
                    continue;
                }
                java.nio.file.PathMatcher jdk = q.get("jdk").asBoolean()
                        ? java.nio.file.FileSystems.getDefault().getPathMatcher("glob:" + glob)
                        : null;
                StringBuilder b = new StringBuilder();
                for (String p : strings(q.get("paths"))) {
                    b.append(jdk != null ? jdk.matches(Path.of(p)) ? 1 : 0 : ours.matches(p) ? 1 : 0);
                }
                out.write(b.append('\n').toString());
            }
            for (String s : strings(in.get("checks"))) {
                String said = "valid";
                try {
                    Glob.check(s);
                } catch (java.util.regex.PatternSyntaxException e) {
                    said = Glob.why(e);
                }
                out.write(said + "\n");
            }
            for (String s : strings(in.get("names"))) {
                out.write(Spelling.key(s) + "|" + DenyList.fold(s) + "|" + Spelling.inAnyProjectFolder(s) + "|"
                        + Spelling.inProjectFolder(s) + "\n");
            }
            for (JsonNode q : in.get("policies")) {
                List<Path> mounts = strings(q.get("mounts")).stream().map(Path::of).toList();
                FilePolicy p = new FilePolicy(
                        new Workspace(Path.of(q.get("workspace").asText())),
                        mounts,
                        strings(q.get("deny")),
                        Path.of(q.get("home").asText()));
                for (String x : strings(q.get("paths"))) {
                    for (java.util.function.Function<String, FilePolicy.Target> call :
                            List.<java.util.function.Function<String, FilePolicy.Target>>of(
                                    p::read, p::write, p::stage, p::delete)) {
                        out.write(tried(() -> {
                                    FilePolicy.Target t = call.apply(x);
                                    return t.path() + " " + t.display() + " " + t.relative() + " " + t.mounted();
                                })
                                + "\n");
                    }
                    out.write(p.hidden(x) + " " + p.keepsFolder(x) + " " + p.givenInBuildFolder(x) + " "
                            + tried(() -> "" + p.readsPlain(Path.of(x))) + "\n");
                }
            }
        }
    }
}
