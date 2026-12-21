package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.testkit.security.SecurityCase;
import dev.jharness.testkit.security.SecuritySuite;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Spec 161 (D-197): {@code docs/testing/threat-model.md} can't rot silently. Every threat names the tests that prove its
 * mitigation, or says it is a gap with a follow-up; every test it names exists: a JUnit method ({@code Class#method}), a
 * security suite case ({@code INJ-01}) or a file in the repository, optionally with a line it must still hold
 * ({@code scripts/release-check.sh#text}). Every security suite case appears in the model.
 */
class ThreatModelTest {

    static final Pattern SUITE_ID = Pattern.compile("(INJ|REPO|ESC|RUN)-\\d\\d");
    static final Pattern JAVA_REF = Pattern.compile("([A-Z][A-Za-z0-9_]*)#([a-z][A-Za-z0-9_]*)");
    static final Pattern TICKED = Pattern.compile("`([^`]+)`");
    static final Pattern GAP = Pattern.compile("\\bGap (F-\\d\\d)\\b");
    static final String TEST_ANNOTATION = "@(Test|ParameterizedTest|RepeatedTest|TestFactory|FuzzTest)\\b[^;{}]*?\\s";

    record Row(int line, List<String> cells) {

        String id() {
            return cells.getFirst();
        }

        String last() {
            return cells.getLast();
        }
    }

    static Path root;
    static String doc;
    static Map<String, List<Path>> testSources;

    @BeforeAll
    static void load() throws IOException {
        root = ArchitectureTest.root();
        assertNotNull(root);
        doc = Files.readString(root.resolve("docs/testing/threat-model.md"));
        testSources = new HashMap<>();
        try (Stream<Path> modules = Files.list(root)) {
            for (Path m : modules.filter(p -> Files.isDirectory(p.resolve("src/test/java")))
                    .toList()) {
                try (Stream<Path> files = Files.walk(m.resolve("src/test/java"))) {
                    for (Path f :
                            files.filter(p -> p.toString().endsWith(".java")).toList()) {
                        String name = f.getFileName().toString();
                        testSources
                                .computeIfAbsent(name.substring(0, name.length() - 5), k -> new ArrayList<>())
                                .add(f);
                    }
                }
            }
        }
        assertTrue(testSources.size() > 100, "found only " + testSources.size() + " test classes");
    }

    /** The rows of the table under the {@code ## heading}, header and divider left out. */
    static List<Row> table(String heading) {
        String[] lines = doc.split("\n", -1);
        List<Row> rows = new ArrayList<>();
        boolean in = false;
        int seen = 0;
        for (int i = 0; i < lines.length; i++) {
            String l = lines[i];
            if (l.startsWith("## ")) {
                in = l.equals("## " + heading);
                continue;
            }
            if (in && l.startsWith("|")) {
                seen++;
                if (seen > 2) {
                    String inner = l.strip();
                    inner = inner.substring(1, inner.endsWith("|") ? inner.length() - 1 : inner.length());
                    rows.add(new Row(
                            i + 1,
                            List.of(inner.split("\\|", -1)).stream()
                                    .map(String::strip)
                                    .toList()));
                }
            }
        }
        assertFalse(rows.isEmpty(), "no table under ## " + heading);
        return rows;
    }

    /** Why a reference doesn't resolve, or null when it does. */
    static String problem(String ref) throws IOException {
        if (SUITE_ID.matcher(ref).matches()) {
            return SecuritySuite.all().stream().anyMatch(c -> c.id().equals(ref))
                    ? null
                    : "no security suite case " + ref;
        }
        Matcher j = JAVA_REF.matcher(ref);
        if (j.matches()) {
            List<Path> files = testSources.get(j.group(1));
            if (files == null) {
                return "no test class " + j.group(1);
            }
            Pattern method = Pattern.compile(TEST_ANNOTATION + Pattern.quote(j.group(2)) + "\\s*\\(");
            for (Path f : files) {
                if (method.matcher(Files.readString(f)).find()) {
                    return null;
                }
            }
            return "no test method " + ref;
        }
        if (ref.contains("/")) {
            int hash = ref.indexOf('#');
            String path = hash < 0 ? ref : ref.substring(0, hash);
            Path p = root.resolve(path).normalize();
            if (path.contains("..") || !p.startsWith(root) || !Files.isRegularFile(p)) {
                return "no file " + path;
            }
            if (hash >= 0 && !Files.readString(p).contains(ref.substring(hash + 1))) {
                return path + " no longer holds \"" + ref.substring(hash + 1) + "\"";
            }
            return null;
        }
        return "not a test reference (Class#method, a suite case or a repository path): " + ref;
    }

    static List<String> refs(String cell) {
        List<String> out = new ArrayList<>();
        Matcher m = TICKED.matcher(cell);
        while (m.find()) {
            out.add(m.group(1));
        }
        return out;
    }

    static Set<String> firstColumn(String heading) {
        Set<String> out = new LinkedHashSet<>();
        for (Row r : table(heading)) {
            assertTrue(out.add(r.id()), "duplicate " + r.id() + " under " + heading);
        }
        return out;
    }

    @Test
    void everyThreatNamesTestsThatExistOrIsMarkedAGap() throws IOException {
        Set<String> followUps = firstColumn("Gaps and follow-ups");
        List<String> problems = new ArrayList<>();
        List<Row> threats = table("Threats");
        assertTrue(threats.size() >= 40, "only " + threats.size() + " threats");
        for (Row r : threats) {
            List<String> refs = refs(r.last());
            Matcher g = GAP.matcher(r.last());
            boolean gap = false;
            while (g.find()) {
                gap = true;
                if (!followUps.contains(g.group(1))) {
                    problems.add(r.id() + ": " + g.group(1) + " is not under Gaps and follow-ups");
                }
            }
            if (refs.isEmpty() && !gap) {
                problems.add(r.id() + " (line " + r.line() + "): names no test and isn't marked \"Gap F-NN\"");
            }
            for (String ref : refs) {
                String p = problem(ref);
                if (p != null) {
                    problems.add(r.id() + " (line " + r.line() + "): " + p);
                }
            }
        }
        assertEquals(List.of(), problems);
    }

    @Test
    void idsRunInOrderAndNameKnownBoundariesAndAttackers() {
        Set<String> boundaries = firstColumn("Trust boundaries");
        Set<String> attackers = firstColumn("Attackers");
        List<String> problems = new ArrayList<>();
        int n = 0;
        for (Row r : table("Threats")) {
            n++;
            if (r.cells().size() != 6) {
                problems.add("line " + r.line() + ": " + r.cells().size()
                        + " columns, not 6 (ID, boundary, attacker, threat, mitigation, tests)");
                continue;
            }
            if (!r.id().equals("T-%02d".formatted(n))) {
                problems.add("line " + r.line() + ": " + r.id() + " where T-%02d comes next".formatted(n));
            }
            if (!boundaries.contains(r.cells().get(1))) {
                problems.add(r.id() + ": unknown boundary " + r.cells().get(1));
            }
            for (String a : r.cells().get(2).split(",")) {
                if (!attackers.contains(a.strip())) {
                    problems.add(r.id() + ": unknown attacker " + a.strip());
                }
            }
        }
        problems.addAll(followUpProblems(
                table("Gaps and follow-ups"),
                table("Threats").stream().map(Row::last).reduce("", String::concat)));
        assertEquals(List.of(), problems);
    }

    /**
     * Follow-ups run in order; an open one is named by a threat as a gap. Spec 177: a fixed one ({@code Fixed:} in its
     * follow-up) stays listed for its history, and no threat may still name it as a gap.
     */
    static List<String> followUpProblems(List<Row> followUps, String threatTests) {
        List<String> problems = new ArrayList<>();
        Set<String> named = new java.util.HashSet<>();
        GAP.matcher(threatTests).results().forEach(m -> named.add(m.group(1)));
        int f = 0;
        for (Row r : followUps) {
            f++;
            if (!r.id().equals("F-%02d".formatted(f))) {
                problems.add(r.id() + " where F-%02d comes next".formatted(f));
            }
            boolean fixed = r.last().startsWith("Fixed:");
            if (!fixed && !named.contains(r.id())) {
                problems.add(r.id() + " is named by no threat");
            }
            if (fixed && named.contains(r.id())) {
                problems.add(r.id() + " is fixed, but a threat still names it as a gap");
            }
        }
        return problems;
    }

    @Test
    void fixedFollowUpsNeedNoThreatAndOpenOnesDo() {
        List<Row> rows = List.of(
                new Row(1, List.of("F-01", "a gap", "a spec")),
                new Row(2, List.of("F-02", "a gap", "Fixed: spec 9")),
                new Row(3, List.of("F-04", "a gap", "a spec")));
        assertEquals(List.of(), followUpProblems(rows.subList(0, 2), "`X#y`, Gap F-01"));
        assertEquals(List.of("F-01 is named by no threat"), followUpProblems(rows.subList(0, 2), "`X#y`"));
        assertEquals(
                List.of("F-02 is fixed, but a threat still names it as a gap"),
                followUpProblems(rows.subList(0, 2), "Gap F-01, Gap F-02"));
        assertEquals(List.of("F-04 where F-03 comes next"), followUpProblems(rows, "Gap F-01 Gap F-04"));
    }

    @Test
    void everySecuritySuiteCaseIsInTheModel() {
        Set<String> named = new LinkedHashSet<>();
        for (Row r : table("Threats")) {
            named.addAll(refs(r.last()));
        }
        List<String> missing = SecuritySuite.all().stream()
                .map(SecurityCase::id)
                .filter(id -> !named.contains(id))
                .toList();
        assertEquals(List.of(), missing, "add each case to the threat it proves");
    }

    @Test
    void theSecurityDocsLinkIt() throws IOException {
        for (String f : List.of("SECURITY.md", "docs/testing/security-suites.md", "docs/testing/README.md")) {
            assertTrue(Files.readString(root.resolve(f)).contains("threat-model.md"), f);
        }
    }

    @Test
    void theCheckCatchesReferencesThatRotted() throws IOException {
        Map<String, String> bad = new LinkedHashMap<>();
        bad.put("NoSuchTest#anything", "no test class NoSuchTest");
        bad.put("ArchitectureTest#noSuchMethod", "no test method ArchitectureTest#noSuchMethod");
        bad.put("ArchitectureTest#root", "no test method ArchitectureTest#root");
        bad.put("INJ-99", "no security suite case INJ-99");
        bad.put("scripts/no-such-check.sh", "no file scripts/no-such-check.sh");
        bad.put("../outside.txt", "no file ../outside.txt");
        bad.put("scripts/install.sh#a line it never had", "scripts/install.sh no longer holds \"a line it never had\"");
        bad.put("SandboxPolicy.UNTRUSTED", "not a test reference");
        for (var e : bad.entrySet()) {
            String p = problem(e.getKey());
            assertNotNull(p, e.getKey());
            assertTrue(p.startsWith(e.getValue()), e.getKey() + ": " + p);
        }
        for (String good : List.of(
                "ArchitectureTest#sideEffectsStayInTheirModules",
                "INJ-01",
                "scripts/install.sh#SHA256SUMS",
                "ThreatModelTest#theCheckCatchesReferencesThatRotted")) {
            assertNull(problem(good), good);
        }
        assertEquals(
                List.of("F-01"),
                GAP.matcher("`X#y`, Gap F-01").results().map(m -> m.group(1)).toList());
    }
}
