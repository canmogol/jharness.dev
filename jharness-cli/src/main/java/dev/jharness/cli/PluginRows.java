package dev.jharness.cli;

import dev.jharness.events.Event;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Spec 128 (D-167): the plugins' rows under the input, {@code NAME · line}, in name order, at most {@code ui.pluginRows}
 * (3); when more plugins have a line, the last row reads {@code +N more · /plugins}. A window under 16 rows shows at most
 * one, under 10 none; none while the terminal asks a question. Like {@link WaitingLine}, this class only follows events and
 * renders; {@link TuiScreen} draws the rows and takes no keys for them.
 */
final class PluginRows {

    /** One row: the plugin's name, its text and the theme role for the text's tone. */
    record Row(String name, String text, String tone) {}

    private final int max;
    private final Map<String, Row> lines = new TreeMap<>();
    private int asking;

    PluginRows(int max) {
        this.max = max;
    }

    /**
     * The lines the plugins already showed before these rows followed the events: a plugin's {@code init} can publish its
     * line while the session opens, before the TUI draws. A line that an event set since stays.
     */
    synchronized void seed(Map<String, String> shown) {
        shown.forEach((plugin, line) -> {
            if (line != null && !line.isEmpty()) {
                lines.putIfAbsent(plugin, new Row(plugin, line, "normal"));
            }
        });
    }

    /** Applies one event; true when what the rows show changed. */
    synchronized boolean onEvent(Event e) {
        String plugin = e.body().path("plugin").asText("");
        switch (e.type()) {
            case "plugins.display" -> {
                String line = e.body().path("line").asText("");
                Row before = lines.get(plugin);
                Row now = line.isEmpty() ? null : new Row(plugin, line, "normal");
                if (now == null) {
                    lines.remove(plugin);
                } else {
                    lines.put(plugin, now);
                }
                return !java.util.Objects.equals(before, now);
            }
            case "plugins.failed" -> {
                lines.put(
                        plugin,
                        new Row(plugin, "failed: " + e.body().path("error").asText(""), "error"));
                return true;
            }
            case "plugins.unloaded" -> {
                // Spec 175: a reload stopped it; a restarted one shows its line again after its init.
                return lines.remove(plugin) != null;
            }
            case "plugins.toggled" -> {
                if (!e.body().path("on").asBoolean(true)) {
                    lines.put(
                            plugin,
                            new Row(
                                    plugin,
                                    "off"
                                            + (e.body().path("by").asText("").equals("host")
                                                    ? ": "
                                                            + e.body()
                                                                    .path("reason")
                                                                    .asText("")
                                                    : ""),
                                    "dim"));
                } else {
                    lines.remove(plugin);
                }
                return true;
            }
            default -> {
                return false;
            }
        }
    }

    /** Spec 123's rule for the waiting line: the rows hide while the terminal asks a question. */
    synchronized void asking(boolean a) {
        asking = Math.max(0, asking + (a ? 1 : -1));
    }

    /** The rows to draw for a window of {@code rows} by {@code width}; empty for none. */
    synchronized List<Row> render(int rows, int width) {
        int room = rows < 10 ? 0 : rows < 16 ? Math.min(1, max) : max;
        if (room == 0 || asking > 0 || lines.isEmpty()) {
            return List.of();
        }
        List<Row> all = new ArrayList<>(lines.values());
        List<Row> out = new ArrayList<>();
        if (all.size() <= room) {
            out.addAll(all);
        } else {
            out.addAll(all.subList(0, room - 1));
            out.add(new Row("", "+" + (all.size() - room + 1) + " more · /plugins", "dim"));
        }
        List<Row> cut = new ArrayList<>();
        for (Row r : out) {
            int left =
                    Math.max(10, width - 1) - (r.name().isEmpty() ? 0 : r.name().length() + 3);
            String t = r.text().strip().replaceAll("\\s+", " ");
            if (t.length() > left) {
                t = t.substring(0, Math.max(0, left - 1)) + "…";
            }
            cut.add(new Row(r.name(), t, r.tone()));
        }
        return cut;
    }
}
