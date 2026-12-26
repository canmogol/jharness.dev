package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;

/**
 * The {@code languageServers} section (spec 166, D-202): language servers JHarness starts when the agent edits a matching
 * file, for their diagnostics. Shipped entries for Java, TypeScript, Go and Python are used only when their program is on
 * {@code PATH}; the user's settings change or add servers. A trusted project may only turn servers the user's settings or
 * the shipped entries define on or off ({@link #projectLayer}); an untrusted project sets nothing.
 *
 * <pre>
 * "languageServers": {
 *   "go": {"command": "gopls", "files": ["*.go"], "rootMarkers": ["go.work", "go.mod"], "programs": ["go"]},
 *   "python": {"enabled": false}
 * }
 * </pre>
 */
public record LanguageServerSettings(Map<String, Server> servers) {

    /**
     * One server.
     *
     * @param command a program looked up on {@code PATH}, never a path
     * @param args its arguments; {@code {cache}} becomes the server's own cache folder for this project
     * @param files globs of the files it checks: without {@code /} they match the file name at any depth
     * @param rootMarkers files whose folder is the server's root (nearest above the edited file); the workspace otherwise
     * @param programs other programs it runs (such as {@code go}); their {@code PATH} folders are added to its {@code PATH}
     * @param env variables for it; {@code {cache}} works here too, and {@code {home}} is the user's home. A value that is one
     *     absolute path is readable to the server (spec 197)
     * @param writable folders below the home it may write, as {@code ~/…}
     * @param network whether it may reach the network, through the egress proxy; off by default
     * @param languageId the LSP language id; by file extension when null
     * @param initializationOptions sent in {@code initialize}; null for none
     * @param edits spec 180: the limits of {@code api.code}'s edits and requests
     */
    public record Server(
            String name,
            boolean enabled,
            String command,
            List<String> args,
            List<String> files,
            List<String> rootMarkers,
            List<String> programs,
            Map<String, String> env,
            List<String> writable,
            boolean network,
            String languageId,
            JsonNode initializationOptions,
            Duration settle,
            Duration maxWait,
            Duration start,
            Duration idle,
            long memoryBytes,
            Duration cpu,
            int maxDiagnostics,
            Edits edits) {

        public Server {
            args = List.copyOf(args);
            files = List.copyOf(files);
            rootMarkers = List.copyOf(rootMarkers);
            programs = List.copyOf(programs);
            env = Collections.unmodifiableMap(new LinkedHashMap<>(env));
            writable = List.copyOf(writable);
        }
    }

    /**
     * Spec 180 (D-229): how much one {@code api.code} edit may touch and how long one request to the server may take.
     *
     * @param maxFiles files one edit may change, create or rename
     * @param maxEdits text edits and document changes one edit may hold, all files together
     * @param maxBytes bytes of text one edit may write, all files together
     * @param request the longest wait for one request, the server's start included
     */
    public record Edits(int maxFiles, int maxEdits, long maxBytes, Duration request) {
        public static final Edits DEFAULTS = new Edits(50, 5000, 4L << 20, Duration.ofSeconds(30));
    }

    static final Pattern NAME = Pattern.compile("[a-z][a-z0-9-]{0,31}");
    static final Pattern PROGRAM = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._+-]{0,63}");
    static final Pattern ENV = Pattern.compile("[A-Za-z_][A-Za-z0-9_]{0,63}");
    static final Pattern LANGUAGE_ID = Pattern.compile("[a-z][a-z0-9_.-]{0,31}");
    static final Set<String> KEYS = Set.of(
            "enabled",
            "command",
            "args",
            "files",
            "rootMarkers",
            "programs",
            "env",
            "writable",
            "network",
            "languageId",
            "initializationOptions",
            "settle",
            "wait",
            "start",
            "idle",
            "memory",
            "cpu",
            "maxDiagnostics",
            "editFiles",
            "editCount",
            "editBytes",
            "request");
    /** What a trusted project may set for a server. */
    public static final Set<String> PROJECT_KEYS = Set.of("enabled");

    static final int MAX_LIST = 32;
    static final int MAX_INIT_OPTIONS = 16 * 1024;

    // Limits: a setting may change a value within its range, never remove it (constitution Article III's rule for
    // limits).
    public static final Duration SETTLE = Duration.ofMillis(500);
    public static final Duration WAIT = Duration.ofSeconds(5);
    public static final Duration START = Duration.ofSeconds(60);
    public static final Duration IDLE = Duration.ofMinutes(15);
    public static final long MEMORY = 2L << 30;
    public static final Duration CPU = Duration.ofHours(1);
    public static final int MAX_DIAGNOSTICS = 20;

    /**
     * The shipped servers. Each needs its program on {@code PATH}; none downloads anything (network off, and Go's module
     * proxy and toolchain downloads turned off). Spec 225:
     *
     * <ul>
     *   <li>jdtls keeps its configuration, and everything Java puts in the home ({@code user.home}), in its cache folder: the
     *       home is read-only in the sandbox. Maven reads the user's {@code ~/.m2/repository} behind a repository of its own
     *       there ({@code maven.repo.local.tail}); {@code M2_REPO} only makes that folder readable. Offline, no
     *       {@code .project} files in the workspace, and no classes in {@code target}, where Maven would take them for its own.
     *   <li>typescript-language-server's second, syntax-only server answers while the project loads, with a rename of the
     *       open files alone; without it a request waits for the project.
     *   <li>Go's module cache in its default place is readable: {@code JHARNESS_READS} means nothing to Go, which still
     *       finds the cache by the user's {@code GOPATH}, {@code GOMODCACHE} or {@code go env -w}.
     * </ul>
     */
    public static final String SHIPPED = """
            {
              "java": {"command": "jdtls", "args": ["-data", "{cache}/workspace", "-configuration", "{cache}/configuration"],
                       "files": ["*.java"],
                       "rootMarkers": ["pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"],
                       "programs": ["java", "python3"],
                       "env": {"JAVA_TOOL_OPTIONS": "-Duser.home=\\"{cache}/home\\" -Dmaven.repo.local.tail=\\"{home}/.m2/repository\\" -Djava.import.generatesMetadataFilesAtProjectRoot=false",
                               "M2_REPO": "{home}/.m2/repository"},
                       "initializationOptions": {"settings": {"java": {"autobuild": {"enabled": false},
                               "import": {"maven": {"offline": {"enabled": true}}, "gradle": {"offline": {"enabled": true}}}}}}},
              "typescript": {"command": "typescript-language-server", "args": ["--stdio"],
                       "files": ["*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.jsx", "*.mjs", "*.cjs"],
                       "rootMarkers": ["tsconfig.json", "jsconfig.json", "package.json"], "programs": ["node"],
                       "initializationOptions": {"tsserver": {"useSyntaxServer": "never"}}},
              "go": {"command": "gopls", "files": ["*.go"], "rootMarkers": ["go.work", "go.mod"], "programs": ["go"],
                       "env": {"GOPROXY": "off", "GOTOOLCHAIN": "local", "GOFLAGS": "-mod=readonly", "JHARNESS_READS": "{home}/go/pkg/mod",
                               "GOCACHE": "{cache}/go-build",
                               "GOPLSCACHE": "{cache}/gopls"}},
              "python": {"command": "pyright-langserver", "args": ["--stdio"], "files": ["*.py", "*.pyi"],
                       "rootMarkers": ["pyproject.toml", "pyrightconfig.json", "setup.py", "setup.cfg", "requirements.txt"],
                       "programs": ["node"]}
            }
            """;

    public LanguageServerSettings {
        servers = Collections.unmodifiableMap(new LinkedHashMap<>(servers));
    }

    /** The shipped servers alone. */
    public static LanguageServerSettings defaults() {
        try {
            return parse(null, "shipped languageServers");
        } catch (ConfigException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The servers that are turned on. */
    public List<Server> enabled() {
        return servers.values().stream().filter(Server::enabled).toList();
    }

    /** The names a project may refer to: the shipped servers' and those in {@code user} (the user's own section, or null). */
    public static Set<String> knownNames(JsonNode user) {
        Set<String> names = new TreeSet<>();
        Json.parseObject(SHIPPED).fieldNames().forEachRemaining(names::add);
        if (user != null && user.isObject()) {
            user.fieldNames().forEachRemaining(names::add);
        }
        return names;
    }

    /**
     * A trusted project's {@code languageServers}: only {@code enabled}, only for servers in {@code known}. What it may not
     * set is left out and named in {@code ignored}.
     */
    public static ObjectNode projectLayer(JsonNode project, Set<String> known, List<String> ignored) {
        ObjectNode kept = Json.object();
        if (project == null || !project.isObject()) {
            if (project != null) {
                ignored.add("languageServers");
            }
            return kept;
        }
        for (var e : project.properties()) {
            String name = e.getKey();
            if (!known.contains(name) || !e.getValue().isObject()) {
                ignored.add("languageServers." + name);
                continue;
            }
            for (var k : e.getValue().properties()) {
                if (PROJECT_KEYS.contains(k.getKey()) && k.getValue().isBoolean()) {
                    kept.withObjectProperty(name).set(k.getKey(), k.getValue());
                } else {
                    ignored.add("languageServers." + name + "." + k.getKey());
                }
            }
        }
        return kept;
    }

    /** The shipped servers with {@code section} merged over them, key by key. */
    static LanguageServerSettings parse(JsonNode section, String source) throws ConfigException {
        if (section != null && !section.isObject()) {
            throw new ConfigException(source + ": \"languageServers\" must be an object of server name to server");
        }
        ObjectNode all = Json.parseObject(SHIPPED);
        if (section != null) {
            for (var e : section.properties()) {
                if (!NAME.matcher(e.getKey()).matches()) {
                    throw new ConfigException(source + ": languageServers." + e.getKey()
                            + ": server names use lower-case letters, digits and '-', such as go");
                }
                if (!e.getValue().isObject()) {
                    throw new ConfigException(source + ": languageServers." + e.getKey() + " must be an object");
                }
                ObjectNode into = all.has(e.getKey()) ? (ObjectNode) all.get(e.getKey()) : all.putObject(e.getKey());
                for (var k : e.getValue().properties()) {
                    if (MERGED_KEYS.contains(k.getKey())) {
                        merge(into, k.getKey(), k.getValue());
                    } else {
                        into.set(k.getKey(), k.getValue());
                    }
                }
            }
        }
        Map<String, Server> out = new LinkedHashMap<>();
        for (var e : all.properties()) {
            out.put(e.getKey(), server(e.getKey(), e.getValue(), source + ": languageServers." + e.getKey()));
        }
        return new LanguageServerSettings(out);
    }

    /**
     * Objects a user's entry adds to rather than replaces, name by name: setting {@code JAVA_HOME} or
     * {@code tsserver.path} must not drop what the shipped entry needs to work (spec 225).
     */
    private static final Set<String> MERGED_KEYS = Set.of("env", "initializationOptions");

    private static void merge(ObjectNode into, String key, JsonNode value) {
        if (value.isObject() && into.get(key) instanceof ObjectNode have) {
            value.properties().forEach(e -> merge(have, e.getKey(), e.getValue()));
        } else {
            into.set(key, value);
        }
    }

    private static Server server(String name, JsonNode n, String where) throws ConfigException {
        for (var it = n.fieldNames(); it.hasNext(); ) {
            String k = it.next();
            if (!KEYS.contains(k)) {
                throw new ConfigException(where + "." + k + " is not a known setting (known: "
                        + String.join(", ", new TreeSet<>(KEYS)) + ")");
            }
        }
        boolean enabled = bool(n, "enabled", true, where);
        String command = n.has("command") && n.get("command").isTextual()
                ? n.get("command").asText()
                : null;
        if (n.has("command") && command == null) {
            throw new ConfigException(where + ".command must be a string");
        }
        if (command == null) {
            throw new ConfigException(where + " needs \"command\", a program on PATH such as gopls");
        }
        if (!PROGRAM.matcher(command).matches()) {
            throw new ConfigException(
                    where + ".command must be a program name looked up on PATH, such as gopls, not a path");
        }
        List<String> files = strings(n.get("files"), where + ".files");
        if (files.isEmpty()) {
            throw new ConfigException(where + ".files must name at least one glob, such as \"*.go\"");
        }
        for (String f : files) {
            if (f.startsWith("/") || f.contains("..")) {
                throw new ConfigException(
                        where + ".files entries are globs inside the workspace, such as \"*.go\" or \"web/**/*.ts\"");
            }
            try {
                Glob.check(f);
            } catch (java.util.regex.PatternSyntaxException e) {
                throw new ConfigException(where + ".files: \"" + f + "\" is not a valid glob: " + Glob.why(e));
            }
        }
        List<String> markers = strings(n.get("rootMarkers"), where + ".rootMarkers");
        for (String m : markers) {
            if (m.contains("/") || m.equals(".") || m.equals("..")) {
                throw new ConfigException(where + ".rootMarkers entries are file names, such as go.mod");
            }
        }
        List<String> programs = strings(n.get("programs"), where + ".programs");
        for (String p : programs) {
            if (!PROGRAM.matcher(p).matches()) {
                throw new ConfigException(where + ".programs entries are program names looked up on PATH, such as go");
            }
        }
        List<String> writable = strings(n.get("writable"), where + ".writable");
        for (String w : writable) {
            if (!w.startsWith("~/") || w.contains("..") || w.length() < 3) {
                throw new ConfigException(where + ".writable entries are folders below your home, written as ~/…");
            }
        }
        Map<String, String> env = new LinkedHashMap<>();
        JsonNode en = n.get("env");
        if (en != null) {
            if (!en.isObject()) {
                throw new ConfigException(where + ".env must map variable names to strings");
            }
            for (var e : en.properties()) {
                if (!ENV.matcher(e.getKey()).matches()
                        || !e.getValue().isTextual()
                        || e.getValue().asText().indexOf('\0') >= 0) {
                    throw new ConfigException(where + ".env." + e.getKey() + ": expected a string value");
                }
                env.put(e.getKey(), e.getValue().asText());
            }
        }
        String languageId = null;
        if (n.has("languageId")) {
            languageId = n.get("languageId").asText("");
            if (!n.get("languageId").isTextual()
                    || !LANGUAGE_ID.matcher(languageId).matches()) {
                throw new ConfigException(where + ".languageId must be an LSP language id, such as go");
            }
        }
        JsonNode init = n.get("initializationOptions");
        if (init != null && (!init.isObject() || Json.write(init).length() > MAX_INIT_OPTIONS)) {
            throw new ConfigException(where + ".initializationOptions must be an object of at most 16 KB");
        }
        Duration settle = duration(n, "settle", SETTLE, Duration.ofMillis(100), Duration.ofSeconds(10), where);
        Duration wait = duration(n, "wait", WAIT, Duration.ofSeconds(1), Duration.ofSeconds(60), where);
        Duration start = duration(n, "start", START, Duration.ofSeconds(5), Duration.ofMinutes(10), where);
        Duration idle = duration(n, "idle", IDLE, Duration.ofMinutes(1), Duration.ofHours(24), where);
        Duration cpu = duration(n, "cpu", CPU, Duration.ofSeconds(10), Duration.ofHours(24), where);
        long memory = MEMORY;
        if (n.has("memory")) {
            String c = n.get("memory").isTextual() ? Units.size(n.get("memory").asText()) : null;
            long b = c == null ? -1 : Units.bytes(c);
            if (b < (64L << 20) || b > (32L << 30)) {
                throw new ConfigException(where + ".memory: expected a size from 64MB to 32GB, such as 2GB");
            }
            memory = b;
        }
        int max = MAX_DIAGNOSTICS;
        if (n.has("maxDiagnostics")) {
            JsonNode m = n.get("maxDiagnostics");
            if (!m.isInt() || m.asInt() < 1 || m.asInt() > 200) {
                throw new ConfigException(where + ".maxDiagnostics: expected a whole number from 1 to 200");
            }
            max = m.asInt();
        }
        // Spec 180: the limits of api.code; like every limit, a setting moves them within their range.
        int editFiles = Edits.DEFAULTS.maxFiles();
        if (n.has("editFiles")) {
            JsonNode m = n.get("editFiles");
            if (!m.isInt() || m.asInt() < 1 || m.asInt() > 1000) {
                throw new ConfigException(where + ".editFiles: expected a whole number from 1 to 1000");
            }
            editFiles = m.asInt();
        }
        int editCount = Edits.DEFAULTS.maxEdits();
        if (n.has("editCount")) {
            JsonNode m = n.get("editCount");
            if (!m.isInt() || m.asInt() < 1 || m.asInt() > 100_000) {
                throw new ConfigException(where + ".editCount: expected a whole number from 1 to 100000");
            }
            editCount = m.asInt();
        }
        long editBytes = Edits.DEFAULTS.maxBytes();
        if (n.has("editBytes")) {
            String c = n.get("editBytes").isTextual()
                    ? Units.size(n.get("editBytes").asText())
                    : null;
            long b = c == null ? -1 : Units.bytes(c);
            if (b < (64L << 10) || b > (64L << 20)) {
                throw new ConfigException(where + ".editBytes: expected a size from 64KB to 64MB, such as 4MB");
            }
            editBytes = b;
        }
        Duration request =
                duration(n, "request", Edits.DEFAULTS.request(), Duration.ofSeconds(1), Duration.ofMinutes(10), where);
        return new Server(
                name,
                enabled,
                command,
                strings(n.get("args"), where + ".args"),
                files,
                markers,
                programs,
                Collections.unmodifiableMap(env),
                writable,
                bool(n, "network", false, where),
                languageId,
                init == null ? null : init.deepCopy(),
                settle,
                wait,
                start,
                idle,
                memory,
                cpu,
                max,
                new Edits(editFiles, editCount, editBytes, request));
    }

    private static boolean bool(JsonNode n, String key, boolean dflt, String where) throws ConfigException {
        JsonNode v = n.get(key);
        if (v == null) {
            return dflt;
        }
        if (!v.isBoolean()) {
            throw new ConfigException(where + "." + key + " must be true or false");
        }
        return v.asBoolean();
    }

    private static Duration duration(JsonNode n, String key, Duration dflt, Duration min, Duration max, String where)
            throws ConfigException {
        JsonNode v = n.get(key);
        if (v == null) {
            return dflt;
        }
        String c = v.isTextual() ? Units.duration(v.asText()) : null;
        Duration d = c == null ? null : Units.parseDuration(c);
        if (d == null || d.compareTo(min) < 0 || d.compareTo(max) > 0) {
            throw new ConfigException(where + "." + key + ": expected a duration from " + text(min) + " to " + text(max)
                    + ", such as " + text(dflt));
        }
        return d;
    }

    /** A duration as settings write it: {@code 15m}, {@code 500ms}. */
    public static String text(Duration d) {
        if (d.toMillis() % 3_600_000 == 0) {
            return d.toHours() + "h";
        }
        if (d.toMillis() % 60_000 == 0) {
            return d.toMinutes() + "m";
        }
        if (d.toMillis() % 1000 == 0) {
            return d.toSeconds() + "s";
        }
        return d.toMillis() + "ms";
    }

    private static List<String> strings(JsonNode n, String where) throws ConfigException {
        List<String> out = new ArrayList<>();
        if (n == null) {
            return out;
        }
        if (!n.isArray() || n.size() > MAX_LIST) {
            throw new ConfigException(where + " must be a list of at most " + MAX_LIST + " strings");
        }
        for (JsonNode x : n) {
            if (!x.isTextual() || x.asText().isEmpty() || x.asText().indexOf('\0') >= 0) {
                throw new ConfigException(where + " must be a list of non-empty strings");
            }
            out.add(x.asText());
        }
        return List.copyOf(out);
    }
}
