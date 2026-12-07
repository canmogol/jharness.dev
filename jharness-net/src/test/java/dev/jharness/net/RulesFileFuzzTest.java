package dev.jharness.net;

import java.nio.charset.StandardCharsets;

import com.code_intelligence.jazzer.junit.FuzzTest;

import java.nio.file.Path;

import dev.jharness.config.ConfigException;

/**
 * Spec 103, AC-02: any text as a network rules file gives rules or a {@link ConfigException}, never another exception. In {@code mvn test} it replays the seeds in {@code RulesFileFuzzTestInputs/}; the nightly
 * workflow fuzzes it with {@code JAZZER_FUZZ=1}.
 */
class RulesFileFuzzTest {

    @FuzzTest(maxDuration = "5m")
    void rulesParseOnlyRefusesWithAConfigException(byte[] data) {
        String text = new String(data, StandardCharsets.UTF_8);
        try {
            RulesFile.parse(text, Path.of("network-rules"));
        } catch (ConfigException e) {
            // a refused file names its problem
        }
    }
}
