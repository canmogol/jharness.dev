package dev.jharness.sandbox;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;

/** What ApiDocs needs of the original's AgentIsolate, which itself needs GraalVM. */
final class AgentIsolate {
    static String apiDeclaration() {
        try (var in = AgentIsolate.class.getResourceAsStream("api.d.ts")) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
