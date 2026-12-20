package dev.jharness.testing;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;

/**
 * Spec 168: the MCP messages JHarness speaks, against {@code contracts/mcp/}: the JSON-RPC envelope from the vendored
 * schema, then the method's own definition (the request's for a request, the result's for a result). For fakes of MCP
 * servers in every module's tests: a fake checks each answer it gives with {@link #requireFromServer}.
 */
public final class McpContract {

    private static volatile McpContract loaded;

    private final JsonNode contract;
    private final JsonSchema schema;

    private McpContract() {
        contract = Contracts.json(Contracts.path("mcp", "contract.json"));
        schema = Contracts.schema(
                Contracts.path("mcp", contract.path("contract").path("schema").asText()));
    }

    public static McpContract get() {
        McpContract c = loaded;
        if (c == null) {
            c = new McpContract();
            loaded = c;
        }
        return c;
    }

    /** {@code contracts/mcp/contract.json}. */
    public JsonNode contract() {
        return contract;
    }

    /** The protocol version the contract is for. */
    public String protocol() {
        return contract.path("contract").path("protocol").asText();
    }

    /**
     * What in {@code message} breaks the contract. {@code answering} is the method of the request a result or error
     * answers (null when unknown); requests and notifications name their own.
     */
    public List<String> errors(JsonNode message, String answering) {
        List<String> out = new ArrayList<>();
        String method = message.path("method").asText(null);
        if (method != null && message.has("id")) {
            out.addAll(schema.errors("/definitions/JSONRPCRequest", message));
            JsonNode d = contract.path("methods").path(method).path("request");
            if (!d.isMissingNode()) {
                out.addAll(schema.errors(d.asText(), message));
            }
        } else if (method != null) {
            out.addAll(schema.errors("/definitions/JSONRPCNotification", message));
            JsonNode d = contract.path("notifications").path(method);
            if (!d.isMissingNode()) {
                out.addAll(schema.errors(d.asText(), message));
            }
        } else if (message.has("error")) {
            out.addAll(schema.errors("/definitions/JSONRPCError", message));
        } else {
            out.addAll(schema.errors("/definitions/JSONRPCResponse", message));
            JsonNode d = answering == null
                    ? null
                    : contract.path("methods").path(answering).path("result");
            if (d != null && !d.isMissingNode() && message.has("result")) {
                for (String e : schema.errors(d.asText(), message.get("result"))) {
                    out.add("result " + e);
                }
            }
        }
        return out;
    }

    /** Throws an {@link AssertionError} when a fake server's {@code message}, answering {@code answering}, breaks the contract. */
    public JsonNode requireFromServer(JsonNode message, String answering) {
        List<String> e = errors(message, answering);
        if (!e.isEmpty()) {
            throw new AssertionError("the fake MCP server's answer to " + answering + " breaks contracts/mcp: "
                    + String.join("; ", e) + " in " + message);
        }
        return message;
    }
}
