package dev.jharness.config;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * The {@code processes} section (spec 092): background processes, such as a dev server started with
 * {@code api.tool(name, {op, background: true})}.
 *
 * @param max how many may run at once in a session (at most {@link #MAX_RUNNING})
 * @param outputChars the characters of each one's output kept, the latest (at most {@link #MAX_OUTPUT_CHARS})
 * @param readable spec 197 (D-227): folders and files every process may read on Linux besides the system's and its
 *     toolchain's, as written: {@code ~/PATH} or an absolute path (at most {@link #MAX_READABLE}); user settings only
 */
public record ProcessSettings(int max, int outputChars, List<String> readable) {

    public static final int MAX_RUNNING = 16;
    public static final int MAX_OUTPUT_CHARS = 2_000_000;
    public static final int MAX_READABLE = 64;

    /**
     * What every process is kept from under the home, relative to it (D-048, D-213), and so what a {@code readable} entry may
     * not name: JHarness's own folder and the credential files and folders of other tools. {@code ChildSandbox.HOME_HIDDEN}.
     */
    public static final List<String> HOME_HIDDEN = List.of(".jharness", ".ssh", ".aws", ".gnupg", ".config/gcloud", ".netrc",
            ".git-credentials", ".config/gh", ".config/hub", ".config/glab-cli", ".docker/config.json", ".kube/config", ".npmrc",
            ".yarnrc.yml", ".m2/settings.xml", ".m2/settings-security.xml", ".gradle/gradle.properties", ".cargo/credentials",
            ".cargo/credentials.toml", ".pypirc", ".gem/credentials", ".terraform.d/credentials.tfrc.json", ".azure", ".config/op",
            ".vault-token", ".pgpass", ".my.cnf", ".s3cfg", ".boto", ".oci", ".composer/auth.json", ".config/composer/auth.json",
            ".huggingface/token", ".cache/huggingface/token");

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
        return readable.stream().map(r -> r.startsWith("~/") ? home.resolve(r.substring(2)) : Path.of(r)).map(Path::normalize).toList();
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
                default -> throw new ConfigException(where + " is not a known setting (known: max, outputChars, readable)");
            }
        }
        return new ProcessSettings(max, chars, readable);
    }

    /** Spec 197: a list of {@code ~/PATH} or absolute paths, never {@code /}, the home, {@code ~/.jharness} or a hidden path. */
    static List<String> readable(String where, JsonNode v) throws ConfigException {
        if (!v.isArray() || v.size() > MAX_READABLE) {
            throw new ConfigException(where + " must be a list of at most " + MAX_READABLE + " folders, such as [\"~/.sdkman\", \"/data/sdk\"]");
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
                throw new ConfigException(where + ": " + s + (home ? " is the whole home" : " is the whole computer") + "; name the folders tools need");
            }
            if (home) {
                for (String h : HOME_HIDDEN) {
                    if (clean.equals(h) || clean.startsWith(h + "/")) {
                        throw new ConfigException(where + ": " + s + " is hidden from every process (keys, tokens, JHarness's own files); a tool"
                                + " that needs a hidden file reads it with \"reads\" in its own tool file");
                    }
                }
            }
            out.add(home ? "~/" + clean : "/" + clean);
        }
        return List.copyOf(out);
    }

    private static int whole(String where, JsonNode v, int min, int max) throws ConfigException {
        if (!v.isIntegralNumber() || v.asLong() < min || v.asLong() > max) {
            throw new ConfigException(where + "=" + v.asText() + ": expected a whole number from " + min + " to " + max);
        }
        return v.asInt();
    }
}
