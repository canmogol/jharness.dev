package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;

/**
 * Spec 228: on macOS a process of the same user can ask the kernel for the environment and arguments another was started
 * with, and no Seatbelt rule stops it. {@link ProcessBlock#hide} leaves nothing there to read. {@code ps} asks the same way.
 */
@EnabledOnOs(OS.MAC)
class ProcessBlockTest {

    static final String KEY = "JH_TEST_KEY=MADE-UP-CANARY-228";
    static final String ARG = "made-up-argument-228";

    /** Started as its own process: hides its block when told to, says what it still sees, then waits for its stdin to close. */
    static final class Probe {
        public static void main(String[] args) throws Exception {
            if (args[0].equals("hide")) {
                ProcessBlock.hide();
                ProcessBlock.hide();
            }
            // Read for the first time only now, as JHarness may.
            System.out.println("sees " + Environment.get("JH_TEST_KEY") + " " + args[1]);
            // A child the JDK starts still gets a whole environment.
            Process p = new ProcessBuilder("/usr/bin/env").start();
            String env = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            System.out.println("child " + env.contains(KEY));
            System.in.readAllBytes();
        }
    }

    /** What {@code ps} shows of the probe's arguments and environment once it is ready. */
    private static String block(String mode) throws Exception {
        List<String> cmd = new ArrayList<>(List.of(
                java.nio.file.Path.of(System.getProperty("java.home"), "bin", "java")
                        .toString(),
                "--enable-native-access=ALL-UNNAMED",
                "-cp",
                System.getProperty("java.class.path"),
                Probe.class.getName(),
                mode,
                ARG));
        ProcessBuilder pb = new ProcessBuilder(cmd).redirectErrorStream(true);
        pb.environment().put("JH_TEST_KEY", KEY.substring(KEY.indexOf('=') + 1));
        Process p = pb.start();
        try {
            BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8));
            assertEquals("sees MADE-UP-CANARY-228 " + ARG, r.readLine());
            assertEquals("child true", r.readLine());
            Process ps = new ProcessBuilder("/bin/ps", "-Eww", "-o", "command=", "-p", String.valueOf(p.pid())).start();
            String out = new String(ps.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            assertEquals(0, ps.waitFor(), out);
            return out;
        } finally {
            p.destroyForcibly();
        }
    }

    @Test
    void nothingOfTheEnvironmentOrArgumentsIsLeft() throws Exception {
        String plain = block("plain");
        assertTrue(plain.contains(KEY) && plain.contains(ARG), "the test sees what is there: " + plain);
        String hidden = block("hide");
        assertFalse(hidden.contains("CANARY"), hidden);
        assertFalse(hidden.contains(ARG), hidden);
        assertFalse(hidden.contains("PATH="), hidden);
        assertTrue(hidden.contains("java"), "the program's name stays: " + hidden);
    }
}
