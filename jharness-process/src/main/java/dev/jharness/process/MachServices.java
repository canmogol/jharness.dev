package dev.jharness.process;

import java.util.List;

/**
 * Spec 194 (D-226): the Mach services a Seatbelt child may look up. Every other lookup is denied: a user service that acts
 * for whoever asks (LaunchServices opens apps, Apple events drive them, the pasteboard hands over what the user copied, a
 * container service runs containers) would otherwise act outside the sandbox.
 *
 * <p>The list is what git over https, Maven, Gradle, npm, pnpm, Yarn, Go, uv, pip, curl, the JDK, Node and an MCP server
 * looked up on macOS with every lookup reported ({@code plan.md}), plus {@code com.apple.trustd} next to its agent and
 * {@code com.apple.bsd.dirhelper}, which Apple's {@code /usr/bin} shims ask for the user's temp folder. Each one answers
 * questions (user names, preferences under the client's own sandbox check, network settings, certificate trust, logging)
 * and starts nothing.
 */
final class MachServices {

    private MachServices() {}

    static final List<String> ALLOWED = List.of(
            "com.apple.system.notification_center",
            "com.apple.system.opendirectoryd.libinfo",
            "com.apple.system.opendirectoryd.membership",
            "com.apple.logd",
            "com.apple.cfprefsd.agent",
            "com.apple.cfprefsd.daemon",
            "com.apple.SystemConfiguration.configd",
            "com.apple.SystemConfiguration.DNSConfiguration",
            "com.apple.trustd",
            "com.apple.trustd.agent",
            "com.apple.bsd.dirhelper");

    /** The profile's one Mach rule: lookups of {@link #ALLOWED} only. */
    static String rule() {
        StringBuilder sb = new StringBuilder("(allow mach-lookup");
        for (String s : ALLOWED) {
            sb.append(" (global-name \"").append(s).append("\")");
        }
        return sb.append(")\n").toString();
    }
}
