package dev.jharness.agent;

import java.nio.charset.StandardCharsets;

import com.code_intelligence.jazzer.junit.FuzzTest;

/**
 * Spec 103, AC-02: finding the code block in any model reply never throws, and the code it finds is part of the reply. In {@code mvn test} it replays the seeds in {@code JsBlocksFuzzTestInputs/}; the nightly
 * workflow fuzzes it with {@code JAZZER_FUZZ=1}.
 */
class JsBlocksFuzzTest {

    @FuzzTest(maxDuration = "5m")
    void findingCodeNeverThrowsAndReturnsPartOfTheReply(byte[] data) {
        String text = new String(data, StandardCharsets.UTF_8);
        JsBlocks.find(text).ifPresent(f -> {
            if (!text.contains(f.code())) {
                throw new AssertionError("the code isn't in the reply: " + f.code());
            }
        });
        JsBlocks.unrun(text);
    }
}
