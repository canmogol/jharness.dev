package dev.jharness.config;

import java.util.Map;

/**
 * The one place JHarness reads its process environment (spec 103, AC-07). {@code ArchitectureTest} refuses
 * {@code System.getenv} anywhere else, so every variable JHarness depends on can be found from here.
 */
public final class Environment {

    private Environment() {}

    /** The variable's value, or null when it isn't set. */
    public static String get(String name) {
        return System.getenv(name);
    }

    /** The whole environment, unmodifiable. */
    public static Map<String, String> all() {
        return System.getenv();
    }
}
