package dev.jharness.lsp;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.regex.Pattern;

/** What the host's search gives a rename, by walking a small workspace; hidden folders and node_modules are left out. */
record WordSearch(Path root) implements CodeEdits.Project {

    static WordSearch in(Path root) {
        return new WordSearch(root);
    }

    private static String read(Path f) {
        try {
            return Files.readString(f);
        } catch (IOException e) {
            return null;
        }
    }

    @Override
    public CodeEdits.Uses uses(String word) {
        Pattern p = Pattern.compile("(?<![\\w$])" + Pattern.quote(word) + "(?![\\w$])");
        try (var walk = Files.walk(root)) {
            return new CodeEdits.Uses(
                    walk.filter(f -> !f.startsWith(root.resolve("node_modules"))
                                    && !root.relativize(f).toString().startsWith("."))
                            .filter(Files::isRegularFile)
                            .filter(f -> {
                                String text = read(f);
                                return text != null && p.matcher(text).find();
                            })
                            .sorted()
                            .toList(),
                    List.of(),
                    true);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
