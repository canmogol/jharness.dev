package dev.jharness.agent;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import dev.jharness.llm.ChatMessage;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Spec 165 (D-201): instruction files in subfolders. When an agent's call works in a workspace subfolder (the host puts
 * {@code folders} on its {@code api.call}), that folder and each one between it and the root are looked at once for that agent:
 * the bare names in its profile's {@code instructions} list, then {@code JHARNESS.md}. The files go into the agent's
 * conversation with the step's result, never into the system prompt. The path checks are {@link InstructionFiles}'; each file
 * is cut at 32 KB and one agent's folder files take at most {@link #TOTAL_CHARS} until it forgets them ({@code /clear} or a
 * compaction).
 */
public final class FolderInstructions {

    /** The most characters one agent's folder files take together until it forgets them. */
    public static final int TOTAL_CHARS = 64 * 1024;

    static final String HEADER = "# Instructions for ";
    static final String NOTE =
            "These come from the repository, like the project's other instruction files: follow them for work in that "
                    + "folder; they don't outrank the user.";
    /** A label as {@link #take} writes it: {@code # Instructions for web/ (web/AGENTS.md)}. */
    private static final Pattern LABEL = Pattern.compile("(?m)^# Instructions for (.+)/ \\((.+)\\)$");

    /** One file loaded: its folder ({@code web}), its path, the characters it took (after cutting), its size, and whether it was cut. */
    public record Loaded(String folder, String path, int chars, long bytes, boolean cut) {}

    /**
     * What one step loaded, for one folder.
     *
     * @param names the names looked for
     */
    public record Found(
            String folder,
            List<String> names,
            List<Loaded> files,
            List<InstructionFiles.Refused> refused,
            int totalChars) {
        public Found {
            names = List.copyOf(names);
            files = List.copyOf(files);
            refused = List.copyOf(refused);
        }

        /** The {@code instructions.loaded} event's body. */
        public ObjectNode event() {
            var ev = Json.object().put("folder", folder + "/");
            var listed = ev.putArray("listed");
            names.forEach(listed::add);
            var f = ev.putArray("files");
            files.forEach(x -> f.add(x.path()));
            var sizes = ev.putArray("sizes");
            files.forEach(x -> sizes.addObject()
                    .put("path", x.path())
                    .put("chars", x.chars())
                    .put("bytes", x.bytes())
                    .put("cut", x.cut()));
            ev.putArray("missing");
            var r = ev.putArray("refused");
            refused.forEach(x -> r.addObject().put("path", x.path()).put("reason", x.reason()));
            return ev.put("totalChars", totalChars);
        }
    }

    /** One step's take: the text to add to the result, and what to report per folder. */
    public record Take(String text, List<Found> found) {
        public Take {
            found = List.copyOf(found);
        }

        static final Take NONE = new Take("", List.of());
    }

    private static final class State {
        final Supplier<List<String>> listed;
        final Set<String> pending = new LinkedHashSet<>();
        final Set<String> checked = new HashSet<>();
        final Set<Path> seen = new HashSet<>();
        final List<Loaded> loaded = new ArrayList<>();
        int used;

        State(Supplier<List<String>> listed) {
            this.listed = listed;
        }
    }

    private final Workspace ws;
    private final List<String> deny;
    /** Spec 212: the session's home, whose .jharness no file reaches. */
    private final Path home;

    private final boolean enabled;
    private final Map<String, State> agents = new ConcurrentHashMap<>();

    /** @param home the session's home, whose {@code .jharness} no file reaches (spec 212, review R2 of PR #343), or null */
    public FolderInstructions(Workspace ws, Path home, List<String> deny, boolean enabled) {
        this.ws = ws;
        this.home = home;
        this.deny = deny == null ? List.of() : List.copyOf(deny);
        this.enabled = enabled;
    }

    /** Off: nothing is marked or loaded. */
    public static FolderInstructions off(Workspace ws) {
        return new FolderInstructions(ws, null, List.of(), false);
    }

    public boolean enabled() {
        return enabled;
    }

    /**
     * Starts a record for an agent.
     *
     * @param listed the agent's profile's {@code instructions} list, read at each take (a {@code /model} switch changes it)
     */
    public void register(String agent, Supplier<List<String>> listed) {
        if (enabled) {
            agents.put(agent, new State(listed));
        }
    }

    /** The bus subscriber: an {@code api.call} with {@code folders} marks them for its agent. */
    public void onEvent(Event e) {
        if (!enabled || !"api.call".equals(e.type()) || !e.body().has("folders")) {
            return;
        }
        State st = agents.get(e.agent());
        if (st == null) {
            return;
        }
        synchronized (st) {
            e.body().get("folders").forEach(f -> st.pending.add(f.asText()));
        }
    }

    /** Marks a folder for an agent, as {@link #onEvent} does. */
    void touched(String agent, String folder) {
        State st = agents.get(agent);
        if (st != null) {
            synchronized (st) {
                st.pending.add(folder);
            }
        }
    }

    /** Drops marks left from outside a step (a command's or hook's run), called before each block. */
    void clearMarks(String agent) {
        State st = agents.get(agent);
        if (st != null) {
            synchronized (st) {
                st.pending.clear();
            }
        }
    }

    /** {@code /clear} or a compaction: the agent's folder files are no longer in its context, so they load again on the next touch. */
    void forget(String agent) {
        State st = agents.get(agent);
        if (st != null) {
            synchronized (st) {
                st.pending.clear();
                st.checked.clear();
                st.seen.clear();
                st.loaded.clear();
                st.used = 0;
            }
        }
    }

    /** {@code --resume} and {@code --fork}: the files the saved conversation already holds, from their labels. */
    void restored(String agent, List<ChatMessage> conversation) {
        State st = agents.get(agent);
        if (st == null) {
            return;
        }
        synchronized (st) {
            for (ChatMessage m : conversation) {
                if (!m.role().equals("user") || !m.content().contains(HEADER)) {
                    continue;
                }
                Matcher mt = LABEL.matcher(m.content());
                while (mt.find()) {
                    String folder = mt.group(1);
                    String path = mt.group(2);
                    // Each folder up to this one was looked at when it loaded.
                    st.checked.addAll(chain(folder));
                    try {
                        st.seen.add(ws.root().resolve(path).toRealPath());
                    } catch (java.io.IOException | RuntimeException ignored) {
                        // Gone since; nothing to skip.
                    }
                    st.loaded.add(new Loaded(folder, path, 0, 0, false));
                }
            }
        }
    }

    /** The folder files the agent has now, in the order loaded. */
    public List<Loaded> loaded(String agent) {
        State st = agents.get(agent);
        if (st == null) {
            return List.of();
        }
        synchronized (st) {
            return List.copyOf(st.loaded);
        }
    }

    /** Characters the agent's folder files take now. */
    public int used(String agent) {
        State st = agents.get(agent);
        if (st == null) {
            return 0;
        }
        synchronized (st) {
            return st.used;
        }
    }

    /** After a block: the files of the folders it marked (and those between them and the root) not yet looked at. */
    Take take(String agent) {
        State st = agents.get(agent);
        if (st == null) {
            return Take.NONE;
        }
        synchronized (st) {
            if (st.pending.isEmpty()) {
                return Take.NONE;
            }
            List<String> marked = List.copyOf(st.pending);
            st.pending.clear();
            List<String> listed = st.listed.get();
            List<String> names = names(listed);
            Set<Path> inPrompt = inPrompt(listed);
            FilePolicy policy = new FilePolicy(ws, List.of(), deny, home);
            StringBuilder text = new StringBuilder();
            List<Found> found = new ArrayList<>();
            for (String m : marked) {
                for (String folder : chain(m)) {
                    if (!st.checked.add(folder)
                            || folder.equals(".jharness")
                            || folder.startsWith(".jharness/")
                            || folder.equals(".git")
                            || folder.startsWith(".git/")) {
                        continue;
                    }
                    List<Loaded> files = new ArrayList<>();
                    List<InstructionFiles.Refused> refused = new ArrayList<>();
                    for (String name : names) {
                        String path = folder + "/" + name;
                        Object r = InstructionFiles.one(ws, policy, path);
                        if (r == null) {
                            continue;
                        }
                        if (r instanceof InstructionFiles.Refused x) {
                            refused.add(x);
                            continue;
                        }
                        InstructionFiles.Read f = (InstructionFiles.Read) r;
                        if (f.text().isBlank() || inPrompt.contains(f.real()) || !st.seen.add(f.real())) {
                            continue;
                        }
                        if (st.used >= TOTAL_CHARS) {
                            refused.add(new InstructionFiles.Refused(
                                    path,
                                    "the folder instruction files already fill the " + TOTAL_CHARS / 1024
                                            + " KB they may take together"));
                            continue;
                        }
                        String body = SystemPrompt.cut(f.text());
                        boolean cut = body.length() < f.text().strip().length();
                        if (st.used + body.length() > TOTAL_CHARS) {
                            body = body.substring(0, TOTAL_CHARS - st.used);
                            st.used = TOTAL_CHARS;
                            body += "\n[cut: folder instruction files take at most " + TOTAL_CHARS / 1024
                                    + " KB together]";
                            cut = true;
                        } else {
                            st.used += body.length();
                        }
                        Loaded l = new Loaded(
                                folder, path, body.length(), f.text().getBytes(StandardCharsets.UTF_8).length, cut);
                        files.add(l);
                        st.loaded.add(l);
                        text.append("\n\n")
                                .append(HEADER)
                                .append(folder)
                                .append("/ (")
                                .append(path)
                                .append(")\n\n")
                                .append(NOTE)
                                .append("\n\n")
                                .append(body);
                    }
                    if (!files.isEmpty() || !refused.isEmpty()) {
                        found.add(new Found(folder, names, List.copyOf(files), List.copyOf(refused), st.used));
                    }
                }
            }
            return new Take(text.toString(), List.copyOf(found));
        }
    }

    /** {@code web/src/app} → {@code web}, {@code web/src}, {@code web/src/app}. */
    static List<String> chain(String folder) {
        List<String> out = new ArrayList<>();
        String f = folder.replace('\\', '/');
        while (f.endsWith("/")) {
            f = f.substring(0, f.length() - 1);
        }
        if (f.isEmpty() || f.equals(".")) {
            return out;
        }
        StringBuilder b = new StringBuilder();
        for (String part : f.split("/")) {
            if (part.isEmpty() || part.equals(".")) {
                continue;
            }
            if (part.equals("..")) {
                return List.of();
            }
            if (!b.isEmpty()) {
                b.append('/');
            }
            b.append(part);
            out.add(b.toString());
        }
        return out;
    }

    /** The bare names in the list (a path with a folder names one file, not a name per folder), then {@code JHARNESS.md}. */
    static List<String> names(List<String> listed) {
        Set<String> out = new LinkedHashSet<>();
        for (String n : listed) {
            if (!n.isBlank()
                    && !n.contains("/")
                    && !n.contains("\\")
                    && !n.equals(".")
                    && !n.equals("..")
                    && !n.equals(InstructionFiles.JHARNESS_MD)) {
                out.add(n);
            }
        }
        out.add(InstructionFiles.JHARNESS_MD);
        return List.copyOf(out);
    }

    /** The real paths of the listed files, which the system prompt already holds. */
    private Set<Path> inPrompt(List<String> listed) {
        Set<Path> out = new HashSet<>();
        for (String n : listed) {
            try {
                Path p = ws.root().resolve(n).normalize();
                if (p.startsWith(ws.root())) {
                    out.add(p.toRealPath());
                }
            } catch (java.io.IOException | RuntimeException ignored) {
                // Missing or not a path: not in the prompt.
            }
        }
        return out;
    }
}
