package dev.jharness.cli;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.llm.ChatReply;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ModelException;
import dev.jharness.llm.ModelProvider;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * Spec 181: a fake model whose every call waits until the test answers it. Each agent (main, sub-N) has at most one call
 * waiting; {@link #reply} gives it its text, and a cancel or an interrupt of the calling thread ends it as a real stream's
 * would, with {@link ModelException}. It publishes the events {@code ReplayProvider} does, so the session sees a model.
 * Subagents share it through {@link #forAgent}, each under its own name, so the test answers each agent on its own.
 */
final class GatedModel implements ModelProvider {

    /** One call waiting for its reply. */
    static final class Call {
        final String agent;
        final ChatRequest request;
        final CompletableFuture<String> reply = new CompletableFuture<>();

        Call(String agent, ChatRequest request) {
            this.agent = agent;
            this.request = request;
        }
    }

    private final EventBus bus;
    private final Supplier<Origin> origin;
    private final Map<String, Call> waiting = new ConcurrentHashMap<>();
    /** Calls per agent so far. */
    private final Map<String, Integer> calls = new ConcurrentHashMap<>();
    /** What broke the fake's own rules (two calls of one agent at once); the test fails on any. */
    final List<String> faults = java.util.Collections.synchronizedList(new ArrayList<>());

    GatedModel(EventBus bus, Supplier<Origin> origin) {
        this.bus = bus;
        this.origin = origin;
    }

    @Override
    public String provider() {
        return "gated";
    }

    @Override
    public String model() {
        return "gated";
    }

    /** The agents whose call waits for a reply now. */
    java.util.Set<String> waiting() {
        return new TreeSet<>(waiting.keySet());
    }

    /** The request {@code agent}'s waiting call sent, or null. */
    ChatRequest request(String agent) {
        Call c = waiting.get(agent);
        return c == null ? null : c.request;
    }

    int calls(String agent) {
        return calls.getOrDefault(agent, 0);
    }

    /** Answers {@code agent}'s waiting call with {@code text}. */
    void reply(String agent, String text) {
        Call c = waiting.get(agent);
        if (c == null) {
            throw new AssertionError("no model call of " + agent + " waits; waiting: " + waiting());
        }
        c.reply.complete(text);
    }

    @Override
    public ChatReply stream(ChatRequest request, Consumer<String> onDelta) throws ModelException {
        return stream(request, onDelta, origin);
    }

    @Override
    public void cancel() {
        cancel(origin.get().agent());
    }

    private void cancel(String agent) {
        Call c = waiting.get(agent);
        if (c != null) {
            c.reply.completeExceptionally(new ModelException("cancelled"));
        }
    }

    @Override
    public ModelProvider forAgent(Supplier<Origin> as) {
        GatedModel shared = this;
        return new ModelProvider() {
            @Override
            public String provider() {
                return shared.provider();
            }

            @Override
            public String model() {
                return shared.model();
            }

            @Override
            public ChatReply stream(ChatRequest request, Consumer<String> onDelta) throws ModelException {
                return shared.stream(request, onDelta, as);
            }

            @Override
            public void cancel() {
                shared.cancel(as.get().agent());
            }
        };
    }

    private ChatReply stream(ChatRequest request, Consumer<String> onDelta, Supplier<Origin> as) throws ModelException {
        Origin o = as.get();
        Call call = new Call(o.agent(), request);
        if (waiting.putIfAbsent(o.agent(), call) != null) {
            faults.add("a second model call of " + o.agent() + " while one waits");
            throw new ModelException("a second call of " + o.agent());
        }
        calls.merge(o.agent(), 1, Integer::sum);
        String text;
        try {
            bus.publish(
                    o,
                    "model.request",
                    Json.object()
                            .put("provider", "gated")
                            .put("model", "gated")
                            .put("messages", request.messages().size()));
            text = call.reply.get();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw stopped(o, "interrupted");
        } catch (ExecutionException e) {
            throw stopped(o, String.valueOf(e.getCause().getMessage()));
        } finally {
            waiting.remove(o.agent(), call);
        }
        bus.publish(o, "model.delta", Json.object().put("text", text));
        onDelta.accept(text);
        ChatReply reply = new ChatReply(text, "", "stop", 0, 0, 0, 0, 0);
        bus.publish(
                o,
                "model.completed",
                Json.object()
                        .put("provider", "gated")
                        .put("model", "gated")
                        .put("stopReason", "stop")
                        .put("inputTokens", 0)
                        .put("outputTokens", 0)
                        .put("text", text));
        return reply;
    }

    private ModelException stopped(Origin o, String why) {
        bus.publish(o, "model.error", Json.object().put("provider", "gated").put("message", why));
        return new ModelException(why);
    }
}
