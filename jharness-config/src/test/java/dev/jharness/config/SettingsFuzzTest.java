package dev.jharness.config;

import java.nio.charset.StandardCharsets;

import com.code_intelligence.jazzer.junit.FuzzTest;

/**
 * Spec 103, AC-02: any text as {@code settings.json} gives settings or a {@link ConfigException}, never another exception. In {@code mvn test} it replays the seeds in {@code SettingsFuzzTestInputs/}; the nightly
 * workflow fuzzes it with {@code JAZZER_FUZZ=1}.
 */
class SettingsFuzzTest {

    @FuzzTest(maxDuration = "5m")
    void settingsParseOnlyRefusesWithAConfigException(byte[] data) {
        String text = new String(data, StandardCharsets.UTF_8);
        try {
            Settings.parse(text, "settings.json");
        } catch (ConfigException e) {
            // a refused file names its problem
        }
    }
}
