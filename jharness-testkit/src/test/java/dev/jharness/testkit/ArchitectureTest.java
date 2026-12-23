package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

/**
 * Constitution quality gate: no {@code ProcessBuilder} or {@code Runtime.exec} outside
 * {@code ProcessRunner}, and no {@code HttpClient} or socket outside {@code HttpClients} (AC-01). The
 * one exception is {@code ProxyBridge} (spec 013, D-049): it runs inside the Linux sandbox, starts the
 * argv {@code ProcessRunner} gave it and connects only to the egress proxy's Unix socket. The web viewer's
 * {@code SessionViewer} may listen on the loopback address (spec 048, D-053, D-083); it opens no outbound connection.
 * {@code PortForward} (spec 093, D-126) listens on the loopback address for a server in the sandbox and connects only to
 * the bridge's Unix socket.
 * Spec 102 adds: engines and contexts are built only in {@code IsolateManager} and {@code AgentIsolate} (a fresh
 * context per run), no file widens an isolate, shell names
 * appear only in {@code ToolDefinition}'s refused list, and events are built only in {@code EventBus}.
 * Spec 161 adds: no file replaces TLS trust managers or the host name check.
 * Scans the main sources of every module of the root pom; test code and this testkit are not product code.
 */
class ArchitectureTest {

    static final String BRIDGE = "jharness-process/src/main/java/dev/jharness/process/ProxyBridge.java";

    record Rule(String name, Pattern pattern, List<String> allowedFiles) {

        String allowedFile() {
            return allowedFiles.getFirst();
        }

        Rule {
            allowedFiles = List.copyOf(allowedFiles);
        }
    }

    static final List<Rule> RULES = List.of(
            new Rule(
                    "process start",
                    Pattern.compile(
                            "new\\s+ProcessBuilder\\b|Runtime\\s*\\.\\s*getRuntime\\s*\\(\\s*\\)\\s*\\.\\s*exec|\\.exec\\s*\\(\\s*new\\s+String"),
                    List.of("jharness-process/src/main/java/dev/jharness/process/ProcessRunner.java", BRIDGE)),
            new Rule(
                    "HTTP client",
                    Pattern.compile("HttpClient\\s*\\.\\s*(newBuilder|newHttpClient)\\b"),
                    List.of("jharness-net/src/main/java/dev/jharness/net/http/HttpClients.java")),
            new Rule(
                    "socket",
                    Pattern.compile(
                            "new\\s+(Server)?Socket\\s*\\(|(Server)?SocketChannel\\s*\\.\\s*open|new\\s+DatagramSocket|HttpServer\\s*\\.\\s*create"),
                    List.of(
                            "jharness-net/src/main/java/dev/jharness/net/EgressProxy.java",
                            BRIDGE,
                            "jharness-web/src/main/java/dev/jharness/web/SessionViewer.java",
                            "jharness-process/src/main/java/dev/jharness/process/PortForward.java")),
            // Spec 102 (constitution Articles III, IV and VIII).
            new Rule(
                    "isolate setup",
                    Pattern.compile("(Context|Engine)\\s*\\.\\s*newBuilder\\b"),
                    List.of(
                            "jharness-sandbox/src/main/java/dev/jharness/sandbox/IsolateManager.java",
                            "jharness-sandbox/src/main/java/dev/jharness/sandbox/AgentIsolate.java")),
            new Rule(
                    "isolate widening",
                    Pattern.compile(
                            "HostAccess\\s*\\.\\s*ALL\\b|SandboxPolicy\\s*\\.\\s*(TRUSTED|CONSTRAINED|ISOLATED)\\b"
                                    + "|\\.\\s*allow(AllAccess|IO|NativeAccess|CreateThread|CreateProcess|HostClassLookup|HostClassLoading|EnvironmentAccess|PolyglotAccess)\\s*\\("),
                    List.of()),
            new Rule(
                    "shell name",
                    Pattern.compile(
                            "\"(/bin/|/usr/bin/)?(sh|bash|dash|zsh|ksh|mksh|csh|tcsh|fish|ash|cmd|cmd\\.exe|powershell|powershell\\.exe|pwsh)\""),
                    List.of("jharness-process/src/main/java/dev/jharness/process/ToolDefinition.java")),
            new Rule(
                    "event construction",
                    Pattern.compile("new\\s+Event\\s*\\("),
                    List.of("jharness-events/src/main/java/dev/jharness/events/EventBus.java")),
            // Spec 161 (threat model T-33): TLS is checked by the JDK's defaults; no product code replaces the trust
            // managers or the host name check, so a network attacker can't stand in for a model host or a download.
            new Rule(
                    "TLS checks",
                    Pattern.compile("TrustManager|HostnameVerifier|\\bSSLContext\\s*\\.\\s*(getInstance|setDefault)\\b"
                            + "|disableHostnameVerification|\\.sslContext\\s*\\("),
                    List.of()),
            // Spec 103, AC-07: the environment is read in one place, so every variable JHarness depends on is found
            // there.
            new Rule(
                    "environment",
                    Pattern.compile("System\\s*(\\.|::)\\s*getenv\\b"),
                    List.of("jharness-config/src/main/java/dev/jharness/config/Environment.java")),
            // Spec 103, AC-08: every thread has a name, so a thread dump says what it is. Threads come from the
            // builder with .name(...): no new Thread, no unnamed builder, no executor with the default factory.
            new Rule(
                    "thread name",
                    Pattern.compile(
                            "new\\s+Thread\\s*\\(|Thread\\s*\\.\\s*startVirtualThread\\b"
                                    + "|Thread\\s*\\.\\s*of(Virtual|Platform)\\s*\\(\\s*\\)((?!\\.\\s*name\\s*\\()[^;])*?\\.\\s*(start|unstarted|factory)\\s*\\("
                                    + "|Executors\\s*\\.\\s*new\\w+\\s*\\(\\s*\\)|Executors\\s*\\.\\s*new(Fixed|Scheduled)ThreadPool\\s*\\(\\s*[^,()]+\\s*\\)"),
                    List.of()),
            // Spec 201: native calls only in the few files that make them, and a process started through libc only by
            // ProcessRunner's descriptor start path (Libc); fork, clone and system can't be looked up outside these
            // files.
            new Rule(
                    "native calls",
                    Pattern.compile("\\bnativeLinker\\s*\\(|SymbolLookup\\s*\\.\\s*(libraryLookup|loaderLookup)\\b"),
                    List.of(
                            "jharness-config/src/main/java/dev/jharness/config/ProcessBlock.java",
                            "jharness-process/src/main/java/dev/jharness/process/Libc.java",
                            "jharness-lsp/src/main/java/dev/jharness/lsp/Posix.java",
                            "jharness-lsp/src/main/java/dev/jharness/lsp/ProcessUsage.java",
                            "jharness-cli/src/main/java/dev/jharness/cli/AlsaRecorder.java",
                            "jharness-cli/src/main/java/dev/jharness/cli/MacRecorder.java",
                            "jharness-model-helper/src/main/java/dev/jharness/helper/Rss.java",
                            "jharness-model-helper/src/main/java/dev/jharness/helper/Sysctl.java")),
            new Rule(
                    "libc process start",
                    Pattern.compile("\"(posix_spawnp?|vfork|fexecve|popen|exec(l|lp|le|v|ve|vp|vpe))\""),
                    List.of("jharness-process/src/main/java/dev/jharness/process/Libc.java")),
            // Review F6 of PR #334: a symbol lookup of these is refused everywhere, Libc included.
            new Rule(
                    "libc process start anywhere",
                    Pattern.compile("\\b(find|lookup|plain|capturing|handle|downcallHandle)\\s*\\(\\s*"
                            + "\"(fork|vfork|clone|clone3|system|syscall|execveat)\""),
                    List.of()));

    static Path root() {
        Path p = Path.of("").toAbsolutePath();
        while (p != null && !Files.exists(p.resolve("jharness-events"))) {
            p = p.getParent();
        }
        return p;
    }

    /** Spec 102, AC-04: every module of the root pom but this testkit, so a new module is scanned too. */
    static List<String> productModules(Path root) throws IOException {
        var m = Pattern.compile("<module>([^<]+)</module>").matcher(Files.readString(root.resolve("pom.xml")));
        List<String> out = new ArrayList<>();
        while (m.find()) {
            if (!m.group(1).equals("jharness-testkit")) {
                out.add(m.group(1));
            }
        }
        return out;
    }

    @Test
    void sideEffectsStayInTheirModules() throws IOException {
        Path root = root();
        assertNotNull(root);
        List<String> violations = new ArrayList<>();
        int scanned = 0;
        List<String> modules = productModules(root);
        assertTrue(modules.contains("jharness-mcp"), "the pom's modules: " + modules);
        for (String module : modules) {
            Path src = root.resolve(module).resolve("src/main/java");
            try (Stream<Path> files = Files.walk(src)) {
                for (Path f : files.filter(x -> x.toString().endsWith(".java")).toList()) {
                    scanned++;
                    String rel = root.relativize(f).toString().replace('\\', '/');
                    String text = Files.readString(f);
                    for (Rule r : RULES) {
                        if (r.pattern().matcher(text).find()
                                && !r.allowedFiles().contains(rel)) {
                            violations.add(r.name() + " in " + rel);
                        }
                    }
                }
            }
        }
        assertTrue(scanned > 30, "scanned only " + scanned + " files");
        assertEquals(List.of(), violations);
    }

    @Test
    void rulesCatchViolations() {
        assertTrue(RULES.get(0)
                .pattern()
                .matcher("var p = new ProcessBuilder(cmd);")
                .find());
        assertTrue(RULES.get(0)
                .pattern()
                .matcher("Runtime.getRuntime().exec(\"ls\")")
                .find());
        Rule libc = RULES.stream()
                .filter(r -> r.name().equals("libc process start"))
                .findFirst()
                .orElseThrow();
        assertTrue(libc.pattern()
                .matcher("LINKER.defaultLookup().find(\"posix_spawn\")")
                .find());
        assertTrue(libc.pattern().matcher("find(\"execve\")").find());
        assertTrue(libc.pattern().matcher("find(\"vfork\")").find());
        assertTrue(RULES.stream()
                .filter(r -> r.name().equals("native calls"))
                .findFirst()
                .orElseThrow()
                .pattern()
                .matcher("Linker.nativeLinker().defaultLookup()")
                .find());
        assertFalse(libc.pattern()
                .matcher("find(\"posix_spawn_file_actions_init\")")
                .find());
        // Review F6: these are refused everywhere, Libc included; a static import of nativeLinker is a native call too.
        Rule never = RULES.stream()
                .filter(r -> r.name().equals("libc process start anywhere"))
                .findFirst()
                .orElseThrow();
        assertEquals(List.of(), never.allowedFiles());
        for (String name : List.of("fork", "clone", "clone3", "system", "syscall", "execveat")) {
            assertTrue(
                    never.pattern()
                            .matcher("LINKER.defaultLookup().find(\"" + name + "\")")
                            .find(),
                    name);
            assertTrue(never.pattern().matcher("plain(\"" + name + "\", d)").find(), name);
        }
        assertFalse(
                never.pattern().matcher(".put(\"fork\", resume.fork())").find(), "an event field named fork is fine");
        assertTrue(RULES.stream()
                .filter(r -> r.name().equals("native calls"))
                .findFirst()
                .orElseThrow()
                .pattern()
                .matcher("var l = nativeLinker();")
                .find());
        assertTrue(RULES.get(1).pattern().matcher("HttpClient.newHttpClient()").find());
        assertTrue(RULES.get(2).pattern().matcher("new Socket(\"h\", 80)").find());
        assertTrue(
                RULES.get(2).pattern().matcher("var s = new ServerSocket(0);").find());
        assertTrue(RULES.get(2).pattern().matcher("SocketChannel.open(addr)").find());
        // Sockets are allowed only in the egress proxy (spec 011 AC-08); anywhere else is a violation.
        assertEquals(
                "jharness-net/src/main/java/dev/jharness/net/EgressProxy.java",
                RULES.get(2).allowedFile());
        assertNotEquals(
                "jharness-llm/src/main/java/dev/jharness/llm/OpenAiCompatibleProvider.java",
                RULES.get(2).allowedFile());
        assertEquals(
                List.of(
                        "jharness-net/src/main/java/dev/jharness/net/EgressProxy.java",
                        BRIDGE,
                        "jharness-web/src/main/java/dev/jharness/web/SessionViewer.java",
                        "jharness-process/src/main/java/dev/jharness/process/PortForward.java"),
                RULES.get(2).allowedFiles(),
                "the viewer and the port forward listen on loopback (D-083, D-126)");
        assertTrue(RULES.get(2).pattern().matcher("HttpServer.create(addr, 0)").find());
        assertEquals(
                List.of(),
                RULES.get(1).allowedFiles().stream()
                        .filter(f -> f.equals(BRIDGE))
                        .toList());
        // Spec 102, AC-04.
        Rule setup = rule("isolate setup");
        assertTrue(setup.pattern()
                .matcher("Context c = Context.newBuilder(\"js\").build();")
                .find());
        assertTrue(setup.pattern().matcher("Engine.newBuilder(\"js\")").find());
        Rule widening = rule("isolate widening");
        assertEquals(List.of(), widening.allowedFiles(), "no file may widen an isolate");
        for (String bad : List.of(
                ".allowHostAccess(HostAccess.ALL)",
                ".sandbox(SandboxPolicy.TRUSTED)",
                ".allowAllAccess(true)",
                ".allowIO(IOAccess.ALL)",
                ".allowNativeAccess(true)",
                ".allowCreateThread(true)",
                ".allowCreateProcess(true)",
                ".allowHostClassLookup(n -> true)",
                ".allowEnvironmentAccess(EnvironmentAccess.INHERIT)",
                ".allowPolyglotAccess(PolyglotAccess.ALL)")) {
            assertTrue(widening.pattern().matcher(bad).find(), bad);
        }
        assertFalse(widening.pattern()
                .matcher(".sandbox(SandboxPolicy.UNTRUSTED).allowHostAccess(HostAccess.UNTRUSTED)")
                .find());
        Rule shell = rule("shell name");
        for (String bad : List.of(
                "List.of(\"sh\", \"-c\", cmd)", "\"/bin/bash\"", "new String[] {\"cmd.exe\", \"/c\"}", "\"pwsh\"")) {
            assertTrue(shell.pattern().matcher(bad).find(), bad);
        }
        assertFalse(shell.pattern().matcher("\"shell\" + \"bashful\"").find());
        Rule event = rule("event construction");
        assertTrue(event.pattern()
                .matcher("var e = new Event(id, now, s, a, t, src, type, body);")
                .find());
        assertEquals(List.of("jharness-events/src/main/java/dev/jharness/events/EventBus.java"), event.allowedFiles());
        Rule env = rule("environment");
        assertTrue(
                env.pattern().matcher("String home = System.getenv(\"HOME\");").find());
        assertTrue(env.pattern()
                .matcher("Map<String, String> all = System.getenv();")
                .find());
        assertTrue(env.pattern().matcher("Secrets.load(home, System::getenv)").find());
        Rule tls = rule("TLS checks");
        assertEquals(List.of(), tls.allowedFiles(), "no product code changes how TLS is checked");
        for (String bad : List.of(
                "new X509TrustManager() {",
                "TrustManager[] all = {t};",
                "HttpsURLConnection.setDefaultHostnameVerifier((h, s) -> true)",
                "SSLContext.getInstance(\"TLS\")",
                "SSLContext.setDefault(ctx)",
                "System.setProperty(\"jdk.internal.httpclient.disableHostnameVerification\", \"true\")",
                "HttpClient.newBuilder().sslContext(trustAll)")) {
            assertTrue(tls.pattern().matcher(bad).find(), bad);
        }
        for (String good : List.of(
                "HttpClient.newBuilder().proxy(p)",
                "import javax.net.ssl.SSLException;",
                "catch (SSLHandshakeException e)")) {
            assertFalse(tls.pattern().matcher(good).find(), good);
        }
        Rule thread = rule("thread name");
        assertEquals(List.of(), thread.allowedFiles(), "every thread has a name");
        for (String bad : List.of(
                "new Thread(r, \"x\")",
                "Thread.ofVirtual().start(() -> run())",
                "Thread.ofPlatform().daemon(true).start(r)",
                "Thread.startVirtualThread(r)",
                "Executors.newVirtualThreadPerTaskExecutor()",
                "Executors.newCachedThreadPool()",
                "Executors.newFixedThreadPool(4)")) {
            assertTrue(thread.pattern().matcher(bad).find(), bad);
        }
        for (String good : List.of(
                "Thread.ofVirtual().name(\"jharness-x\").start(r)",
                "Thread.ofPlatform().daemon().name(\"esc\").start(() -> {",
                "Thread.ofPlatform().name(\"a-\", 0).daemon(true).factory()",
                "Executors.newFixedThreadPool(4, Thread.ofPlatform().name(\"p-\", 0).factory())")) {
            assertFalse(thread.pattern().matcher(good).find(), good);
        }
    }

    /** Spec 186: the classes that build and run the isolate; their nested classes count too. */
    static final List<String> ISOLATE_CLASSES =
            List.of("dev.jharness.sandbox.IsolateManager", "dev.jharness.sandbox.AgentIsolate");

    /** Spec 186: what the isolate classes never reference: processes, the network, MCP and (spec 180) language servers, as compiled class names. */
    static final Pattern ISOLATE_FORBIDDEN = Pattern.compile("dev/jharness/(process|net|mcp|lsp)/");

    /**
     * Spec 186 (constitution Articles II, III and V; review R4 of PR #303): the compiled isolate classes, nested ones too,
     * reference no class of the process, network or MCP modules: no such name is in their constant pools, where every class,
     * field and method a class uses is named. That is a direct reference; what they reach through the api facade isn't
     * this check's.
     */
    @Test
    void theIsolateClassesUseNoProcessNetworkOrMcpCode() throws Exception {
        List<String> found = new ArrayList<>();
        int classes = 0;
        for (String name : ISOLATE_CLASSES) {
            for (var c : classFiles(Class.forName(name))) {
                classes++;
                for (String u : utf8Constants(c.getValue())) {
                    if (ISOLATE_FORBIDDEN.matcher(u).find()) {
                        found.add(c.getKey() + ": " + u);
                    }
                }
            }
        }
        assertEquals(List.of(), found);
        assertTrue(classes > ISOLATE_CLASSES.size(), "nested classes are read too: " + classes);
        // The check reads what a class uses: the isolate's own engine, and a process class's own module.
        var isolate =
                classFiles(Class.forName("dev.jharness.sandbox.AgentIsolate")).getFirst();
        assertTrue(
                utf8Constants(isolate.getValue()).stream().anyMatch(u -> u.contains("org/graalvm/polyglot/Context")),
                isolate.getKey());
        var git =
                classFiles(Class.forName("dev.jharness.process.GitOperations")).getFirst();
        assertTrue(
                utf8Constants(git.getValue()).stream()
                        .anyMatch(u -> ISOLATE_FORBIDDEN.matcher(u).find()),
                git.getKey());
        assertFalse(ISOLATE_FORBIDDEN.matcher("dev/jharness/netty/X").find());
    }

    /** The class file of {@code c} and of each class nested in it, by name, from where the class was loaded. */
    static List<java.util.Map.Entry<String, byte[]>> classFiles(Class<?> c) throws Exception {
        String base = c.getName().replace('.', '/');
        Path where =
                Path.of(c.getProtectionDomain().getCodeSource().getLocation().toURI());
        List<java.util.Map.Entry<String, byte[]>> out = new ArrayList<>();
        if (Files.isDirectory(where)) {
            Path dir = where.resolve(base).getParent();
            String simple = base.substring(base.lastIndexOf('/') + 1);
            try (Stream<Path> files = Files.list(dir)) {
                for (Path f : files.sorted().toList()) {
                    String n = f.getFileName().toString();
                    if (n.equals(simple + ".class") || n.startsWith(simple + "$") && n.endsWith(".class")) {
                        out.add(java.util.Map.entry(n, Files.readAllBytes(f)));
                    }
                }
            }
        } else {
            try (var jar = new java.util.jar.JarFile(where.toFile())) {
                for (var e : java.util.Collections.list(jar.entries())) {
                    String n = e.getName();
                    if (n.equals(base + ".class") || n.startsWith(base + "$") && n.endsWith(".class")) {
                        try (var in = jar.getInputStream(e)) {
                            out.add(java.util.Map.entry(n, in.readAllBytes()));
                        }
                    }
                }
            }
        }
        out.sort(java.util.Map.Entry.comparingByKey());
        // The class itself first.
        out.sort(java.util.Comparator.comparing(e -> e.getKey().contains("$")));
        return out;
    }

    /** Every text constant of a class file (JVMS 4.4): class names, descriptors, signatures, member names and strings. */
    static List<String> utf8Constants(byte[] classFile) throws IOException {
        var in = new java.io.DataInputStream(new java.io.ByteArrayInputStream(classFile));
        if (in.readInt() != 0xCAFEBABE) {
            throw new IOException("not a class file");
        }
        in.readUnsignedShort();
        in.readUnsignedShort();
        int count = in.readUnsignedShort();
        List<String> out = new ArrayList<>();
        for (int i = 1; i < count; i++) {
            int tag = in.readUnsignedByte();
            switch (tag) {
                case 1 -> out.add(in.readUTF());
                case 3, 4 -> in.skipNBytes(4);
                case 5, 6 -> {
                    in.skipNBytes(8);
                    i++;
                }
                case 7, 8, 16, 19, 20 -> in.skipNBytes(2);
                case 9, 10, 11, 12, 17, 18 -> in.skipNBytes(4);
                case 15 -> in.skipNBytes(3);
                default -> throw new IOException("constant pool tag " + tag + " at " + i);
            }
        }
        return out;
    }

    /**
     * Spec 103, AC-09: a test waits for a condition ({@code Await.until}), not a guessed time. A sleep that is real time
     * on purpose (a slow fake server, a child that keeps running, proving something never happens) says why on its line,
     * or, when the formatter wraps the call (spec 182), on the line that ends its statement.
     */
    @Test
    void testsSleepOnlyWithAReason() throws IOException {
        Path root = root();
        List<String> modules = new ArrayList<>(productModules(root));
        modules.add("jharness-testkit");
        List<String> unexplained = new ArrayList<>();
        int scanned = 0;
        for (String module : modules) {
            Path src = root.resolve(module).resolve("src/test/java");
            if (!Files.isDirectory(src)) {
                continue;
            }
            try (Stream<Path> files = Files.walk(src)) {
                for (Path f : files.filter(x -> x.toString().endsWith(".java")).toList()) {
                    scanned++;
                    List<String> lines = Files.readAllLines(f);
                    for (int i = 0; i < lines.size(); i++) {
                        if (unexplainedSleep(lines, i)) {
                            unexplained.add(root.relativize(f).toString().replace('\\', '/') + ":" + (i + 1));
                        }
                    }
                }
            }
        }
        assertTrue(scanned > 100, "scanned only " + scanned + " test files");
        assertEquals(List.of(), unexplained, "use Await.until, or say why real time must pass: // real time: <why>");
    }

    static boolean unexplainedSleep(String line) {
        return unexplainedSleep(List.of(line), 0);
    }

    /** A sleep on line {@code i} with no reason on that line or on the line, at most five on, where its statement ends. */
    static boolean unexplainedSleep(List<String> lines, int i) {
        if (!SLEEP.matcher(lines.get(i)).find()) {
            return false;
        }
        for (int j = i; j < Math.min(lines.size(), i + 6); j++) {
            String line = lines.get(j);
            if (line.contains("// real time: ")) {
                return false;
            }
            int comment = line.indexOf("//");
            if ((comment < 0 ? line : line.substring(0, comment)).contains(";")) {
                return true;
            }
        }
        return true;
    }

    private static final Pattern SLEEP =
            Pattern.compile("Thread\\s*\\.\\s*sleep\\s*\\(|TimeUnit\\s*\\.\\s*\\w+\\s*\\.\\s*sleep\\s*\\(");

    @Test
    void theSleepRuleCatchesASleepWithoutAReason() {
        assertTrue(unexplainedSleep("        Thread." + "sleep(500);"));
        assertTrue(unexplainedSleep("        TimeUnit.MILLISECONDS." + "sleep(20);"));
        assertFalse(unexplainedSleep("        Thread." + "sleep(500); // real time: a slow server"));
        assertFalse(unexplainedSleep("        Await.until(\"x\", () -> done);"));
        // Spec 182: a call the formatter wrapped keeps its reason at the end of the statement.
        assertFalse(unexplainedSleep(
                List.of(
                        "        Thread." + "sleep(req.path(\"state\")",
                        "                .asLong()); // real time: a slow fake"),
                0));
        assertTrue(unexplainedSleep(
                List.of(
                        "        Thread." + "sleep(req.path(\"state\")",
                        "                .asLong());",
                        "        x(); // real time: no"),
                0));
    }

    static Rule rule(String name) {
        return RULES.stream().filter(r -> r.name().equals(name)).findFirst().orElseThrow();
    }

    /**
     * Spec 075, AC-03: the model helper has no network and starts no process. No {@code java.net} at all (it gets its
     * weights as a file), no process API, and no ModelJars installer, which would download weights itself.
     */
    @Test
    void theModelHelperHasNoNetworkAndStartsNoProcess() throws IOException {
        Path src = root().resolve("jharness-model-helper/src/main/java");
        Pattern refused = Pattern.compile(
                "java\\.net\\.|ProcessBuilder|Runtime\\s*\\.\\s*getRuntime\\s*\\(\\s*\\)\\s*\\.\\s*exec|ProcessHandle\\s*\\.\\s*(of|allProcesses)"
                        + "|ModelJarInstaller|ModelJars\\s*\\.|ModelLoadOptions");
        List<String> found = new ArrayList<>();
        int scanned = 0;
        try (Stream<Path> files = Files.walk(src)) {
            for (Path f : files.filter(x -> x.toString().endsWith(".java")).toList()) {
                scanned++;
                var m = refused.matcher(Files.readString(f));
                while (m.find()) {
                    found.add(f.getFileName() + ": " + m.group());
                }
            }
        }
        assertTrue(scanned >= 3, "scanned only " + scanned + " files");
        assertEquals(List.of(), found);
        assertTrue(refused.matcher("import java.net.http.HttpClient;").find());
        assertTrue(refused.matcher("new ModelJarInstaller(r)").find());
    }
}
