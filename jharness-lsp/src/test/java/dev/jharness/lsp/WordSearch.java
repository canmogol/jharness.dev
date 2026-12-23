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

    @Override
    public List<Path> uses(String word) {
        Pattern p = Pattern.compile("(?<![\\w$])" + Pattern.quote(word) + "(?![\\w$])");
        try (var walk = Files.walk(root)) {
            return walk.filter(f -> !f.startsWith(root.resolve("node_modules"))
                            && !root.relativize(f).toString().startsWith("."))
                    .filter(Files::isRegularFile)
                    .filter(f -> {
                        String text = LspServer.read(f);
                        return text != null && p.matcher(text).find();
                    })
                    .sorted()
                    .toList();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Override
    public boolean readable(Path file) {
        return true;
    }
}
