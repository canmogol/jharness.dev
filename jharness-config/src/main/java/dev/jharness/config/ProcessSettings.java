package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The {@code processes} section (spec 092): background processes, such as a dev server started with
 * {@code api.tool(name, {op, background: true})}.
 *
 * @param max how many may run at once in a session (at most {@link #MAX_RUNNING})
 * @param outputChars the characters of each one's output kept, the latest (at most {@link #MAX_OUTPUT_CHARS})
 * @param readable spec 197 (D-227): folders and files every process may read on Linux besides the system's and its
 *     toolchain's, as written: {@code ~/PATH} or an absolute path (at most {@link #MAX_READABLE}); user settings only. The
 *     hidden credential paths stay hidden inside them
 */
public record ProcessSettings(int max, int outputChars, List<String> readable) {

    public static final int MAX_RUNNING = 16;
    public static final int MAX_OUTPUT_CHARS = 2_000_000;
    public static final int MAX_READABLE = 64;

    public ProcessSettings {
        readable = List.copyOf(readable);
    }

    public ProcessSettings(int max, int outputChars) {
        this(max, outputChars, List.of());
    }

    public static ProcessSettings defaults() {
        return new ProcessSettings(4, 200_000);
    }

    /** {@link #readable} as absolute paths, {@code ~/} resolved against {@code home}. */
    public List<Path> readablePaths(Path home) {
        return readable.stream()
                .map(r -> r.startsWith("~/") ? home.resolve(r.substring(2)) : Path.of(r))
                .map(Path::normalize)
                .toList();
    }

    static ProcessSettings parse(JsonNode section, String source) throws ConfigException {
        ProcessSettings d = defaults();
        if (section == null) {
            return d;
        }
        if (!section.isObject()) {
            throw new ConfigException(source + ": \"processes\" must be an object");
        }
        int max = d.max;
        int chars = d.outputChars;
        List<String> readable = d.readable;
        for (Map.Entry<String, JsonNode> e : section.properties()) {
            String where = source + ": processes." + e.getKey();
            JsonNode v = e.getValue();
            switch (e.getKey()) {
                case "max" -> max = whole(where, v, 0, MAX_RUNNING);
                case "outputChars" -> chars = whole(where, v, 1_000, MAX_OUTPUT_CHARS);
                case "readable" -> readable = readable(where, v);
                default ->
                    throw new ConfigException(where + " is not a known setting (known: max, outputChars, readable)");
            }
        }
        return new ProcessSettings(max, chars, readable);
    }

    /**
     * Spec 197: a list of {@code ~/PATH} or absolute paths, never {@code /}, the home or {@code ~/.jharness}. The hidden
     * credential paths stay hidden inside a folder named here, as the sandbox hides them after binding it.
     */
    static List<String> readable(String where, JsonNode v) throws ConfigException {
        String h = System.getProperty("user.home");
        return readable(where, v, h == null || h.isBlank() ? null : Path.of(h));
    }

    /**
     * As above, for the user whose home is {@code home} (review A5 of PR #308): the home, a folder above it and
     * {@code ~/.jharness} are refused by any spelling, links resolved.
     */
    static List<String> readable(String where, JsonNode v, Path userHome) throws ConfigException {
        if (!v.isArray() || v.size() > MAX_READABLE) {
            throw new ConfigException(where + " must be a list of at most " + MAX_READABLE
                    + " folders, such as [\"~/.sdkman\", \"/data/sdk\"]");
        }
        List<String> out = new ArrayList<>();
        for (JsonNode n : v) {
            String s = n.isTextual() ? n.asText() : "";
            boolean home = s.startsWith("~/");
            if (!home && !s.startsWith("/") || s.length() > 300 || s.contains("\0") || s.contains("\\")) {
                throw new ConfigException(where + ": " + n + " must be a folder or file written as ~/PATH or /PATH");
            }
            String rel = home ? s.substring(2) : s.substring(1);
            for (String part : rel.split("/", -1)) {
                if (part.equals("..") || part.equals(".")) {
                    throw new ConfigException(where + ": " + s + " can't hold . or .. parts");
                }
            }
            String clean = rel.replaceAll("/+$", "");
            if (clean.isEmpty()) {
                throw new ConfigException(where + ": " + s + (home ? " is the whole home" : " is the whole computer")
                        + "; name the folders tools need");
            }
            if (home && (clean.equals(".jharness") || clean.startsWith(".jharness/"))) {
                throw new ConfigException(
                        where + ": " + s + " holds JHarness's own settings and secrets; no process reads it");
            }
            String entry = home ? "~/" + clean : "/" + clean;
            if (userHome != null) {
                refusePrivate(where, entry, home ? userHome.resolve(clean) : Path.of("/" + clean), userHome);
            }
            out.add(entry);
        }
        return List.copyOf(out);
    }

    /** Refuses {@code p} when it, or where its links lead, is the home, a folder above it or in {@code ~/.jharness}. */
    private static void refusePrivate(String where, String entry, Path p, Path home) throws ConfigException {
        try {
            dev.jharness.events.RealPath.ofExisting(p.toAbsolutePath());
        } catch (dev.jharness.events.RealPath.Reserved e) {
            throw new ConfigException(where + ": " + e.getMessage());
        } catch (java.io.IOException e) {
            // Compared as written below.
        }
        List<Path> homes = java.util.stream.Stream.of(home.toAbsolutePath().normalize(), real(home))
                .flatMap(h -> dev.jharness.events.RealPath.names(h).stream())
                .toList();
        for (Path x : List.of(p.toAbsolutePath().normalize(), real(p))) {
            for (Path h : homes) {
                if (h.startsWith(x)) {
                    throw new ConfigException(
                            where + ": " + entry + " is your home or holds it; name the folders tools need");
                }
                if (x.startsWith(h.resolve(".jharness"))) {
                    throw new ConfigException(
                            where + ": " + entry + " holds JHarness's own settings and secrets; no process reads it");
                }
            }
        }
    }

    /** {@code p} with the links of its deepest existing folder resolved, and the rest as written. */
    private static Path real(Path p) {
        Path a = p.toAbsolutePath().normalize();
        for (Path at = a; at != null; at = at.getParent()) {
            try {
                return dev.jharness.events.RealPath.of(at).resolve(at.relativize(a));
            } catch (java.io.IOException e) {
                // not there: try the folder above
            }
        }
        return a;
    }

    private static int whole(String where, JsonNode v, int min, int max) throws ConfigException {
        if (!v.isIntegralNumber() || v.asLong() < min || v.asLong() > max) {
            throw new ConfigException(
                    where + "=" + v.asText() + ": expected a whole number from " + min + " to " + max);
        }
        return v.asInt();
    }
}
