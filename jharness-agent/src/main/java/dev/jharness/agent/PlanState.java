package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.sandbox.Planning;
import dev.jharness.security.Operation;
import dev.jharness.security.PermissionEngine;
import dev.jharness.security.PermissionGate;
import dev.jharness.security.PermissionMode;
import dev.jharness.security.Prompter;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Todo lists and plan mode (spec 036, D-075). Each agent has its own todo list. Plan mode is the
 * session's permission mode {@code plan}: {@code /plan} turns it on and off, and the main agent's
 * {@code api.proposePlan} asks the user to leave it and carry out the plan.
 */
final class PlanState implements Planning {

    static final int MAX_ITEMS = 50;
    static final int MAX_TEXT = 200;
    static final int MAX_PLAN = 20_000;

    /** Put before each message while plan mode is on, so the model knows. */
    static final String NOTE =
            "[Plan mode is on: you can read and investigate, but every change is refused. When you have a plan, "
                    + "call api.proposePlan(plan) with it as Markdown; the user decides whether to carry it out.]";

    private final EventBus bus;
    private final PermissionEngine engine;
    private final Prompter prompter;
    private final boolean locked;
    private final Map<String, ArrayNode> lists = new ConcurrentHashMap<>();
    private volatile PermissionMode before = PermissionMode.ASK;
    /** Spec 069: the note for the next message after a mode change, once. */
    private volatile String changed = "";

    /**
     * @param engine the session's permission engine, or null when the session has a fixed gate (tests)
     * @param locked the custom agent sets the mode ({@code plan: true} or {@code mode}), so the mode can't change
     */
    PlanState(EventBus bus, PermissionEngine engine, Prompter prompter, boolean locked) {
        this.bus = bus;
        this.engine = engine;
        this.prompter = prompter;
        this.locked = locked;
    }

    boolean planMode() {
        return engine != null && engine.mode() == PermissionMode.PLAN;
    }

    /**
     * {@code /plan}: turns plan mode on, or off back to the mode before it.
     *
     * @return the new state
     */
    boolean toggle() {
        if (engine == null) {
            throw new IllegalStateException("plan mode needs the permission engine");
        }
        if (locked) {
            throw new IllegalStateException(
                    "this agent's mode is " + engine.mode().wire() + " and can't change");
        }
        if (planMode()) {
            set(before, "user");
        } else {
            before = engine.mode();
            set(PermissionMode.PLAN, "user");
        }
        return planMode();
    }

    /**
     * {@code /mode NAME} and Shift+Tab (spec 069): switches the session's mode.
     *
     * @return false when it already was that mode
     */
    boolean mode(PermissionMode m, String by) {
        if (engine == null) {
            throw new IllegalStateException("the mode needs the permission engine");
        }
        if (locked) {
            throw new IllegalStateException(
                    "this agent's mode is " + engine.mode().wire() + " and can't change");
        }
        if (engine.mode() == m) {
            return false;
        }
        if (m == PermissionMode.PLAN) {
            before = engine.mode();
        }
        set(m, by);
        return true;
    }

    private void set(PermissionMode m, String by) {
        PermissionMode was = engine.mode();
        engine.mode(m);
        if (was == PermissionMode.PLAN || m == PermissionMode.PLAN) {
            bus.publish(
                    Origin.main(0),
                    "plan.mode",
                    Json.object()
                            .put("plan", m == PermissionMode.PLAN)
                            .put("mode", m.wire())
                            .put("by", by));
        }
        bus.publish(
                Origin.main(0),
                "permission.mode",
                Json.object().put("mode", m.wire()).put("before", was.wire()).put("by", by));
        changed = m == PermissionMode.PLAN ? "" : changeNote(m);
    }

    /** Spec 069: what the model is told after a change to {@code m}. */
    static String changeNote(PermissionMode m) {
        return switch (m) {
            case ASK ->
                "[The user switched the permission mode to ask: every change (edits, deletes, git writes, builds, HTTP writes, "
                        + "MCP calls) asks the user first.]";
            case ACCEPT_EDITS ->
                "[The user switched the permission mode to accept-edits: file edits and file deletes run without asking; "
                        + "folder deletes, git writes, builds, HTTP writes and MCP calls still ask.]";
            case AUTO ->
                "[The user switched the permission mode to auto: changes run without asking, unless the action reviewer has doubts.]";
            case PLAN -> NOTE;
        };
    }

    /** Spec 082: other notes for the main agent's next message, such as a mount the user added; each is sent once. */
    private final java.util.concurrent.ConcurrentLinkedQueue<String> extra =
            new java.util.concurrent.ConcurrentLinkedQueue<>();

    void addNote(String text) {
        extra.add(text);
    }

    /** Before the next message: the plan-mode note while plan mode is on, else the note of a mode change, once; then other notes. */
    String note() {
        String base;
        if (planMode()) {
            changed = "";
            base = NOTE;
        } else {
            base = changed;
            changed = "";
        }
        StringBuilder b = new StringBuilder(base);
        String n;
        while ((n = extra.poll()) != null) {
            b.append(b.isEmpty() ? "" : "\n").append(n);
        }
        return b.toString();
    }

    /** Spec 091: notes for one agent, such as a change the user made to its todo list; each is sent once. */
    private final Map<String, java.util.concurrent.ConcurrentLinkedQueue<String>> agentNotes =
            new java.util.concurrent.ConcurrentHashMap<>();

    void addAgentNote(String agent, String text) {
        agentNotes
                .computeIfAbsent(agent, a -> new java.util.concurrent.ConcurrentLinkedQueue<>())
                .add(text);
    }

    /** The agent's notes, joined, and forgotten; empty when there are none. */
    String drainAgentNotes(String agent) {
        var q = agentNotes.get(agent);
        if (q == null) {
            return "";
        }
        StringBuilder b = new StringBuilder();
        String n;
        while ((n = q.poll()) != null) {
            b.append(b.isEmpty() ? "" : "\n").append(n);
        }
        return b.toString();
    }

    /**
     * Spec 091: the user changes an agent's todo list ({@code /todos AGENT add TEXT}, {@code done N}, {@code remove N}). The
     * list changes at once, and the agent is told with its next code result, or at its next turn.
     *
     * @return what changed, for the user
     */
    String userTodo(String agent, String action, String arg) {
        ArrayNode now = list(agent).deepCopy();
        String what;
        switch (action) {
            case "add" -> {
                if (arg == null || arg.isBlank()) {
                    throw new IllegalArgumentException("add needs the todo's text");
                }
                ArrayNode next = now.deepCopy();
                next.addObject().put("text", arg.strip()).put("status", "pending");
                now = next;
                what = "added \"" + arg.strip() + "\"";
            }
            case "done", "remove" -> {
                int n;
                try {
                    n = Integer.parseInt(arg == null ? "" : arg.strip());
                } catch (NumberFormatException e) {
                    throw new IllegalArgumentException(action + " needs the item's number, 1 to " + now.size());
                }
                if (n < 1 || n > now.size()) {
                    throw new IllegalArgumentException(
                            now.isEmpty()
                                    ? agent + " has no todo list"
                                    : "no item " + n + "; the list has 1 to " + now.size());
                }
                String text = now.get(n - 1).path("text").asText();
                if (action.equals("done")) {
                    ((com.fasterxml.jackson.databind.node.ObjectNode) now.get(n - 1)).put("status", "done");
                    what = "marked " + n + " \"" + text + "\" done";
                } else {
                    now.remove(n - 1);
                    what = "removed " + n + " \"" + text + "\"";
                }
            }
            default -> throw new IllegalArgumentException("the actions are add TEXT, done N and remove N");
        }
        set(agent, now, "user");
        StringBuilder note = new StringBuilder("[The user changed your todo list: " + what
                + ". Keep this change when you update the list. It is now:");
        int i = 1;
        for (JsonNode item : now) {
            note.append("\n")
                    .append(i++)
                    .append(". [")
                    .append(item.path("status").asText())
                    .append("] ")
                    .append(item.path("text").asText());
        }
        addAgentNote(agent, note.append("]").toString());
        return what;
    }

    /** Spec 082: the session's mounts; null until the session sets it. */
    private volatile MountStore mountStore;

    void useMounts(MountStore m) {
        mountStore = m;
    }

    @Override
    public com.fasterxml.jackson.databind.node.ObjectNode mountRequest(String json) {
        MountStore m = mountStore;
        if (m == null) {
            throw new IllegalArgumentException("requestMount is not available in this session");
        }
        com.fasterxml.jackson.databind.JsonNode q;
        try {
            q = Json.parse(json);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("expected an object such as {path: \"/abs/folder\", reason: \"…\"}");
        }
        if (!q.isObject()) {
            throw new IllegalArgumentException("expected an object such as {path: \"/abs/folder\", reason: \"…\"}");
        }
        for (var it = q.fieldNames(); it.hasNext(); ) {
            String k = it.next();
            if (!k.equals("path") && !k.equals("reason")) {
                throw new IllegalArgumentException("unknown field \"" + k + "\" (takes: path, reason)");
            }
        }
        String reason = q.path("reason").asText("").strip();
        if (reason.isEmpty() || reason.length() > 500) {
            throw new IllegalArgumentException("\"reason\" says why you need the folder, in 1 to 500 characters");
        }
        java.nio.file.Path real = m.check(q.path("path").asText(""));
        if (m.list().stream().anyMatch(x -> x.path().equals(real))) {
            throw new IllegalArgumentException(real + " is already mounted; read its files by their absolute path");
        }
        MountStore.Scope scope = m.defaultScope();
        String where = switch (scope) {
            case PROJECT -> "saved in .jharness/settings.json";
            case USER -> "saved in ~/.jharness/settings.json for every project";
            case SESSION -> "for this session";
        };
        return Json.object()
                .put("path", real.toString())
                .put("scope", scope.wire())
                .put("text", "Reason: " + reason)
                .put("summary", "mount " + real + " read-only (" + where + ")");
    }

    @Override
    public String applyMount(String json, com.fasterxml.jackson.databind.node.ObjectNode asked) throws Exception {
        MountStore m = mountStore;
        String path = mountRequest(json).get("path").asText();
        if (!path.equals(asked.path("path").asText())) {
            throw changed();
        }
        MountStore.Added a = m.add(
                java.nio.file.Path.of(path),
                MountStore.Scope.valueOf(asked.path("scope").asText().toUpperCase(java.util.Locale.ROOT)),
                "agent");
        return Json.write(
                Json.object().put("path", path).put("scope", a.scope().wire()).put("result", a.said()));
    }

    private static IllegalArgumentException changed() {
        return new IllegalArgumentException(
                "the files changed while the user read the question, so nothing was done; ask again");
    }

    /** The request with the scope the question named, so a second check can't choose another. */
    private static String as(String json, com.fasterxml.jackson.databind.node.ObjectNode asked) {
        return Json.write(
                Json.parseObject(json).put("scope", asked.path("scope").asText()));
    }

    /** Refuses a change that the files' new state would make in another scope than the question named. */
    private static void keepsTo(String scope, com.fasterxml.jackson.databind.node.ObjectNode asked) {
        if (!scope.equals(asked.path("scope").asText())) {
            throw changed();
        }
    }

    /** Spec 069: the session's slash commands, for {@code api.commands} and its siblings; null until the session sets it. */
    private volatile CommandStore commandStore;

    void useCommands(CommandStore c) {
        commandStore = c;
    }

    private CommandStore store() {
        CommandStore c = commandStore;
        if (c == null) {
            throw new IllegalArgumentException("commands are not available in this session");
        }
        return c;
    }

    @Override
    public String commands() {
        return store().list();
    }

    @Override
    public com.fasterxml.jackson.databind.node.ObjectNode commandChange(
            String json, boolean delete, PermissionGate gate) {
        CommandStore.Change c = store().check(json, delete, gate);
        return c.detail().put("summary", c.summary());
    }

    @Override
    public String applyCommandChange(
            String json, boolean delete, PermissionGate gate, com.fasterxml.jackson.databind.node.ObjectNode asked)
            throws Exception {
        // Checked again: the files may have changed while the user read the question. Only the scope isn't: the user
        // said yes to that one.
        CommandStore.Change c = store().check(as(json, asked), delete, gate);
        keepsTo(c.scope(), asked);
        return store().apply(c);
    }

    /** Spec 080: the session's custom agents; null until the session sets it. */
    private volatile AgentStore agentStore;

    void useAgents(AgentStore a) {
        agentStore = a;
    }

    private AgentStore agentStore() {
        AgentStore a = agentStore;
        if (a == null) {
            throw new IllegalArgumentException("custom agents are not available in this session");
        }
        return a;
    }

    @Override
    public String customAgents() {
        return agentStore().list();
    }

    @Override
    public com.fasterxml.jackson.databind.node.ObjectNode agentChange(String json, boolean delete, String caller) {
        AgentStore.Change c = agentStore().check(json, delete, caller);
        return c.detail().put("summary", c.summary());
    }

    @Override
    public String applyAgentChange(
            String json, boolean delete, String caller, com.fasterxml.jackson.databind.node.ObjectNode asked)
            throws Exception {
        // Checked again: the files may have changed while the user read the question. Only the scope isn't: the user
        // said yes to that one.
        AgentStore.Change c = agentStore().check(as(json, asked), delete, caller);
        keepsTo(c.scope(), asked);
        return agentStore().apply(c);
    }

    /** Spec 079: the session's functions; null until the session sets it. */
    private volatile FunctionStore functionStore;

    void useFunctions(FunctionStore f) {
        functionStore = f;
    }

    private FunctionStore functionStore() {
        FunctionStore f = functionStore;
        if (f == null) {
            throw new IllegalArgumentException("functions are not available in this session");
        }
        return f;
    }

    @Override
    public String functions() {
        return functionStore().list();
    }

    @Override
    public com.fasterxml.jackson.databind.node.ObjectNode functionChange(
            String json, boolean delete, PermissionGate gate) {
        FunctionStore.Change c = functionStore().check(json, delete, gate);
        return c.detail().put("summary", c.summary()).put("user", c.user());
    }

    @Override
    public String applyFunctionChange(
            String json, boolean delete, PermissionGate gate, com.fasterxml.jackson.databind.node.ObjectNode asked)
            throws Exception {
        // Checked again: the files may have changed while the user read the question. Only the scope isn't: the user
        // said yes to that one.
        FunctionStore.Change c = functionStore().check(as(json, asked), delete, gate);
        keepsTo(c.scope(), asked);
        return functionStore().apply(c);
    }

    /** Spec 122: the session's skills; null until the session sets them. */
    private volatile SkillLibrary skillLibrary;

    private volatile SkillStore skillStore;

    void useSkills(SkillLibrary l, SkillStore s) {
        skillLibrary = l;
        skillStore = s;
    }

    private SkillLibrary skillLibrary() {
        SkillLibrary l = skillLibrary;
        if (l == null) {
            throw new IllegalArgumentException("skills are not available in this session");
        }
        return l;
    }

    private SkillStore skillStore() {
        SkillStore s = skillStore;
        if (s == null) {
            throw new IllegalArgumentException("skills can't be changed in this session");
        }
        return s;
    }

    @Override
    public String skills() {
        return skillLibrary().list();
    }

    @Override
    public String skill(String agent, String name, String file) throws Exception {
        return skillLibrary().load(agent, name, file);
    }

    @Override
    public com.fasterxml.jackson.databind.node.ObjectNode skillChange(String json) {
        SkillStore.Change c = skillStore().check(json);
        return c.detail().put("summary", c.summary());
    }

    @Override
    public String applySkillChange(String json, com.fasterxml.jackson.databind.node.ObjectNode asked) throws Exception {
        // Checked again: the files may have changed while the user read the question. Only the scope isn't: the user
        // said yes to that one.
        SkillStore.Change c = skillStore().check(as(json, asked));
        keepsTo(c.scope(), asked);
        return skillStore().apply(c);
    }

    /** Spec 086: the guide the system prompt no longer carries. */
    @Override
    public String guide() {
        return SystemPrompt.guide();
    }

    /** {@code api.mode()} (spec 069): the mode the agent's calls are decided in, as JSON. */
    @Override
    public String mode(String agent) {
        String m =
                engine == null ? PermissionMode.ASK.wire() : engine.mode(agent).wire();
        return Json.write(Json.object().put("mode", m));
    }

    ArrayNode list(String agent) {
        return lists.getOrDefault(agent, Json.array());
    }

    @Override
    public String todos(String agent, String json) {
        if (json == null || json.isBlank() || json.equals("undefined")) {
            return Json.write(list(agent));
        }
        JsonNode in;
        try {
            in = Json.parse(json);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException(
                    "todos takes a list such as [{text: \"read the code\", status: \"done\"}]");
        }
        if (!in.isArray()) {
            throw new IllegalArgumentException(
                    "todos takes a list such as [{text: \"read the code\", status: \"done\"}]");
        }
        if (in.size() > MAX_ITEMS) {
            throw new IllegalArgumentException("at most " + MAX_ITEMS + " todo items");
        }
        ArrayNode out = Json.array();
        for (JsonNode i : in) {
            String text = i.isTextual() ? i.asText() : i.path("text").asText("");
            String status = i.isTextual() ? "pending" : i.path("status").asText("pending");
            if (text.isBlank() || text.length() > MAX_TEXT) {
                throw new IllegalArgumentException("each todo needs a text of 1 to " + MAX_TEXT + " characters");
            }
            if (!status.equals("pending") && !status.equals("in_progress") && !status.equals("done")) {
                throw new IllegalArgumentException("a todo's status is pending, in_progress or done, not " + status);
            }
            out.addObject().put("text", text.strip()).put("status", status);
        }
        set(agent, out, "agent");
        return Json.write(out);
    }

    /** Stores the list and says who changed it: the agent, or the user (spec 091). */
    private void set(String agent, ArrayNode items, String by) {
        lists.put(agent, items);
        var e = Json.object();
        e.set("items", items.deepCopy());
        e.put("by", by);
        bus.publish(new Origin(agent, 0), "todo.updated", e);
    }

    /** {@code /clear} (spec 064): the agent's todo list belonged to the cleared conversation. */
    void clearTodos(String agent) {
        if (lists.remove(agent) != null) {
            var e = Json.object();
            e.set("items", Json.array());
            e.put("by", "user");
            bus.publish(new Origin(agent, 0), "todo.updated", e);
        }
    }

    @Override
    public String proposePlan(String agent, String plan) {
        if (!agent.equals("main")) {
            throw new IllegalArgumentException("only the main agent can propose a plan");
        }
        if (locked) {
            throw new IllegalArgumentException(
                    "this agent always runs in plan mode; report the plan in your reply instead");
        }
        if (!planMode()) {
            throw new IllegalArgumentException("plan mode is off; carry out the work instead of proposing it");
        }
        String text = plan.length() > MAX_PLAN ? plan.substring(0, MAX_PLAN) + "\n[cut]" : plan;
        bus.publish(Origin.main(0), "plan.proposed", Json.object().put("plan", text));
        dev.jharness.security.AnsweredBy.clear();
        Prompter.Answer a = prompter == null
                ? Prompter.Answer.DENY
                : prompter.ask(new Operation(
                        "proposePlan",
                        Operation.Kind.SESSION,
                        "leave plan mode and carry out this plan",
                        Json.object().put("plan", text)));
        String by = dev.jharness.security.AnsweredBy.take();
        boolean yes = a == Prompter.Answer.ONCE || a == Prompter.Answer.ALWAYS;
        var decided = Json.object().put("approved", yes);
        if (by != null) {
            // Spec 120: who answered the plan.
            decided.put("by", by);
        }
        bus.publish(Origin.main(0), "plan.decided", decided);
        if (yes) {
            set(before, "plan");
        }
        return Json.write(Json.object().put("approved", yes));
    }
}
