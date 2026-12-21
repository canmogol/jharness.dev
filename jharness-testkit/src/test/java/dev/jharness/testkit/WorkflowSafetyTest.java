package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

/**
 * Spec 161 (threat model T-60, T-61): the workflows give their jobs only the permissions they name, never run a pull
 * request's code with the base repository's secrets, and never paste text an outsider controls (a branch name, a pull
 * request's title) into a shell. The action pins themselves are checked by {@code scripts/action-pins.py}.
 */
class WorkflowSafetyTest {

    static final Pattern RUN = Pattern.compile("^(\\s*)(- )?run:\\s*(.*)$");
    static final Pattern EXPRESSION = Pattern.compile("\\$\\{\\{([^}]*)}}");

    static List<Path> files() throws IOException {
        Path gh = ArchitectureTest.root().resolve(".github");
        try (Stream<Path> s = Files.walk(gh)) {
            return s.filter(p -> p.toString().endsWith(".yml")
                            && (p.getParent().getFileName().toString().equals("workflows")
                                    || p.getFileName().toString().equals("action.yml")))
                    .sorted()
                    .toList();
        }
    }

    /** The expressions inside {@code run:} blocks of a workflow or action: what the shell sees pasted in. */
    static List<String> runExpressions(String yaml) {
        List<String> out = new ArrayList<>();
        String[] lines = yaml.split("\n", -1);
        for (int i = 0; i < lines.length; i++) {
            Matcher m = RUN.matcher(lines[i]);
            if (!m.matches()) {
                continue;
            }
            int indent = m.group(1).length() + (m.group(2) != null ? 2 : 0);
            List<String> block = new ArrayList<>(List.of(m.group(3)));
            int j = i + 1;
            while (j < lines.length
                    && (lines[j].isBlank()
                            || lines[j].length() - lines[j].stripLeading().length() > indent)) {
                block.add(lines[j]);
                j++;
            }
            for (String b : block) {
                Matcher e = EXPRESSION.matcher(b);
                while (e.find()) {
                    out.add(e.group(1).strip());
                }
            }
            i = j - 1;
        }
        return out;
    }

    @Test
    void everyWorkflowNamesItsPermissionsAndNoneRunsOnPullRequestTarget() throws IOException {
        List<Path> files = files();
        assertTrue(files.size() >= 5, files.toString());
        List<String> bad = new ArrayList<>();
        for (Path f : files) {
            String text = Files.readString(f);
            if (f.getParent().getFileName().toString().equals("workflows")
                    && !Pattern.compile("(?m)^permissions:").matcher(text).find()) {
                bad.add(f.getFileName() + ": no top-level permissions");
            }
            if (text.contains("pull_request_target")) {
                bad.add(f.getFileName() + ": pull_request_target runs with the base repository's secrets");
            }
        }
        assertEquals(List.of(), bad);
    }

    @Test
    void noRunBlockPastesGitHubContextIntoTheShell() throws IOException {
        List<String> bad = new ArrayList<>();
        int expressions = 0;
        for (Path f : files()) {
            for (String e : runExpressions(Files.readString(f))) {
                expressions++;
                // github.* holds branch names, titles and other text from whoever opened the pull request: pass it
                // through env: and quote it in the script instead.
                if (e.matches("(?s).*\\bgithub\\s*\\..*")) {
                    bad.add(f.getFileName() + ": ${{ " + e + " }}");
                }
            }
        }
        assertTrue(expressions > 0, "the scan found no expressions at all");
        assertEquals(List.of(), bad);
    }

    @Test
    void theScanFindsRunBlockExpressions() {
        String yaml = """
                jobs:
                  a:
                    steps:
                      - name: one
                        run: echo "${{ github.head_ref }}"
                      - name: two
                        env:
                          REF: ${{ github.head_ref }}
                        run: |
                          echo "$REF"
                          echo "${{ github.event.pull_request.title }}"
                          echo ${{ matrix.target }}
                      - uses: x/y@0123
                        with:
                          a: ${{ github.event.issue.body }}
                """;
        assertEquals(
                List.of("github.head_ref", "github.event.pull_request.title", "matrix.target"), runExpressions(yaml));
    }
}
