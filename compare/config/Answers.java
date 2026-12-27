package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import java.io.BufferedWriter;
import java.lang.reflect.RecordComponent;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Collectors;

/** The original's answers to the questions in a file made by compare.ts, one line each, in order. */
public final class Answers {
    interface Call {
        String get() throws Exception;
    }

    static String tried(Call c) {
        try {
            return c.get();
        } catch (ConfigException | IllegalArgumentException e) {
            // A mount like that is refused in one place, and in another the original dies of it.
            if (e instanceof java.nio.file.InvalidPathException
                    || String.valueOf(e.getMessage()).endsWith(": path contains a NUL character")) {
                return "bad path";
            }
            return "no: " + e.getMessage();
        } catch (Exception e) {
            return "crash: " + e;
        }
    }

    /** Any value as JSON with sorted keys, records by their components, every number as a double and a duration as its milliseconds. */
    static String show(Object o) throws Exception {
        return switch (o) {
            case null -> "null";
            case Boolean b -> b.toString();
            case Number n -> Double.toString(n.doubleValue());
            case Duration d -> Double.toString((double) d.toMillis());
            case CheckSettings.Check c ->
                "{\"label\":" + show(c.label()) + ",\"paths\":" + show(c.paths()) + ",\"request\":" + show(c.requestJson())
                        + ",\"tool\":" + show(c.tool()) + "}";
            case JsonNode n -> show(Json.write(n));
            case ModelProfiles m -> {
                Map<String, Object> own = new LinkedHashMap<>();
                m.all().keySet().forEach(k -> own.put(k, m.instructions(k)));
                Map<String, Object> all = new LinkedHashMap<>();
                all.put("all", m.all());
                all.put("defaultName", m.defaultName());
                all.put("instructions", own);
                all.put("names", String.join(" ", m.all().keySet()));
                all.put("top", m.instructions(null));
                yield show(all);
            }
            case SandboxSettings s ->
                show(Map.of(
                        "main", s.profile("main").values(),
                        "subagent", s.profile("subagent").values(),
                        "plugin", s.profile("plugin").values()));
            case Map<?, ?> m -> {
                Map<String, String> sorted = new TreeMap<>();
                for (var e : m.entrySet()) {
                    sorted.put(e.getKey().toString(), show(e.getValue()));
                }
                List<String> out = new ArrayList<>();
                for (var e : sorted.entrySet()) {
                    out.add(show(e.getKey()) + ":" + e.getValue());
                }
                yield "{" + String.join(",", out) + "}";
            }
            case List<?> l -> {
                List<String> out = new ArrayList<>();
                for (Object x : l) {
                    out.add(show(x));
                }
                yield "[" + String.join(",", out) + "]";
            }
            case Record r -> {
                Map<String, Object> m = new LinkedHashMap<>();
                for (RecordComponent c : r.getClass().getRecordComponents()) {
                    m.put(c.getName(), c.getAccessor().invoke(r));
                }
                yield show(m);
            }
            default -> Json.write(Json.MAPPER.getNodeFactory().textNode(o.toString()));
        };
    }

    static void clean(Path dir) throws Exception {
        if (Files.exists(dir, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            try (var s = Files.walk(dir)) {
                for (Path p : s.sorted(java.util.Comparator.reverseOrder()).toList()) {
                    Files.delete(p);
                }
            }
        }
        Files.createDirectories(dir);
    }

    /** On one line, and without half pairs, which no file holds. */
    static String line(String s) {
        StringBuilder b = new StringBuilder();
        for (char c : s.toCharArray()) {
            b.append(c == '\\' || c == '\n' || c == '\r' || Character.isSurrogate(c) ? String.format("\\%x", (int) c) : "" + c);
        }
        return b.toString();
    }

    static byte[] bytes(String latin1) {
        return latin1.getBytes(StandardCharsets.ISO_8859_1);
    }

    static String file(JsonNode q, Path base) throws Exception {
        Path home = base.resolve("home");
        Path ws = base.resolve("ws");
        String user = q.get("user").asText();
        String what = q.get("what").asText();
        Path uf = Settings.userFile(home);
        if (q.path("plain").asBoolean()) {
            // The home's .jharness is a file.
            Files.createDirectories(home);
            Files.writeString(home.resolve(".jharness"), "x");
            return what.equals("load") ? show(Settings.load(home)) : Themes.resolve(home, q.get("name").asText()).problem()
                    + " " + show(Themes.list(home).problems()) + " " + show(Secrets.load(home, k -> null).apply("A"));
        }
        if (what.equals("theme")) {
            Files.createDirectories(Themes.dir(home));
            Files.write(Themes.dir(home).resolve(q.get("name").asText() + ".json"), bytes(user));
            Themes.Resolved r = Themes.resolve(home, q.get("name").asText());
            Themes.Listing l = Themes.list(home);
            return r.problem() + " " + show(r.theme()) + " " + l.themes().size() + " " + show(l.problems());
        }
        if (what.equals("secrets")) {
            Path f = Secrets.fileFor(home);
            Files.createDirectories(f.getParent());
            Files.write(f, bytes(user));
            Files.setPosixFilePermissions(f, PosixFilePermissions.fromString(q.get("mode").asText()));
            Secrets s = Secrets.load(home, k -> k.equals("ENV") ? "from env" : k.equals("BLANK") ? " \t" : null);
            List<String> out = new ArrayList<>();
            for (JsonNode n : q.get("names")) {
                out.add(s.apply(n.asText()));
            }
            return show(out);
        }
        if (!q.get("user").isNull()) {
            Files.createDirectories(uf.getParent());
            Files.write(uf, bytes(user));
        }
        if (what.equals("set")) {
            Settings.setUserValue(
                    home, q.get("section").asText(), q.get("key").asText(), Json.parse(q.get("value").asText()));
            return Files.readString(uf) + PosixFilePermissions.toString(Files.getPosixFilePermissions(uf));
        }
        if (what.equals("load")) {
            return show(Settings.load(home));
        }
        Files.createDirectories(ws);
        Path pf = Settings.projectFile(ws);
        String link = q.get("link").asText();
        Path real = link.equals("folder") || link.equals("file") ? base.resolve("other/settings.json") : pf;
        if (link.equals("plain")) {
            Files.write(ws.resolve(".jharness"), bytes("{}"));
        } else if (link.equals("folder")) {
            Files.createSymbolicLink(ws.resolve(".jharness"), base.resolve("other"));
        } else {
            Files.createDirectories(pf.getParent());
        }
        if (link.equals("file")) {
            Files.createSymbolicLink(pf, real);
        }
        if (link.equals("through")) {
            Files.write(ws.resolve("file"), bytes("{}"));
            Files.createSymbolicLink(pf, ws.resolve("file/settings.json"));
        }
        if (link.equals("users")) {
            Files.createSymbolicLink(pf, uf);
        } else if (!q.get("project").isNull() && !link.equals("plain") && !link.equals("through")) {
            Files.createDirectories(real.getParent());
            Files.write(real, bytes(q.get("project").asText()));
        }
        JsonNode session = q.get("session");
        Settings.Layered l = Settings.layered(
                home, ws, q.get("trusted").asBoolean(), session.isNull() ? null : (ObjectNode) session);
        return show(l);
    }

    public static void main(String[] args) throws Exception {
        JsonNode in = new ObjectMapper().readTree(Path.of(args[0]).toFile());
        Path base = Path.of(args[2]);
        try (BufferedWriter out = Files.newBufferedWriter(Path.of(args[1]), StandardCharsets.UTF_8)) {
            for (JsonNode q : in) {
                String text = q.path("text").asText();
                String answer =
                        switch (q.get("kind").asText()) {
                            case "json" ->
                                tried(() -> {
                                    JsonNode n = Json.parse(text);
                                    return Json.write(n) + " "
                                            + Json.MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(n) + " "
                                            + (n.isArray() && !n.isEmpty() ? n.get(0).asText() + " " + n.get(0).asInt() + " " + n.get(0).canConvertToInt() : "");
                                });
                            case "settings" -> tried(() -> show(Settings.parse(text, "s")));
                            case "theme" -> tried(() -> show(Theme.parse(text, "t", false, Themes.builtIn())));
                            case "units" ->
                                tried(() -> Units.size(text) + " " + Units.duration(text)) + " "
                                        + tried(() -> "" + Units.bytes(text)) + " "
                                        + tried(() -> show(Units.parseDuration(text)) + " "
                                                + (Units.parseDuration(text).toMillis() <= 1L << 53 ? LanguageServerSettings.text(Units.parseDuration(text)) : ""));
                            case "key" -> tried(() -> {
                                GitCredentials.Key k = GitCredentials.Key.parse(text);
                                return show(k) + " " + k.text() + " " + k.rank();
                            });
                            case "url" -> tried(() -> {
                                URI u;
                                try {
                                    u = URI.create(text);
                                } catch (IllegalArgumentException e) {
                                    return "no: not an https:// URL with a host";
                                }
                                GitCredentials.Target t = GitCredentials.Target.of(u);
                                Map<GitCredentials.Key, String> keys = new LinkedHashMap<>();
                                for (JsonNode k : q.get("keys")) {
                                    keys.put(GitCredentials.Key.parse(k.asText()), k.asText());
                                }
                                var b = GitCredentials.best(keys, t);
                                return show(t) + " " + show(t.keys()) + " " + t.text() + " " + (b == null ? null : b.getValue());
                            });
                            case "uri" -> tried(() -> {
                                try {
                                    URI u = new URI(text);
                                    return u.getScheme() + " " + u.getRawUserInfo() + " " + u.getHost() + " " + u.getPort() + " " + (u.isOpaque() ? "" : u.getRawPath());
                                } catch (java.net.URISyntaxException e) {
                                    return "not one";
                                }
                            });
                            case "cost" -> tried(() -> {
                                ModelPrice p = Settings.parse(text, "s").models().resolve(null).price();
                                List<Object> costs = new ArrayList<>();
                                for (JsonNode t : q.get("tokens")) {
                                    costs.add(p.cost(t.get(0).asLong(), t.get(1).asLong(), t.get(2).asLong(), t.get(3).asLong(), t.get(4).asLong()));
                                    costs.add(p.tier(t.get(0).asLong()));
                                    costs.add(PriceTier.limit(t.get(0).asLong()));
                                }
                                return show(costs);
                            });
                            case "folder" -> new WebSettings(0, null, List.of()).pathFor(text);
                            case "links" -> {
                                Path root = Path.of(text);
                                Path home = root.resolve("home");
                                Path ws = root.resolve(q.get("ws").asText());
                                yield tried(() -> show(ProjectFolder.links(home, ws)) + " " + ProjectFolder.linkNotice(home, ws) + " "
                                        + List.of("tools", "agents", "skills", "settings.json", "network.rules").stream()
                                                .map(k -> ProjectFolder.isUsers(home, ws, k) + "," + ProjectFolder.loads(home, ws, k) + ","
                                                        + ProjectFolder.savesToUsers(home, ws, k) + "," + ProjectFolder.link(ws, k))
                                                .collect(Collectors.joining(" ")));
                            }
                            case "file" -> {
                                clean(base);
                                yield tried(() -> file(q, base));
                            }
                            default -> throw new IllegalStateException(q.toString());
                        };
                out.write(line(answer) + "\n");
            }
        }
    }
}
