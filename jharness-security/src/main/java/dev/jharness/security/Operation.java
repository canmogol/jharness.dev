package dev.jharness.security;

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.Locale;

/**
 * An {@code api} call waiting for a permission decision.
 *
 * @param api the method, e.g. {@code writeFile} or {@code git}
 * @param kind {@link Kind}
 * @param summary one line for a person, e.g. {@code write src/App.java (1,204 bytes)}
 * @param detail structured detail for events and later for approval prompts
 */
public record Operation(String api, Kind kind, String summary, ObjectNode detail) {

    public enum Kind {
        READ,
        WRITE,
        GIT_READ,
        GIT_WRITE,
        EMIT,
        /** A Maven, Gradle or npm run (spec 013): it runs the project's own build code. */
        BUILD,
        /** A connection through the egress proxy that no rule decided (spec 011); asked by the proxy itself. */
        NETWORK,
        /** An {@code api.http} GET or HEAD, or an {@code api.fetch} (spec 016): the network rules alone decide. */
        HTTP,
        /** An {@code api.http} POST, PUT, PATCH or DELETE (spec 016): it changes state somewhere else. */
        HTTP_WRITE,
        /** An {@code api.spawnAgent} (spec 026): it changes nothing itself; the subagent's own calls are decided one by one. */
        AGENT,
        /** The agent's own session state (spec 036): its todo list, or a plan it proposes; no file or process. */
        SESSION,
        /** An {@code api.mcp} tool call (spec 037): the server may do anything, so it asks by default. */
        MCP,
        /** An {@code api.deleteFolder} (spec 056): asked even in accept-edits mode, unless a saved rule allows it. */
        DELETE,
        /** A change to the user's JHarness setup (spec 069): saving or deleting a slash command. Always asked; no mode or rule allows it. */
        CONFIG;

        /** True for kinds that change state and need approval by default (D-010). */
        public boolean changesState() {
            return this == WRITE
                    || this == GIT_WRITE
                    || this == BUILD
                    || this == HTTP_WRITE
                    || this == MCP
                    || this == DELETE
                    || this == CONFIG;
        }

        public String wire() {
            return name().toLowerCase(Locale.ROOT).replace('_', '-');
        }
    }

    /**
     * Whether the question takes only yes or no, never "always": a change to the user's setup (spec 069), a plan
     * (spec 036), or a plugin's call (spec 128, D-167), whose saved rule would also allow the agent.
     */
    public boolean yesNoOnly() {
        return kind == Kind.CONFIG
                || api.equals("proposePlan")
                || detail != null && detail.path("yesNoOnly").asBoolean(false);
    }
}
