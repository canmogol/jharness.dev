import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.stream.Stream;
import javax.tools.JavaCompiler;
import javax.tools.ToolProvider;

/**
 * The unused-code check's own cases (spec 182, D-218): small modules compiled here, then {@link UnusedCode} over them,
 * and the allowlist comparison. Run by the CI {@code code checks} step: {@code java scripts/UnusedCodeTest.java}.
 */
public final class UnusedCodeTest {

    static int failures;

    static final String MAIN = """
            package dev.jharness.fixture;

            import java.lang.invoke.MethodHandles;
            import java.util.function.Function;

            public final class Main {
                public static void main(String[] args) throws Exception {
                    new Used().used();
                    I i = new Impl();
                    i.m();
                    new JImpl();
                    H<String> h = new HS();
                    h.h("x");
                    Runnable r = new Task();
                    r.run();
                    new Fields().read();
                    new Rec(1).a();
                    System.out.println(Colour.RED);
                    Function<String, String> f = Used::referenced;
                    f.apply("x");
                    MethodHandles.lookup().findVirtual(Upcall.class, "called", java.lang.invoke.MethodType.methodType(void.class));
                    new Sub().inherited();
                    new Recursive().self(3);
                    new ForTests();
                }
            }

            final class Used {
                void used() {
                }

                void dead() {
                }

                static String referenced(String s) {
                    return s;
                }

                @Override
                public String toString() {
                    return "used";
                }
            }

            final class Unused {
                void alsoUnused() {
                }
            }

            interface I {
                void m();
            }

            final class Impl implements I {
                @Override
                public void m() {
                }
            }

            interface J {
                void n();
            }

            final class JImpl implements J {
                @Override
                public void n() {
                }
            }

            interface H<T> {
                void h(T t);
            }

            final class HS implements H<String> {
                @Override
                public void h(String s) {
                }
            }

            final class Task implements Runnable {
                @Override
                public void run() {
                }
            }

            final class Fields {
                static final String CONSTANT = "inlined";
                static int counter;
                int read;

                int read() {
                    return read;
                }
            }

            record Rec(int a) {
            }

            enum Colour {
                RED, GREEN
            }

            final class Upcall {
                void called() {
                }
            }

            class Base {
                void inherited() {
                }
            }

            final class Sub extends Base {
            }

            final class Recursive {
                int self(int n) {
                    return n == 0 ? 0 : self(n - 1);
                }

                int onlyItself(int n) {
                    return n == 0 ? 0 : onlyItself(n - 1);
                }
            }

            final class ForTests {
                void hook() {
                }
            }

            final class Service {
                void any() {
                }
            }

            @java.lang.annotation.Retention(java.lang.annotation.RetentionPolicy.RUNTIME)
            @interface Tool {
            }

            @Tool
            final class ReadByATool {
            }
            """;

    static final String TEST = """
            package dev.jharness.fixture;

            final class MainTest {
                void test() {
                    new ForTests().hook();
                }
            }
            """;

    public static void main(String[] args) throws Exception {
        Path root = Files.createTempDirectory("unused-code-test-");
        try {
            Files.writeString(root.resolve("pom.xml"), "<project><modules><module>m</module></modules></project>\n");
            Path classes = compile(root, "target/classes", MAIN, List.of());
            compile(root, "target/test-classes", TEST, List.of(classes.toString()));
            Path services = Files.createDirectories(classes.resolve("META-INF/services"));
            Files.writeString(services.resolve("java.lang.Runnable"), "dev.jharness.fixture.Service\n");

            List<UnusedCode.Finding> found = UnusedCode.run(root);
            TreeSet<String> got = new TreeSet<>();
            found.forEach(f -> got.add(f.key() + " " + f.kind()));
            check(
                    "findings",
                    new TreeSet<>(List.of(
                            "dev.jharness.fixture.Fields#counter UNUSED",
                            "dev.jharness.fixture.ForTests#hook() TEST_ONLY",
                            "dev.jharness.fixture.J#n() UNUSED",
                            "dev.jharness.fixture.JImpl#n() UNUSED",
                            "dev.jharness.fixture.Recursive#onlyItself(int) UNUSED",
                            "dev.jharness.fixture.Unused UNUSED",
                            "dev.jharness.fixture.Used#dead() UNUSED")),
                    got);

            Path allow = root.resolve("allow.txt");
            Files.writeString(allow, """
                    # comment
                    dev.jharness.fixture.Unused  # kept on purpose
                    dev.jharness.fixture.Gone  # no longer found
                    dev.jharness.fixture.Used#dead()
                    """);
            List<String> problems = new ArrayList<>();
            Map<String, String> list = UnusedCode.allowlist(allow, problems);
            List<String> out = UnusedCode.compare(found, list, problems);
            check("missing reason", true, out.stream().anyMatch(p -> p.contains("Used#dead() has no reason")));
            check("stale entry", true, out.stream().anyMatch(p -> p.startsWith("stale: dev.jharness.fixture.Gone ")));
            check(
                    "new finding",
                    true,
                    out.stream().anyMatch(p -> p.startsWith("new: dev.jharness.fixture.Fields#counter ")));
            check(
                    "listed finding",
                    false,
                    out.stream().anyMatch(p -> p.startsWith("new: dev.jharness.fixture.Unused ")));
            check("test-only is no gate", false, out.stream().anyMatch(p -> p.contains("ForTests#hook()")));
            check("problem count", 6, out.size()); // four new, one stale, one without a reason
            check(
                    "params",
                    "(String,int,long[],Entry[][])",
                    UnusedCode.params("(Ljava/lang/String;I[J[[Ljava/util/Map$Entry;)V"));
        } finally {
            try (Stream<Path> files = Files.walk(root)) {
                for (Path p : files.sorted((a, b) -> b.compareTo(a)).toList()) {
                    Files.delete(p);
                }
            }
        }
        if (failures > 0) {
            System.err.println("UnusedCodeTest: " + failures + " failed");
            System.exit(1);
        }
        System.out.println("UnusedCodeTest: all cases pass");
    }

    static Path compile(Path root, String out, String source, List<String> classpath) throws IOException {
        Path src = Files.createDirectories(root.resolve("m/src-" + out.replace('/', '-')));
        Path file = src.resolve(source.contains("class MainTest") ? "MainTest.java" : "Main.java");
        Files.writeString(file, source);
        Path dir = Files.createDirectories(root.resolve("m").resolve(out));
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        List<String> args = new ArrayList<>(List.of("-d", dir.toString(), "-proc:none"));
        if (!classpath.isEmpty()) {
            args.addAll(List.of("-cp", String.join(java.io.File.pathSeparator, classpath)));
        }
        args.add(file.toString());
        if (javac.run(null, null, null, args.toArray(String[]::new)) != 0) {
            throw new IllegalStateException("fixture didn't compile");
        }
        return dir;
    }

    static void check(String what, Object want, Object got) {
        if (!want.equals(got)) {
            failures++;
            System.err.println("FAIL " + what + ":\n  want " + want + "\n  got  " + got);
        } else {
            System.out.println("ok   " + what);
        }
    }
}
