package dev.jharness.process;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Timeouts;
import dev.jharness.events.Json;
import dev.jharness.process.ToolDefinition.Field;
import dev.jharness.process.ToolDefinition.Proxy;
import dev.jharness.process.ToolDefinition.Type;
import dev.jharness.security.DenyList;
import dev.jharness.security.Spelling;
import dev.jharness.security.Workspace;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Properties;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;

/**
 * Typed operations of the defined tools (D-008, D-049, D-066, specs 013 and 028). Requests are JSON
 * objects such as {@code {"op":"test","tests":"AppTest"}}; free-form arguments are never accepted: each
 * field's checked value goes into the argv slot its definition names. Every run goes through the OS
 * sandbox with the tool's writable folders and the proxy port, and the tool is pointed at the egress
 * proxy without putting the password on the command line.
 */
public final class BuildOperations {

    static final String BASE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

    private final ProcessRunner runner;
    private final Workspace workspace;
    private final Duration timeout;
    private final Duration max;
    private final boolean trusted;
    private volatile ToolDefinitions tools;
    private volatile Map<String, Executable> onPath;
    private final Path home;
    private final String javaHome;
    private final boolean offline;
    private volatile DenyList deny = new DenyList(List.of());

    /**
     * @param trusted whether the project is trusted (D-011); tools run project code, so they need it
     * @param onPath each tool's executable found on {@code PATH} outside the workspace; missing tools are absent
     * @param home the user's home, for the writable folders
     * @param javaHome {@code JAVA_HOME} for tools whose definition sets {@code javaHome}, or null
     * @param offline add each definition's {@code offline} arguments and variables (D-033, D-055)
     */
    public BuildOperations(
            ProcessRunner runner,
            Workspace workspace,
            Timeouts timeouts,
            boolean trusted,
            ToolDefinitions tools,
            Map<String, Executable> onPath,
            Path home,
            String javaHome,
            boolean offline) {
        this.runner = runner;
        this.workspace = workspace;
        this.timeout = timeouts.process();
        this.max = timeouts.processMax();
        this.trusted = trusted;
        this.tools = tools;
        this.onPath = Map.copyOf(onPath);
        this.home = home;
        this.javaHome =
                javaHome != null && !javaHome.isBlank() && Files.isDirectory(Path.of(javaHome)) ? javaHome : null;
        this.offline = offline;
    }

    /** Finds each tool's executable on this process's {@code PATH}, skipping folders inside the workspace. */
    public static Map<String, Executable> findOnPath(ToolDefinitions tools, Path workspace) {
        Map<String, Executable> m = new LinkedHashMap<>();
        for (ToolDefinition d : tools.tools().values()) {
            Executables.resolve(d.executable(), workspace).ifPresent(e -> m.put(d.name(), e));
        }
        return m;
    }

    /**
     * Spec 175: the definitions read again ({@code /extensions reload}), with their executables found on {@code PATH} outside
     * the workspace; a background process already running keeps its own.
     */
    public void useTools(ToolDefinitions next) {
        useTools(next, held -> next);
    }

    /**
     * Review Q1 of PR #308: puts in use what {@code check} makes of {@code next} given the folders every running child
     * holds now, in one step under the lock {@link #hold} takes, so a tool the check drops is never in use, and a run
     * either is counted by the check or sees the checked tools. Returns what was put in use.
     */
    public ToolDefinitions useTools(
            ToolDefinitions next, java.util.function.Function<List<ToolDefinitions.Writes>, ToolDefinitions> check) {
        Map<String, Executable> found = findOnPath(next, workspace.root());
        synchronized (this) {
            ToolDefinitions checked = check.apply(runningWrites());
            this.onPath = Map.copyOf(found);
            this.tools = checked;
            return checked;
        }
    }

    /** Spec 150: the session's deny list; a folder a tool runs in or names may not be on it. */
    public void useDenyList(DenyList d) {
        this.deny = d;
    }

    /** The definition, after checking the tool exists. */
    public ToolDefinition definition(String name) {
        ToolDefinition d = tools.get(name);
        if (d == null) {
            String err = tools.errors().get(name);
            if (err != null) {
                throw new OperationException("tool " + name + " can't be used: " + err);
            }
            throw new OperationException("no tool \"" + name + "\" (tools: "
                    + (tools.tools().isEmpty()
                            ? "none"
                            : String.join(", ", tools.tools().keySet())) + "; api.tools() lists them)");
        }
        return d;
    }

    /** The operation name, after checking it exists. */
    public static String op(ToolDefinition d, ObjectNode req) {
        JsonNode op = req.get("op");
        if (op == null || !op.isTextual() || !d.operations().containsKey(op.asText())) {
            throw new OperationException(d.name() + " op must be one of "
                    + String.join(", ", new TreeSet<>(d.operations().keySet())));
        }
        return op.asText();
    }

    /**
     * Checks the request and the project without running anything, so a bad request fails before
     * anyone is asked to approve it.
     */
    public void check(String tool, ObjectNode req) {
        ToolDefinition d = definition(tool);
        if (!trusted) {
            throw new OperationException(tool + " runs the project's own code; trust this project first"
                    + " (JHarness asks when it opens a folder; see ~/.jharness/trusted.json)");
        }
        args(d, req, null);
        executable(d, dir(d, req));
        CallTimeout.of(req, timeout, max);
    }

    /** The checked field values of a request, by field name (flags only when true). */
    private Map<String, JsonNode> values(ToolDefinition d, String op, ObjectNode req) {
        Path dir = dir(d, req);
        if (d.checks().contains("yarn-plugins")) {
            // Yarn reads .yarnrc.yml from the folder it runs in and every folder above it.
            for (Path at = dir; at != null && at.startsWith(workspace.root()); at = at.getParent()) {
                ProjectChecks.yarnPlugins(workspace, at);
            }
        }
        List<String> takes = d.fieldsOf(op);
        boolean folder = d.folder() != null;
        for (Iterator<String> it = req.fieldNames(); it.hasNext(); ) {
            String f = it.next();
            if (!f.equals("op")
                    && !f.equals(CallTimeout.FIELD)
                    && !takes.contains(f)
                    && !(folder && f.equals(ToolDefinition.FOLDER))) {
                Set<String> sorted = new TreeSet<>(takes);
                if (folder) {
                    sorted.add(ToolDefinition.FOLDER);
                }
                List<String> list = new ArrayList<>(sorted);
                list.add(CallTimeout.FIELD);
                throw new OperationException(
                        d.name() + " " + op + " does not take \"" + f + "\" (takes: " + String.join(", ", list) + ")");
            }
        }
        Map<String, JsonNode> out = new LinkedHashMap<>();
        for (String name : takes) {
            Field f = d.fields().get(name);
            JsonNode v = req.get(name);
            if (v == null || v.isNull()) {
                if (f.required()) {
                    throw new OperationException(d.name() + " " + op + " needs a \"" + name + "\""
                            + (f.description().isEmpty() ? "" : ": " + f.description()));
                }
                v = f.dflt();
                if (v == null) {
                    continue;
                }
            }
            String err = ToolDefinition.valueError(f, v);
            if (err != null) {
                throw new OperationException(err);
            }
            if (f.type() == Type.FLAG && !v.asBoolean()) {
                continue;
            }
            if (f.type() == Type.FOLDER) {
                v = Json.MAPPER.getNodeFactory().textNode(folder(name, v.asText(), dir));
            }
            if ("npm-script".equals(f.check()) && !scripts(dir).contains(v.asText())) {
                throw new OperationException(shown(dir, "package.json") + " has no script \"" + v.asText()
                        + "\" (scripts: " + String.join(", ", new TreeSet<>(scripts(dir))) + ")");
            }
            if ("pip-requirements".equals(f.check())) {
                ProjectChecks.pipRequirements(workspace, shown(dir, v.asText()));
            }
            out.put(name, v);
        }
        for (List<String> group : d.conflicts()) {
            List<String> present = group.stream().filter(out::containsKey).toList();
            if (present.size() > 1) {
                throw new OperationException(String.join(
                                " and ",
                                present.stream().map(x -> "\"" + x + "\"").toList()) + " can't be used together");
            }
        }
        return out;
    }

    /** The argv after the executable, validated. Exposed for tests; {@code settings} is Maven's generated settings file. */
    List<String> args(ToolDefinition d, ObjectNode req, Path settings) {
        return args(d, req, settings, new ArrayList<>());
    }

    /** As above; the entries the model's field values made go to {@code fromModel} too (review A1 of PR #308). */
    List<String> args(ToolDefinition d, ObjectNode req, Path settings, List<String> fromModel) {
        String op = op(d, req);
        Map<String, JsonNode> values = values(d, op, req);
        List<String> a = new ArrayList<>();
        for (String x : d.args()) {
            if (x.equals("{" + ToolDefinition.PROXY_SETTINGS + "}")) {
                if (settings != null) {
                    a.addAll(List.of("--global-settings", settings.toString()));
                    // Spec 186 (D-222): the sandbox hides ~/.m2/settings.xml, which Maven refuses to read as its user
                    // settings ("Non-readable settings"), so it gets the session's file in that place too. A user's
                    // own tool file that reads the real one back leaves Maven to read it.
                    if (!readsUserMavenSettings(d)) {
                        a.addAll(List.of("--settings", settings.toString()));
                    }
                }
            } else {
                a.add(x);
            }
        }
        if (offline) {
            a.addAll(d.offlineArgs());
        }
        for (String x : d.operations().get(op)) {
            Matcher m = ToolDefinition.PLACEHOLDER.matcher(x);
            if (m.matches()) {
                JsonNode v = values.get(m.group(1));
                if (v != null) {
                    List<String> e = expand(d.fields().get(m.group(1)), v);
                    a.addAll(e);
                    fromModel.addAll(e);
                }
                continue;
            }
            StringBuilder sb = new StringBuilder();
            m.reset();
            while (m.find()) {
                JsonNode v = values.get(m.group(1));
                m.appendReplacement(
                        sb,
                        Matcher.quoteReplacement(
                                v == null
                                        ? ""
                                        : expand(d.fields().get(m.group(1)), v).getFirst()));
            }
            m.appendTail(sb);
            if (!sb.isEmpty()) {
                a.add(sb.toString());
                if (!sb.toString().equals(x)) {
                    fromModel.add(sb.toString());
                }
            }
        }
        return a;
    }

    List<String> args(String tool, ObjectNode req) {
        return args(definition(tool), req, null);
    }

    List<String> args(String tool, ObjectNode req, Path settings) {
        return args(definition(tool), req, settings);
    }

    private static List<String> expand(Field f, JsonNode v) {
        if (f.type() == Type.ENUM) {
            return f.values().get(v.asText());
        }
        String s = f.type() == Type.FLAG ? "" : v.asText();
        return f.args().stream().map(x -> x.replace("{}", s)).toList();
    }

    /**
     * The wrapper in the workspace when the definition names one and it exists (trusted projects only,
     * constitution Article IV), otherwise the tool from {@code PATH}.
     */
    Executable executable(ToolDefinition d) {
        return executable(d, workspace.root());
    }

    /**
     * Spec 150: with a working folder, the wrapper is looked up in that folder first, then in each folder above it up to the
     * workspace root; its checksum file is relative to the folder the wrapper is in.
     */
    Executable executable(ToolDefinition d, Path dir) {
        if (d.wrapper() != null) {
            Optional<Path> at = wrapperFolder(d.wrapper().file(), dir);
            if (at.isPresent()) {
                Executable w = wrapper(at.get(), d.wrapper().file());
                if (d.wrapper().checksum() != null
                        && !pinsChecksum(at.get().resolve(d.wrapper().checksum()))) {
                    throw new OperationException(
                            "./" + w.name() + " is present but "
                                    + shown(at.get(), d.wrapper().checksum()) + " doesn't pin"
                                    + " distributionSha256Sum; add the checksum of the distribution so the wrapper can't fetch another");
                }
                return w;
            }
        }
        Executable e = onPath.get(d.name());
        if (e == null) {
            throw new OperationException(d.name() + " is not installed (" + d.executable()
                    + " was not found on PATH outside the workspace)");
        }
        return e;
    }

    Executable executable(String tool) {
        return executable(definition(tool));
    }

    /** The nearest folder from {@code dir} up to the workspace root that holds the wrapper file, if any. */
    private Optional<Path> wrapperFolder(String file, Path dir) {
        for (Path at = dir; at != null && at.startsWith(workspace.root()); at = at.getParent()) {
            if (Files.exists(at.resolve(file))) {
                return Optional.of(at);
            }
        }
        return Optional.empty();
    }

    private Executable wrapper(Path at, String file) {
        String name = shown(at, file);
        Path real = workspace.resolve(name);
        if (!Files.isRegularFile(real) || !Files.isExecutable(real)) {
            throw new OperationException("./" + name + " is not an executable file");
        }
        return new Executable(name, real, workspace.root());
    }

    /** A file in folder {@code dir} as a path relative to the workspace, such as api/package.json. */
    private String shown(Path dir, String file) {
        String rel = workspace.relative(dir);
        return rel.equals(".") ? file : rel + "/" + file;
    }

    static boolean pinsChecksum(Path props) {
        Properties p = new Properties();
        try (var in = Files.newInputStream(props)) {
            p.load(in);
        } catch (IOException e) {
            return false;
        }
        String sum = p.getProperty("distributionSha256Sum", "").strip();
        return sum.matches("[0-9a-fA-F]{64}");
    }

    /**
     * An owner-only folder (spec 118): pnpm 12 locks its store in {@code $XDG_RUNTIME_DIR} only when that is a folder
     * of the user's that nobody else may write, and in {@code /tmp} otherwise, which the macOS sandbox refuses.
     */
    private static Path ownerOnlyFolder(Path dir) {
        try {
            Files.createDirectories(dir);
            Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("rwx------"));
        } catch (IOException e) {
            throw new UncheckedIOException("cannot create " + dir, e);
        }
        return dir;
    }

    /** The folders the tool may write besides the workspace and the temp folder (AC-08). */
    List<Path> caches(ToolDefinition d) {
        return d.writable().stream().map(home::resolve).toList();
    }

    List<Path> caches(String tool) {
        return caches(definition(tool));
    }

    /** The environment for the tool: {@code PATH}, {@code JAVA_HOME}, the proxy settings and the definition's variables. */
    Map<String, String> env(ToolDefinition d, Executable exe, ChildSandbox.ProxyRoute route, Path tmp) {
        Map<String, String> env = new LinkedHashMap<>();
        StringBuilder path = new StringBuilder();
        if (javaHome != null && d.javaHome()) {
            env.put("JAVA_HOME", javaHome);
            path.append(Path.of(javaHome, "bin")).append(':');
        }
        if (exe.searchDir() != null && !exe.searchDir().startsWith(workspace.root())) {
            path.append(exe.searchDir()).append(':');
        }
        path.append(BASE_PATH);
        env.put("PATH", path.toString());
        String proxyUrl = "http://" + route.user() + ":" + route.password() + "@127.0.0.1:" + route.port();
        switch (d.proxy()) {
            case MAVEN_SETTINGS, JAVA_OPTIONS -> env.put("JAVA_TOOL_OPTIONS", javaToolOptions(route, tmp));
            case NPM -> {
                env.put("npm_config_proxy", proxyUrl);
                env.put("npm_config_https_proxy", proxyUrl);
            }
            case PNPM -> {
                env.put("npm_config_proxy", proxyUrl);
                env.put("npm_config_https_proxy", proxyUrl);
                env.put("pnpm_config_proxy", proxyUrl);
                env.put("pnpm_config_https_proxy", proxyUrl);
                List<Path> caches = caches(d);
                if (!caches.isEmpty()) {
                    env.put(
                            "XDG_RUNTIME_DIR",
                            ownerOnlyFolder(caches.get(0).resolve("locks")).toString());
                }
            }
            case YARN -> {
                env.put("npm_config_proxy", proxyUrl);
                env.put("npm_config_https_proxy", proxyUrl);
                env.put("YARN_HTTP_PROXY", proxyUrl);
                env.put("YARN_HTTPS_PROXY", proxyUrl);
            }
            case ENV -> {
                for (String k : List.of("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy")) {
                    env.put(k, proxyUrl);
                }
                env.put("NO_PROXY", "localhost,127.0.0.1");
                env.put("no_proxy", "localhost,127.0.0.1");
            }
            case NONE -> {
                // No network for this tool.
            }
        }
        env.putAll(d.env());
        if (offline) {
            env.putAll(d.offlineEnv());
        }
        // A value that starts with ~/ is a folder in the home (spec 059), such as a cache the definition makes
        // writable.
        env.replaceAll((k, v) -> d.env().containsKey(k) || d.offlineEnv().containsKey(k) ? homePath(v) : v);
        return env;
    }

    private String homePath(String v) {
        return v.startsWith("~/") ? home.resolve(v.substring(2)).toString() : v;
    }

    Map<String, String> env(String tool, Executable exe, ChildSandbox.ProxyRoute route, Path tmp) {
        return env(definition(tool), exe, route, tmp);
    }

    /** Proxy system properties for every JVM a build starts, and the private temp folder. */
    static String javaToolOptions(ChildSandbox.ProxyRoute route, Path tmp) {
        List<String> o = new ArrayList<>();
        o.add("-Djava.io.tmpdir=" + tmp);
        // A dual-stack JVM socket to 127.0.0.1 is ::ffff:127.0.0.1, which Seatbelt's "localhost" doesn't match.
        o.add("-Djava.net.preferIPv4Stack=true");
        for (String scheme : List.of("http", "https")) {
            o.add("-D" + scheme + ".proxyHost=127.0.0.1");
            o.add("-D" + scheme + ".proxyPort=" + route.port());
            o.add("-D" + scheme + ".proxyUser=" + route.user());
            o.add("-D" + scheme + ".proxyPassword=" + route.password());
        }
        // The JDK refuses Basic proxy credentials for HTTPS tunnels unless this is cleared.
        o.add("-Djdk.http.auth.tunneling.disabledSchemes=");
        o.add("-Djdk.http.auth.proxying.disabledSchemes=");
        return String.join(" ", o);
    }

    /** Maven's global settings with the proxy (D-025): written once per session, 0600, next to the proxy socket. */
    static String mavenSettings(ChildSandbox.ProxyRoute route) {
        StringBuilder sb = new StringBuilder(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!-- Written by JHarness for this session. -->\n"
                        + "<settings xmlns=\"http://maven.apache.org/SETTINGS/1.0.0\">\n  <proxies>\n");
        for (String scheme : List.of("http", "https")) {
            sb.append("    <proxy><id>jharness-")
                    .append(scheme)
                    .append("</id><active>true</active><protocol>")
                    .append(scheme)
                    .append("</protocol><host>127.0.0.1</host><port>")
                    .append(route.port())
                    .append("</port><username>")
                    .append(xml(route.user()))
                    .append("</username><password>")
                    .append(xml(route.password()))
                    .append("</password><nonProxyHosts>localhost|127.0.0.1</nonProxyHosts></proxy>\n");
        }
        return sb.append("  </proxies>\n</settings>\n").toString();
    }

    static Path writeMavenSettings(ChildSandbox.ProxyRoute route) {
        Path dir = route.callerDir();
        Path f = route.settingsFile();
        try {
            Files.createDirectories(dir);
            Path t = Files.createTempFile(
                    dir,
                    "maven-settings",
                    ".tmp",
                    PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            Files.writeString(t, mavenSettings(route), StandardCharsets.UTF_8);
            Files.move(t, f, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            throw new UncheckedIOException("cannot write " + f, e);
        }
        return f;
    }

    public ProcessResult run(String tool, ObjectNode req) {
        Prepared r = prepare(tool, req);
        String held = hold(null, "a running " + tool + " child", r.grants().writable(), tool, r.def());
        try {
            // Seatbelt now and then refuses a connect to the proxy port with EPERM (spec 019). The tools
            // don't retry that themselves, so the whole approved run is repeated.
            return runner.retryingProxyRefusals(
                    r.exe().name(),
                    CallTimeout.of(req, timeout, max),
                    x -> ProcessRunner.proxyRefused(x.full(), r.route().port()),
                    t -> runner.run(r.exe(), r.argv(), r.dir(), t, r.env(), r.grants()));
        } finally {
            release(held);
        }
    }

    private record Prepared(
            Executable exe,
            List<String> argv,
            Map<String, String> env,
            ChildSandbox.Grants grants,
            ChildSandbox.ProxyRoute route,
            Path dir,
            ToolDefinition def) {}

    private Prepared prepare(String tool, ObjectNode req) {
        check(tool, req);
        ToolDefinition d = definition(tool);
        ChildSandbox sandbox = runner.sandbox();
        ChildSandbox.ProxyRoute route = sandbox.route();
        if (route == null) {
            throw new OperationException(tool + " needs the egress proxy, and this session has none");
        }
        Path dir = dir(d, req);
        Executable exe = executable(d, dir);
        Path settings = d.proxy() == Proxy.MAVEN_SETTINGS ? writeMavenSettings(route) : null;
        List<String> fromModel = new ArrayList<>();
        List<String> argv = args(d, req, settings, fromModel);
        List<Path> caches = caches(d);
        for (Path c : caches) {
            try {
                Files.createDirectories(c);
            } catch (IOException e) {
                throw new UncheckedIOException("cannot create " + c, e);
            }
        }
        Map<String, String> env = env(d, exe, route, sandbox.policy().tmp());
        Prepared out = new Prepared(
                exe,
                argv,
                env,
                grants(d, op(d, req), caches).withReads(reads(d)).withConfined(confined(d, argv, fromModel, settings)),
                route,
                dir,
                d);
        Runnable hook = afterPrepare;
        if (hook != null) {
            hook.run();
        }
        return out;
    }

    /** Tests only: runs after a run is prepared and before its folders are held. */
    private volatile Runnable afterPrepare;

    void afterPrepare(Runnable r) {
        this.afterPrepare = r;
    }

    /**
     * Review A1 of PR #308 (D-227): what in this run a trusted project's tool file or the model chose, which brings no folder
     * into a Linux child's root. A project's file: its fixed arguments and its environment (not the host's {@code PATH},
     * {@code JAVA_HOME} or the proxy's values). Any file: the arguments the model's field values made.
     */
    static ChildSandbox.Confined confined(ToolDefinition d, List<String> argv, List<String> fromModel, Path settings) {
        List<String> args = new ArrayList<>(fromModel);
        List<String> env = new ArrayList<>();
        if (d.source() == ToolDefinition.Source.PROJECT) {
            for (String a : argv) {
                if (settings == null || !a.equals(settings.toString())) {
                    args.add(a);
                }
            }
            env.addAll(d.env().keySet());
            env.addAll(d.offlineEnv().keySet());
        }
        return new ChildSandbox.Confined(args, env);
    }

    // --- Background processes (spec 092) -------------------------------------------------------

    /** One background process: what started it and the running child. */
    public record Started(
            String id, String tool, String op, String agent, String summary, ProcessRunner.Background process) {

        public String status() {
            return process.alive() ? "running" : process.stopped() ? "stopped" : "exited";
        }
    }

    private final Map<String, Started> processes = new java.util.LinkedHashMap<>();
    /**
     * Reviews L2 and N2 of PR #308: the folders every child of these tools may write, foreground or background, from just
     * before it starts until it ends; {@code alive} says whether it still runs.
     */
    private record Hold(String who, List<Path> writable, java.util.function.BooleanSupplier alive) {}

    private final Map<String, Hold> holds = new java.util.LinkedHashMap<>();
    private long nextHold = 1;

    /**
     * Review P2 of PR #308: holds the folders only while {@code def} is still the tool's definition, under the lock
     * {@link #useTools} swaps them in; a run prepared from definitions a reload has since replaced is refused, so a
     * reload's re-check after the swap counts every run that goes ahead.
     */
    private synchronized String hold(String key, String who, List<Path> writable, String tool, ToolDefinition def) {
        if (def != null) {
            ToolDefinition now = tools.get(tool);
            if (now != def
                    && (now == null
                            || !java.util.Objects.equals(now.hash(), def.hash())
                            || !now.writable().equals(def.writable()))) {
                throw new OperationException("tool " + tool
                        + " changed while this run was being set up (its file was reloaded); run it again");
            }
        }
        String k = key != null ? key : "run-" + nextHold++;
        holds.put(k, new Hold(who, placed(writable), () -> true));
        return k;
    }

    /**
     * Review Q2 of PR #308: each folder as written and where it leads when the child starts, fixed then, so a link changed
     * later doesn't move what a reload compares against while the child still writes the old place.
     */
    private static List<Path> placed(List<Path> writable) {
        java.util.LinkedHashSet<Path> out = new java.util.LinkedHashSet<>();
        for (Path w : writable) {
            List<Path> f = ToolDefinitions.forms(w);
            out.addAll(f == null ? List.of(w.toAbsolutePath().normalize()) : f);
        }
        return List.copyOf(out);
    }

    private synchronized void release(String key) {
        holds.remove(key);
    }

    private int nextProcess = 1;
    private volatile int maxProcesses = 4;
    private volatile int keepChars = 200_000;
    private volatile java.util.function.Consumer<Started> onProcessExit;
    private volatile boolean closed;

    /** The limits from the {@code processes} settings. */
    public void useProcessLimits(int max, int outputChars) {
        this.maxProcesses = max;
        this.keepChars = outputChars;
    }

    /** Runs when a background process ends by itself, not when it is stopped. */
    public void onProcessExit(java.util.function.Consumer<Started> c) {
        onProcessExit = c;
    }

    /** Whether another background process may start now: below the limit of running ones. */
    public synchronized void checkRoom() {
        long running =
                processes.values().stream().filter(x -> x.process().alive()).count();
        if (maxProcesses == 0) {
            throw new OperationException("background processes are off (processes.max is 0)");
        }
        if (running >= maxProcesses) {
            throw new OperationException(
                    running + " background processes are running, the most allowed (processes.max); "
                            + "stop one with api.stopProcess(id) first");
        }
    }

    /**
     * Starts an operation in the background ({@code api.tool(name, {op, background: true})}). With {@code waitFor}, waits until
     * its output contains that text, it ends, or the timeout passes; it keeps running in every case but the second.
     *
     * @return the process as JSON, with the output so far
     */
    public String startBackground(String tool, ObjectNode req, String agent, String waitFor) {
        if (closed) {
            throw new OperationException("the session is ending");
        }
        checkRoom();
        Duration wait = CallTimeout.of(req, timeout, max);
        Prepared r = prepare(tool, req);
        String id;
        synchronized (this) {
            id = "p" + nextProcess++;
        }
        String op = op(definition(tool), req);
        String summary = summary(tool, req);
        Integer port = port(tool, req);
        ChildSandbox.Grants grants = port == null ? r.grants() : r.grants().serving(port, null);
        Started[] self = new Started[1];
        String who = "the background process " + id + " (" + tool + ")";
        // Review N2 of PR #308: held before the child starts, so a reload never misses one already running.
        hold(id, who, grants.writable(), tool, r.def());
        ProcessRunner.Background b;
        try {
            b = runner.startBackground(id, r.exe(), r.argv(), r.dir(), r.env(), grants, keepChars, x -> {
                java.util.function.Consumer<Started> c = onProcessExit;
                if (c != null && self[0] != null && !x.stopped()) {
                    c.accept(self[0]);
                }
            });
        } catch (RuntimeException e) {
            release(id);
            throw e;
        }
        Started st = new Started(id, tool, op, agent, summary, b);
        self[0] = st;
        synchronized (this) {
            processes.put(id, st);
            Hold before = holds.get(id);
            holds.put(id, new Hold(who, before != null ? before.writable() : placed(grants.writable()), b::alive));
        }
        boolean matched = false;
        if (waitFor != null && !waitFor.isEmpty()) {
            long end = System.nanoTime() + wait.toNanos();
            long from = 0;
            while (true) {
                long total = b.total();
                String seen = b.read(Math.max(0, from - waitFor.length() + 1), Integer.MAX_VALUE);
                if (seen.contains(waitFor)) {
                    matched = true;
                    break;
                }
                from = total;
                if (!b.alive() || System.nanoTime() > end) {
                    break;
                }
                try {
                    Thread.sleep(100);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
        ObjectNode o = info(st);
        if (waitFor != null && !waitFor.isEmpty()) {
            o.put("matched", matched);
        }
        o.put("output", b.tail(runner.outputChars()));
        return Json.write(o);
    }

    private static ObjectNode info(Started st) {
        ProcessRunner.Background b = st.process();
        ObjectNode o = Json.object()
                .put("id", st.id())
                .put("tool", st.tool())
                .put("op", st.op())
                .put("agent", st.agent())
                .put("status", st.status());
        if (b.exitCode() != null && !b.alive()) {
            o.put("exitCode", b.exitCode());
        } else {
            o.putNull("exitCode");
        }
        if (b.serves() != 0) {
            o.put("serves", b.serves()).put("url", url(b.serves()));
        }
        return o.put("durationMs", b.durationMs()).put("outputChars", b.total());
    }

    /** Spec 093, 096: the port a request's operation serves: fixed, or its port field's value or default; null if none. */
    Integer port(String tool, ObjectNode req) {
        ToolDefinition d = definition(tool);
        String op = op(d, req);
        String field = d.servesField(op);
        if (field == null) {
            return d.serves(op);
        }
        JsonNode v = values(d, op, req).get(field);
        return v == null ? null : v.asInt();
    }

    /** Spec 093: where the user opens a server on {@code port}. */
    public static String url(int port) {
        return "http://localhost:" + port;
    }

    /**
     * Spec 093: what the approval question adds for an operation that serves a port in the background, or null. On macOS,
     * Seatbelt can't keep a server that listens on all addresses from the network (D-126).
     */
    public String serving(String tool, ObjectNode req) {
        Integer port = port(tool, req);
        if (port == null) {
            return null;
        }
        return "serving " + url(port)
                + (runner.sandbox().mechanism() == ChildSandbox.Mechanism.SEATBELT
                        ? ", which your network may reach too"
                        : "");
    }

    /** {@code api.processes()}: every background process of the session, oldest first. */
    public synchronized String processesJson() {
        var a = Json.array();
        processes.values().forEach(st -> a.add(info(st)));
        return Json.write(a);
    }

    /**
     * Reviews L2 and N2 of PR #308: the folders every child of these tools still running may write, foreground or
     * background, whatever tool file started it, so a reload refuses a {@code reads} entry there until it ends.
     */
    public synchronized List<ToolDefinitions.Writes> runningWrites() {
        holds.values().removeIf(h -> !h.alive().getAsBoolean());
        List<ToolDefinitions.Writes> out = new ArrayList<>();
        for (Hold h : holds.values()) {
            for (Path w : h.writable()) {
                out.add(new ToolDefinitions.Writes(h.who(), w.toString()));
            }
        }
        return out;
    }

    /** The background processes, oldest first. */
    public synchronized List<Started> started() {
        return List.copyOf(processes.values());
    }

    private synchronized Started find(String id) {
        Started st = processes.get(id == null ? "" : id.strip());
        if (st == null) {
            throw new OperationException("no background process " + id
                    + (processes.isEmpty() ? "" : " (known: " + String.join(", ", processes.keySet()) + ")"));
        }
        return st;
    }

    /**
     * {@code api.processOutput({id, from})}: without {@code from}, the last {@code max} characters; with it, up to {@code max}
     * from that offset. {@code next} is where to go on; {@code skipped} counts characters no longer kept.
     */
    public String processOutput(String id, Long from) {
        int max = runner.outputChars();
        Started st = find(id);
        ProcessRunner.Background b = st.process();
        long total = b.total();
        long first = b.first();
        long start = from == null ? Math.max(first, total - max) : from;
        if (start < 0 || start > total) {
            throw new OperationException("\"from\" must be from 0 to " + total + ", the characters printed so far");
        }
        String text = b.read(start, max);
        long begin = Math.max(start, first);
        ObjectNode o = info(st);
        o.put("from", begin)
                .put("next", begin + text.length())
                .put("skipped", begin - start)
                .put("output", text);
        return Json.write(o);
    }

    /** {@code api.stopProcess(id)}: stops it and what it started. */
    public String stopProcess(String id) {
        Started st = find(id);
        st.process().stop();
        ObjectNode o = info(st);
        return Json.write(o);
    }

    /** Stops every running background process; the session calls this when it ends. Returns their ids. */
    public List<String> stopAll() {
        List<String> ids = new ArrayList<>();
        for (Started st : started()) {
            if (st.process().alive()) {
                st.process().stop();
                ids.add(st.id());
            }
        }
        return ids;
    }

    /** At the session's end: no new process starts, and the running ones stop. */
    public void close() {
        closed = true;
        stopAll();
    }

    /** {@code loopback} (only in the user's own definitions, D-050) adds any loopback port; {@code proxy: none} gets no network. */
    static ChildSandbox.Grants grants(ToolDefinition d, List<Path> caches) {
        boolean network = d.proxy() != Proxy.NONE;
        return new ChildSandbox.Grants(caches, network, network && d.loopback());
    }

    /** As above; an operation with {@code "userTemp": true} also writes the user's temp folder on macOS (spec 101, D-134). */
    static ChildSandbox.Grants grants(ToolDefinition d, String op, List<Path> caches) {
        ChildSandbox.Grants g = grants(d, caches);
        return d.userTemp(op) ? g.withUserTemp() : g;
    }

    /** Spec 186: whether the user's own definition gives Maven's user settings, {@code ~/.m2/settings.xml}, back. */
    boolean readsUserMavenSettings(ToolDefinition d) {
        Path user = home.resolve(".m2/settings.xml").toAbsolutePath().normalize();
        return reads(d).home().stream()
                .anyMatch(p -> p.toAbsolutePath().normalize().equals(user));
    }

    /** Spec 177: the hidden paths the user's own definition gives this tool back, read-only. */
    ChildSandbox.Reads reads(ToolDefinition d) {
        List<Path> h = new ArrayList<>();
        List<String> w = new ArrayList<>();
        for (String r : d.reads()) {
            if (r.startsWith("~/")) {
                h.add(home.resolve(r.substring(2)));
            } else {
                w.add(r);
            }
        }
        return new ChildSandbox.Reads(h, w, false);
    }

    /** How a refused write reads in a tool's output: Linux's read-only binds, macOS's Seatbelt, a plain mode bit, or Gradle's own wording. */
    static final java.util.regex.Pattern WRITE_REFUSED = java.util.regex.Pattern.compile(
            "read-only file system|operation not permitted|permission denied|failed to create directory",
            java.util.regex.Pattern.CASE_INSENSITIVE);

    /**
     * The result {@code api.tool} returns (spec 060): with a {@code hint} when the run failed and its output looks like a
     * refused write. The hint says where the tool may write, so the model tells the user instead of guessing.
     */
    public String toJson(String tool, ProcessResult r) {
        String json = GitOperations.toJson(r);
        String hint = hint(
                tool,
                r,
                runner.sandbox() == null
                        ? ChildSandbox.Mechanism.NONE
                        : runner.sandbox().mechanism());
        if (hint == null) {
            return json;
        }
        ObjectNode o = Json.parseObject(json);
        o.put("hint", hint);
        return Json.write(o);
    }

    /**
     * The hint for a failed run, or null: a hidden file's, else a refused write's; then, on macOS, the keychain's when the
     * output mentions it (spec 184), after the other.
     */
    String hint(String tool, ProcessResult r, ChildSandbox.Mechanism m) {
        String first = readHint(tool, r);
        if (first == null) {
            first = writeHint(tool, r);
        }
        List<String> parts = new ArrayList<>();
        for (String h : new String[] {first, unlistedHint(tool, r), keychainHint(tool, r, m)}) {
            if (h != null) {
                parts.add(h);
            }
        }
        return parts.isEmpty() ? null : String.join(" ", parts);
    }

    /**
     * Spec 197 (D-227): a failed run whose output names paths its child's root on Linux didn't hold gets a hint naming the
     * setting that adds them. Only the user adds that entry.
     */
    static String unlistedHint(String tool, ProcessResult r) {
        if (r.exitCode() == 0 || r.unlisted().isEmpty()) {
            return null;
        }
        // Review A3 of PR #308: no path here, since the run's output chose which ones the host looked up; the user's
        // process.unlisted event names them.
        return "If this failed because a file or folder outside the workspace isn't there: on Linux the OS sandbox shows "
                + tool
                + " only the system folders, its own toolchain's, the workspace and the folders the user's settings add, and no api call"
                + " can change that. Tell the user: the session's log names what it didn't see (process.unlisted); if "
                + tool
                + " needs it, they (not the agent) add it to processes.readable in their own JHarness settings, which every process then reads"
                + " read-only.";
    }

    /**
     * Spec 177: a failed run whose output names a path the OS sandbox hid from it, home or workspace, gets a hint naming the
     * file and the {@code reads} entry that gives it back. Only the user adds that entry.
     */
    String readHint(String tool, ProcessResult r) {
        if (r.exitCode() == 0) {
            return null;
        }
        ChildSandbox sandbox = runner.sandbox();
        String out = r.output();
        ToolDefinition d = definition(tool);
        List<String> named = new ArrayList<>();
        java.util.Set<String> given = new java.util.HashSet<>(d.reads());
        for (String h : ChildSandbox.HOME_HIDDEN) {
            String entry = "~/" + h;
            if (!h.equals(".jharness")
                    && !h.equals(dev.jharness.security.HiddenHome.KEYCHAINS)
                    && !given.contains(entry)
                    && (out.contains(home.resolve(h).toString()) || out.contains(entry))) {
                named.add(entry);
            }
        }
        Path ws = workspace.root();
        try {
            for (Path p :
                    sandbox == null ? List.<Path>of() : ChildSandbox.deniedInWorkspace(sandbox.policy(), d.reads())) {
                String rel = ws.relativize(p).toString().replace('\\', '/');
                if (p.startsWith(ws) && (out.contains(p.toString()) || out.contains(rel))) {
                    named.add(rel);
                }
            }
        } catch (RuntimeException e) {
            // Too many to list: the run itself said so.
        }
        if (named.isEmpty()) {
            return null;
        }
        String list = String.join(", ", named.stream().distinct().limit(5).toList());
        return "If this failed reading " + list + ": the OS sandbox hides " + (named.size() == 1 ? "it" : "them")
                + " from " + tool + " (" + hiddenOnes(sandbox == null ? null : sandbox.mechanism())
                + "). No api call can change that."
                + " Tell the user: if " + tool + " needs " + (named.size() == 1 ? "it" : "them")
                + ", they (not the agent) add \"reads\": ["
                + String.join(
                        ", ",
                        named.stream()
                                .distinct()
                                .limit(5)
                                .map(x -> "\"" + x + "\"")
                                .toList()) + "] to ~/.jharness/tools/" + tool
                + ".json, which " + tool + " then reads read-only.";
    }

    /** What a process finds at a file the OS sandbox hides: Linux shows an empty one in its place, macOS only refuses. */
    static String hiddenOnes(ChildSandbox.Mechanism m) {
        return "credential files under the home and the workspace's deny-listed files "
                + (m == ChildSandbox.Mechanism.SEATBELT
                        ? "are refused, as if without permission"
                        : m == ChildSandbox.Mechanism.BUBBLEWRAP
                                ? "read as empty, or aren't there"
                                : "read as empty on Linux and are refused on macOS");
    }

    /**
     * Spec 184 (D-220): on macOS a failed run whose output mentions the keychain, even loosely, gets a conditional hint: the
     * OS sandbox keeps every tool from it, and the user passes the token another way.
     */
    static String keychainHint(String tool, ProcessResult r, ChildSandbox.Mechanism m) {
        if (r.exitCode() == 0 || !ChildSandbox.keychainMentioned(m, r.output())) {
            return null;
        }
        return "If " + tool
                + " reads a token from the macOS keychain: the OS sandbox keeps the keychain out of reach of every tool"
                + " JHarness runs, and no api call can change that. Tell the user: they (not the agent) pass the token another way, such"
                + " as a variable in \"env\" in ~/.jharness/tools/" + tool + ".json, or a credential file " + tool
                + " reads, given with"
                + " \"reads\" there; the user guide's \"Tokens kept in the keychain\" section has the steps.";
    }

    String writeHint(String tool, ProcessResult r) {
        if (r.exitCode() == 0 || !WRITE_REFUSED.matcher(r.output()).find()) {
            return null;
        }
        List<String> where =
                new ArrayList<>(List.of("the workspace (except .jharness/)", "a private temp folder ($TMPDIR)"));
        for (Path c : caches(definition(tool))) {
            where.add(c.startsWith(home) ? "~/" + home.relativize(c) : c.toString());
        }
        return "If this failed on a refused write: the OS sandbox lets " + tool + " write only to "
                + String.join(", ", where)
                + ". Other folders, such as a default cache elsewhere in the home, are refused, and no api call can change that. "
                + "Tell the user: the folders and variables come from the tool's definition (jharness tools show "
                + tool
                + "), and jharness tools reset " + tool + " writes the one this JHarness ships.";
    }

    /**
     * The detail for permission prompts and saved rules: the tool, where its definition came from and
     * the operation, keyed with the resolved executable so "always" doesn't carry over to another program.
     */
    public ObjectNode detail(String tool, ObjectNode req) {
        ToolDefinition d = definition(tool);
        String op = op(d, req);
        Path dir = dir(d, req);
        Executable exe = executable(d, dir);
        ObjectNode o = Json.object()
                .put("tool", tool)
                .put("source", d.source().wire())
                .put("executable", exe.path().toString())
                .put("op", tool + " " + op + " (" + exe.path() + ")");
        if (!dir.equals(workspace.root())) {
            o.put("folder", workspace.relative(dir));
        }
        return o;
    }

    /**
     * What the approval question shows (spec 023): the operation and the fields that change it, e.g.
     * {@code maven package · skipTests, profiles dev}; a project's tool says so.
     */
    public String summary(String tool, ObjectNode req) {
        ToolDefinition d = definition(tool);
        String op = op(d, req);
        StringBuilder b = new StringBuilder(tool).append(' ').append(op);
        // Spec 149: an argument built from two or more fields, such as {package}{version}, shows as the tool gets it:
        // zod@^3.
        Set<String> shown = new java.util.HashSet<>();
        for (String x : d.operations().get(op)) {
            Matcher m = ToolDefinition.PLACEHOLDER.matcher(x);
            List<String> in = new ArrayList<>();
            while (m.find()) {
                in.add(m.group(1));
            }
            if (in.size() < 2 || in.stream().noneMatch(f -> given(req.get(f)))) {
                continue;
            }
            StringBuilder sb = new StringBuilder();
            m.reset();
            while (m.find()) {
                JsonNode n = req.get(m.group(1));
                m.appendReplacement(
                        sb,
                        Matcher.quoteReplacement(
                                given(n) ? expand(d.fields().get(m.group(1)), n).getFirst() : ""));
            }
            m.appendTail(sb);
            b.append(' ').append(sb);
            shown.addAll(in);
        }
        List<String> parts = new ArrayList<>();
        for (String f : d.fieldsOf(op)) {
            JsonNode n = req.get(f);
            if (!given(n) || shown.contains(f)) {
                continue;
            }
            parts.add(n.isBoolean() ? f : f + " " + n.asText());
        }
        if (!parts.isEmpty()) {
            b.append(" · ").append(String.join(", ", parts));
        }
        Path dir = dir(d, req);
        if (!dir.equals(workspace.root())) {
            b.append(" · in ").append(workspace.relative(dir)).append('/');
        }
        if (d.source() == ToolDefinition.Source.PROJECT) {
            b.append(" (the project's tool)");
        }
        return b.toString();
    }

    private static boolean given(JsonNode n) {
        return n != null && !n.isNull() && !(n.isBoolean() && !n.asBoolean());
    }

    /** {@code api.tools()}: every tool with its operations and fields, and whether it can run here. */
    public String list() {
        ArrayNode out = Json.array();
        for (ToolDefinition d : tools.tools().values()) {
            ObjectNode o = d.describe();
            String reason = null;
            if (!trusted) {
                reason = "this project isn't trusted";
            } else if (onPath.get(d.name()) == null
                    && (d.wrapper() == null
                            || !Files.exists(
                                    workspace.root().resolve(d.wrapper().file())))) {
                reason = d.executable() + " was not found on PATH outside the workspace";
            }
            o.put("available", reason == null);
            if (reason != null) {
                o.put("reason", reason);
            }
            out.add(o);
        }
        tools.errors()
                .forEach((n, e) -> out.add(
                        Json.object().put("name", n).put("available", false).put("reason", e)));
        return Json.write(out);
    }

    private Set<String> scripts(Path dir) {
        Path pkg = dir.resolve("package.json");
        try {
            JsonNode root = Json.parse(Files.readString(pkg, StandardCharsets.UTF_8));
            Set<String> s = new TreeSet<>();
            root.path("scripts").fieldNames().forEachRemaining(s::add);
            return s;
        } catch (IOException e) {
            throw new OperationException(
                    dir.equals(workspace.root())
                            ? "no package.json in the workspace"
                            : "no package.json in " + workspace.relative(dir) + "/");
        } catch (IllegalArgumentException e) {
            throw new OperationException(shown(dir, "package.json") + " is not valid JSON: " + e.getMessage());
        }
    }

    /**
     * A folder field's value as the tool sees it: relative to the folder it runs in ({@code dir}), which the value must be inside.
     */
    private String folder(String field, String value, Path dir) {
        Path real = folderPath(field, dir.resolve(value).toString());
        if (!real.startsWith(dir)) {
            throw new OperationException("\"" + field + "\" must be a folder inside " + workspace.relative(dir)
                    + "/, where the tool runs: " + value);
        }
        String rel = dir.relativize(real).toString().replace('\\', '/');
        if (rel.isEmpty()) {
            throw new OperationException("\"" + field + "\" must be a sub-folder; leave it out to build everything");
        }
        return rel.startsWith("-") ? "./" + rel : rel;
    }

    /**
     * Spec 150, D-185: the folder an operation runs in. The workspace root unless the tool declares {@code folder} and the request
     * names one: an existing folder inside the workspace (symlinks followed and checked), not in .git or .jharness, not on the deny list.
     */
    Path dir(ToolDefinition d, ObjectNode req) {
        JsonNode v = req.get(ToolDefinition.FOLDER);
        if (d.folder() == null || v == null || v.isNull()) {
            return workspace.root();
        }
        String err = ToolDefinition.valueError(d.folder(), v);
        if (err != null) {
            throw new OperationException(err);
        }
        return folderPath(ToolDefinition.FOLDER, v.asText());
    }

    /** An existing folder of the workspace that is not in .git, not in .jharness and not on the deny list, as a real path. */
    private Path folderPath(String field, String value) {
        Path real;
        try {
            real = workspace.resolve(value);
        } catch (Workspace.PathException e) {
            throw new OperationException("\"" + field + "\": " + e.getMessage());
        }
        if (!Files.isDirectory(real)) {
            throw new OperationException("\"" + field + "\" must be a folder in the workspace: " + value);
        }
        String rel = workspace.relative(real);
        if (!rel.equals(".")) {
            for (String part : rel.split("/")) {
                if (Spelling.same(part, ".git") || Spelling.same(part, ".jharness")) {
                    throw new OperationException("\"" + field + "\" can't be in " + part + "/: " + value);
                }
            }
            if (deny.denied(rel)) {
                throw new OperationException("\"" + field + "\" is on the deny list (files.deny): " + value);
            }
        }
        return real;
    }

    static String xml(String s) {
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    @Override
    public String toString() {
        return "BuildOperations[" + workspace.root().getFileName() + ", trusted=" + trusted + ", tools="
                + onPath.keySet() + "]";
    }
}
