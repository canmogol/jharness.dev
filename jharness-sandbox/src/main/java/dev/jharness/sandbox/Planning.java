package dev.jharness.sandbox;

import com.fasterxml.jackson.databind.node.ObjectNode;

/**
 * {@code api.todos} and {@code api.proposePlan} (spec 036, D-075); {@code api.mode}, {@code api.commands},
 * {@code api.saveCommand} and {@code api.deleteCommand} (spec 069). The agent module implements it.
 */
public interface Planning {

    /** Sets the agent's todo list when {@code json} is a list, and returns the list as JSON. */
    String todos(String agent, String json);

    /** In plan mode: shows the plan and asks the user whether to leave plan mode and carry it out. */
    String proposePlan(String agent, String plan);

    /** Spec 086: the commands and options the user types, for {@code api.help("jharness")}; null when there is none. */
    default String guide() {
        return null;
    }

    default String mode(String agent) {
        throw new IllegalArgumentException("mode is not available in this session");
    }

    /** The slash commands, as a JSON array. */
    default String commands() {
        throw new IllegalArgumentException("commands is not available in this session");
    }

    /**
     * Checks a save ({@code delete} false) or delete request, before the user is asked; throws for a bad one. A JS command
     * is loaded once to check it, its calls going through the caller's {@code gate}.
     *
     * @return the question's {@code summary}, and {@code path}, {@code name}, {@code scope} and {@code text} for its detail
     */
    default ObjectNode commandChange(String json, boolean delete, dev.jharness.security.PermissionGate gate) {
        throw new IllegalArgumentException("commands can't be changed in this session");
    }

    /** Makes a change {@link #commandChange} checked, after the user's yes; returns the result as JSON. */
    default String applyCommandChange(
            String json, boolean delete, dev.jharness.security.PermissionGate gate, ObjectNode asked) throws Exception {
        throw new IllegalArgumentException("commands can't be changed in this session");
    }

    /**
     * Spec 082: checks {@code api.requestMount}, before the gate; throws for a bad one.
     *
     * @return the question's {@code summary} and its detail: {@code path}, {@code scope}, {@code text} (the reason)
     */
    default ObjectNode mountRequest(String json) {
        throw new IllegalArgumentException("requestMount is not available in this session");
    }

    /**
     * Spec 082: adds the mount {@link #mountRequest} checked, after the user's yes; returns the result as JSON.
     *
     * <p>Here and in every {@code apply} method, {@code asked} is the detail the question showed. The files may have changed
     * while it waited, so the request is checked again, but the change keeps to the {@code scope} and {@code path} the user
     * said yes to: it is never made for more projects, or to another file.
     */
    default String applyMount(String json, ObjectNode asked) throws Exception {
        throw new IllegalArgumentException("requestMount is not available in this session");
    }

    /** Spec 080: the custom agents, and folders that didn't load, as JSON. */
    default String customAgents() {
        throw new IllegalArgumentException("customAgents is not available in this session");
    }

    /**
     * Spec 080: checks a save ({@code delete} false) or delete request from {@code caller}, before the gate; throws for a bad
     * one.
     *
     * @return the question's {@code summary} and its detail: {@code path}, {@code name}, {@code scope}, {@code text}
     */
    default ObjectNode agentChange(String json, boolean delete, String caller) {
        throw new IllegalArgumentException("agents can't be changed in this session");
    }

    /** Spec 080: makes a change {@link #agentChange} checked, after the user's yes; returns the result as JSON. */
    default String applyAgentChange(String json, boolean delete, String caller, ObjectNode asked) throws Exception {
        throw new IllegalArgumentException("agents can't be changed in this session");
    }

    /** Spec 079: the saved functions, and files that didn't load, as a JSON array. */
    default String functions() {
        throw new IllegalArgumentException("functions is not available in this session");
    }

    /**
     * Spec 079: checks a save ({@code delete} false) or delete request, before the gate; throws for a bad one. The code is
     * loaded once to check it, its calls going through the caller's {@code gate}.
     *
     * @return the question's {@code summary}, {@code user} (true: always asks) and the detail: {@code path}, {@code name},
     *     {@code scope}, {@code text}, and for a project function {@code diff}
     */
    default ObjectNode functionChange(String json, boolean delete, dev.jharness.security.PermissionGate gate) {
        throw new IllegalArgumentException("functions can't be changed in this session");
    }

    /** Spec 079: makes a change {@link #functionChange} checked, after the gate's yes; returns the result as JSON. */
    default String applyFunctionChange(
            String json, boolean delete, dev.jharness.security.PermissionGate gate, ObjectNode asked) throws Exception {
        throw new IllegalArgumentException("functions can't be changed in this session");
    }

    /** Spec 122: every skill, and folders that didn't load, as JSON. */
    default String skills() {
        throw new IllegalArgumentException("skills is not available in this session");
    }

    /**
     * Spec 122: a skill's instructions and files for {@code agent}, or one of its files when {@code file} isn't null; loading
     * the instructions defines its helpers before the agent's later blocks.
     */
    default String skill(String agent, String name, String file) throws Exception {
        throw new IllegalArgumentException("skill is not available in this session");
    }

    /**
     * Spec 122: checks a save request, before the gate; throws for a bad one.
     *
     * @return the question's {@code summary} and its detail: {@code path}, {@code name}, {@code scope}, {@code text}
     */
    default ObjectNode skillChange(String json) {
        throw new IllegalArgumentException("skills can't be changed in this session");
    }

    /** Spec 122: makes a change {@link #skillChange} checked, after the user's yes; returns the result as JSON. */
    default String applySkillChange(String json, ObjectNode asked) throws Exception {
        throw new IllegalArgumentException("skills can't be changed in this session");
    }
}
