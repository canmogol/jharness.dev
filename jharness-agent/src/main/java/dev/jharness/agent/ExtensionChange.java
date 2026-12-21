package dev.jharness.agent;

/**
 * Spec 175 (D-211): one extension that differs between disk and what the session runs, or what a reload did with it.
 *
 * @param kind {@code plugins}, {@code mcp}, {@code tools}, {@code hooks}, {@code instructions}, {@code commands} or
 *     {@code statusline}
 * @param scope {@code user} or {@code project}; empty when the kind has none
 * @param what {@code added}, {@code changed}, {@code removed}, {@code broken}, {@code untrusted}, {@code unconfirmed} or
 *     {@code start-only}
 * @param detail why it is broken or what holds it back; empty otherwise
 */
public record ExtensionChange(String kind, String name, String scope, String what, String detail) {

    /** The kind's word for one: {@code plugin}, {@code MCP server}. */
    public static String singular(String kind) {
        return switch (kind) {
            case "plugins" -> "plugin";
            case "mcp" -> "MCP server";
            case "tools" -> "tool";
            case "hooks" -> "hook";
            case "instructions" -> "instruction file";
            case "commands" -> "command";
            case "statusline" -> "status line script";
            default -> kind;
        };
    }

    /** The command that picks it up: {@code /plugins reload} for plugins, else {@code /extensions reload}. */
    public static String command(String kind) {
        return kind.equals("plugins") ? "/plugins reload" : "/extensions reload";
    }

    private String who() {
        return singular(kind) + " " + name + (scope.isEmpty() ? "" : " (" + scope + ")");
    }

    /** Before a reload: what is on disk but not running, and what picks it up. */
    public String pending() {
        String cmd = command(kind);
        return switch (what) {
            case "added" -> "New " + who() + " added after start, not loaded yet; " + cmd + " loads it.";
            case "changed" ->
                "Changed " + who() + " since it loaded; " + cmd
                        + (kind.equals("plugins") || kind.equals("mcp") ? " restarts it." : " loads it again.");
            case "removed" -> "Removed " + who() + " from disk, still running; " + cmd + " stops it.";
            case "broken" -> capital(who()) + " can't load: " + detail + ". Fix it, then " + cmd + ".";
            case "untrusted" -> capital(who()) + " isn't loaded: this project isn't trusted.";
            case "unconfirmed" ->
                capital(who())
                        + " is new or changed since you confirmed the project's tools; restart jharness here to review it.";
            case "start-only" ->
                capital(who()) + " changed since start; " + singular(kind)
                        + "s load only at start, so restart jharness to use it.";
            default -> capital(who()) + ": " + what + (detail.isEmpty() ? "" : " (" + detail + ")") + ".";
        };
    }

    /** After a reload: what it did. */
    public String done() {
        return switch (what) {
            case "added" -> "new " + who() + ", loaded";
            case "changed" ->
                "changed " + who() + (kind.equals("plugins") || kind.equals("mcp") ? ", restarted" : ", loaded again");
            case "removed" -> "removed " + who() + ", stopped";
            case "broken" -> who() + " didn't load: " + detail;
            case "untrusted" -> who() + " not loaded: this project isn't trusted";
            case "unconfirmed" ->
                who()
                        + " not loaded: new or changed since you confirmed the project's tools; restart jharness here to review it";
            case "start-only" ->
                who() + " changed; " + singular(kind) + "s load only at start: restart jharness to use it";
            default -> who() + ": " + what + (detail.isEmpty() ? "" : " (" + detail + ")");
        };
    }

    private static String capital(String s) {
        return s.isEmpty() ? s : Character.toUpperCase(s.charAt(0)) + s.substring(1);
    }
}
