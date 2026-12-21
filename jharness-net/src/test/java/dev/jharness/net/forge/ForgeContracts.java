package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.testing.Contracts;
import dev.jharness.testing.JsonSchema;

/**
 * Spec 173: the fakes of the adapter tests answer only in shapes their forge's contract ({@code contracts/forges/FORGE})
 * allows, as {@code ForgeContractTest.fakeAnswer} does for GitHub.
 */
final class ForgeContracts {

    private ForgeContracts() {}

    /** {@code body}, checked against the operation's response schema for {@code status} when it is JSON and there is one. */
    static String answer(String forge, String operation, int status, String body) {
        JsonNode c = Contracts.json(Contracts.path("forges", forge, "contract.json"));
        JsonNode pointer =
                c.path("operations").path(operation).path("responses").path(String.valueOf(status));
        JsonNode parsed;
        try {
            parsed = Json.parse(body);
        } catch (IllegalArgumentException e) {
            return body;
        }
        if (!pointer.isMissingNode()) {
            JsonSchema.of(c).require(pointer.asText(), parsed, "the fake " + forge + "'s " + status);
        }
        return body;
    }

    /** A contract's fixture file, parsed, for a fake to change and send. */
    static ObjectNode fixture(String forge, String file) {
        return (ObjectNode) Contracts.json(Contracts.path("forges", forge, file));
    }
}
