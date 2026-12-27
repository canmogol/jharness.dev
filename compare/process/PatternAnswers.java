package dev.jharness.process;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.BufferedWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/** What java.util.regex says to the questions in a file made by pattern.ts, one line of JSON each, in order. */
public final class PatternAnswers {
    static final ObjectMapper JSON = new ObjectMapper().configure(com.fasterxml.jackson.core.JsonGenerator.Feature.ESCAPE_NON_ASCII, true);

    public static void main(String[] args) throws Exception {
        try (BufferedWriter out = Files.newBufferedWriter(Path.of(args[1]), StandardCharsets.UTF_8)) {
            for (JsonNode q : JSON.readTree(Path.of(args[0]).toFile())) {
                Object a;
                try {
                    Pattern p = Pattern.compile(q.get("pattern").asText(), q.get("ignoreCase").asBoolean() ? Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE : 0);
                    StringBuilder b = new StringBuilder();
                    for (JsonNode t : q.get("texts")) {
                        b.append(p.matcher(t.asText()).matches() ? 'M' : p.matcher(t.asText()).find() ? 'f' : '-');
                    }
                    a = b.toString();
                } catch (PatternSyntaxException e) {
                    a = List.of(e.getDescription());
                }
                out.write(JSON.writeValueAsString(a) + "\n");
            }
        }
    }
}
