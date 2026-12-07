package dev.jharness.process;

import java.nio.charset.StandardCharsets;

import com.code_intelligence.jazzer.junit.FuzzTest;

/**
 * Spec 103, AC-02: any text as a tool definition gives a definition or a {@link ToolDefinition.DefinitionException}, never another exception. In {@code mvn test} it replays the seeds in {@code ToolDefinitionFuzzTestInputs/}; the nightly
 * workflow fuzzes it with {@code JAZZER_FUZZ=1}.
 */
class ToolDefinitionFuzzTest {

    @FuzzTest(maxDuration = "5m")
    void definitionParseOnlyRefusesWithADefinitionException(byte[] data) {
        String text = new String(data, StandardCharsets.UTF_8);
        for (ToolDefinition.Source source : ToolDefinition.Source.values()) {
            try {
                ToolDefinition d = ToolDefinition.parse("fuzzed", text, source, "fuzzed.json", "h");
                d.describe();
            } catch (ToolDefinition.DefinitionException e) {
                // a refused file names its problem
            }
        }
    }
}
