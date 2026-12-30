package dev.jharness.process;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.security.AnyCase;
import dev.jharness.security.Workspace;
import java.io.BufferedWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;

/** JHarness's own answers to the searches in a file made by search.ts, one line of JSON each, in order. */
public final class SearchAnswers {
    static final ObjectMapper JSON = new ObjectMapper().configure(com.fasterxml.jackson.core.JsonGenerator.Feature.ESCAPE_NON_ASCII, true);
    static final Map<String, Search> RG = new HashMap<>();
    static Path home;
    static Path tmp;

    static List<String> strings(JsonNode n) {
        List<String> out = new ArrayList<>();
        n.forEach(x -> out.add(x.asText()));
        return out;
    }

    static Search rg(Path root, List<String> deny) {
        return RG.computeIfAbsent(root + " " + deny, x -> {
            Workspace ws = new Workspace(root);
            ChildSandbox.Policy p = ChildSandbox.Policy.forSession(root, tmp, home, deny);
            ChildSandbox box = ChildSandbox.detect(new ChildSandbox.Policy(root, tmp, p.hidden(), AnyCase.deny(deny), p.state()));
            return new RipgrepSearch(
                    new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, box), Executables.resolve("rg", root).orElseThrow(), ws, Duration.ofSeconds(60), AnyCase.deny(deny));
        });
    }

    static Object answer(JsonNode q) {
        String kind = q.get("kind").asText();
        if (kind.equals("clip")) {
            return Search.clip(q.get("text").asText());
        }
        Path root = Path.of(q.get("root").asText());
        List<String> deny = new ArrayList<>(strings(q.get("deny")));
        if (kind.equals("cross")) {
            deny.removeIf(d -> d.contains("/"));
        }
        Search s = kind.equals("walk") ? new JavaSearch(new Workspace(root), AnyCase.deny(deny), () -> List.of(Path.of(q.get("mount").asText()))) : rg(root, deny);
        Path dir = Path.of(q.get("dir").asText());
        String glob = q.get("glob").isNull() ? null : q.get("glob").asText();
        String pattern = q.get("pattern").asText();
        int max = q.get("max").asInt();
        boolean given = q.get("given").asBoolean();
        ObjectNode r = switch (q.get("call").asText()) {
            case "list" -> s.listFiles(dir, glob, max, given);
            case "outside" -> s.grepOutside(pattern, new HashSet<>(strings(q.get("folders"))), max);
            default -> s.grep(pattern, dir, glob, q.get("ignoreCase").asBoolean(), max, given);
        };
        if (kind.equals("cross")) {
            for (String k : List.of("matches", "files")) {
                if (r.has(k)) {
                    List<JsonNode> all = new ArrayList<>();
                    r.get(k).forEach(all::add);
                    all.sort(java.util.Comparator.<JsonNode, String>comparing(n -> n.isTextual() ? n.asText() : n.get("path").asText()).thenComparing(n -> n.path("line").asInt()));
                    r.putArray(k).addAll(all);
                }
            }
        }
        if (kind.equals("walk") && q.get("call").asText().equals("grep") && !r.has("unsearched")) {
            r.putNull("unsearched");
        }
        return r;
    }

    public static void main(String[] args) throws Exception {
        JsonNode in = JSON.readTree(Path.of(args[0]).toFile());
        home = Path.of(in.get("home").asText());
        tmp = Path.of(in.get("tmp").asText());
        try (BufferedWriter out = Files.newBufferedWriter(Path.of(args[1]), StandardCharsets.UTF_8)) {
            for (JsonNode q : in.get("questions")) {
                Object a;
                try {
                    a = answer(q);
                } catch (OperationException e) {
                    a = "refused: " + e.getMessage();
                } catch (RuntimeException e) {
                    a = "error: " + e.getMessage();
                }
                out.write(JSON.writeValueAsString(a) + "\n");
            }
        }
        System.exit(0);
    }
}
