// Model replies in each provider's streaming wire format (OpenAI Chat Completions chunks, Anthropic Messages events), for the stub
// server. Spec 168: each one fits the provider's contract in contracts/models/; a stream cut short on purpose still starts as a
// real one does, and every event in it fits.
import { write, type Fields } from "../../src/events/json.ts";

const data = (...chunks: string[]): string => chunks.map(c => `data: ${c}\n\n`).join("");
/** Events named after their type. */
const events = (...all: string[]): string => all.map(e => `event: ${(JSON.parse(e) as { type: string }).type}\ndata: ${e}\n\n`).join("");

/** Spec 168: one Chat Completions chunk, with the fields every chunk has; `content` null for an empty delta, `finishReason` null while it goes on. */
export const chunk = (content: string | null, finishReason: string | null = null): string => data(write({
  id: "chatcmpl-stub", object: "chat.completion.chunk", created: 1700000000, model: "m-1",
  choices: [{ index: 0, delta: content === null ? {} : { content }, finish_reason: finishReason }],
}));
/** A whole Chat Completions reply of one text: the text, the stop and [DONE]. */
export const openAiReply = (text: string): string => chunk(text) + chunk(null, "stop") + data("[DONE]");

export const OPENAI_OK = data(
  '{"id":"c1","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}',
  '{"id":"c1","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"content":"```js\\n"},"finish_reason":null}]}',
  '{"id":"c1","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"content":"api.readFile(\'a\')\\n```"},"finish_reason":null}]}',
  '{"id":"c1","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
  '{"id":"c1","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[],"usage":{"prompt_tokens":12,"completion_tokens":9,"total_tokens":21}}',
  '[DONE]',
);
/** Ends mid-reply: no finish_reason and no [DONE]. */
export const OPENAI_CUT = data(
  '{"id":"c2","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}',
);
export const OPENAI_ERROR = '{"error":{"message":"model \'nope\' not found","type":"not_found","param":null,"code":"model_not_found"}}';
export const ANTHROPIC_OK = events(
  '{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"claude-test","stop_reason":null,"usage":{"input_tokens":25,"output_tokens":1}}}',
  '{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
  '{"type":"ping"}',
  '{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}',
  '{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":", world"}}',
  '{"type":"content_block_stop","index":0}',
  '{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":4}}',
  '{"type":"message_stop"}',
);
/** An error event in the middle of a stream. */
export const ANTHROPIC_STREAM_ERROR = events(
  '{"type":"message_start","message":{"id":"msg_2","type":"message","role":"assistant","content":[],"model":"claude-test","stop_reason":null,"usage":{"input_tokens":5}}}',
  '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
);
/** Ends without message_stop. */
export const ANTHROPIC_CUT = events(
  '{"type":"message_start","message":{"id":"msg_3","type":"message","role":"assistant","content":[],"model":"claude-test","stop_reason":null,"usage":{"input_tokens":5,"output_tokens":1}}}',
  '{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
  '{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}',
);
/** Text first, then an overloaded error: the user already saw text, so it isn't sent again. */
export const ANTHROPIC_OVERLOADED_AFTER_TEXT = events(
  '{"type":"message_start","message":{"id":"msg_3","type":"message","role":"assistant","content":[],"model":"claude-test","stop_reason":null,"usage":{"input_tokens":5,"output_tokens":1}}}',
  '{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
  '{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}',
  '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
);
export const ANTHROPIC_RATE_LIMIT = '{"type":"error","error":{"type":"rate_limit_error","message":"Number of requests has exceeded your rate limit"}}';
export const ANTHROPIC_OVERLOADED = '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
export const ANTHROPIC_401 = '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}';
/** Thinking in reasoning_content (LM Studio, llama.cpp) and reasoning (Ollama), then the reply. */
export const OPENAI_REASONING = data(
  '{"id":"c3","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning_content":"The user says hi."}}]}',
  '{"id":"c3","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"reasoning":" Greet back."},"finish_reason":null}]}',
  '{"id":"c3","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"content":"\\n\\n"},"finish_reason":null}]}',
  '{"id":"c3","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"content":"Hi!"},"finish_reason":"stop"}]}',
  '[DONE]',
);
/** Chunks whose `delta.content` is each of these, then the stop and [DONE]. */
export const contents = (...all: unknown[]): string => data(...all.map(content => write({
  id: "c4", object: "chat.completion.chunk", created: 1700000000, model: "m-1", choices: [{ index: 0, delta: { content }, finish_reason: null }],
}))) + chunk(null, "stop") + data("[DONE]");
const thought = (text: string): Fields => ({ type: "thinking", thinking: [{ type: "text", text }] });
/** Mistral's reasoning models: lists while it thinks, one list with the last thought and the first piece of the reply, then strings. */
export const OPENAI_PARTS = contents("", [thought("Read ")], [thought("a.")], [thought(""), { type: "text", text: "```" }], "js\napi.readFile('a", ".txt')\n```");
/** Inline thinking with split tags and a code block inside it, which must not run. */
export const OPENAI_THINK_TAGS = data(
  '{"id":"c3","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"content":"<thi"},"finish_reason":null}]}',
  '{"id":"c3","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"content":"nk>Maybe:\\n```js\\napi.writeFile(\'x\', \'y\')\\n```\\n</th"}}]}',
  '{"id":"c3","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"content":"ink>\\n\\nNo code needed."},"finish_reason":"stop"}]}',
  '[DONE]',
);
export const ANTHROPIC_THINKING = events(
  '{"type":"message_start","message":{"id":"msg_2","type":"message","role":"assistant","content":[],"model":"claude-test","stop_reason":null,"usage":{"input_tokens":5,"output_tokens":1}}}',
  '{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}',
  '{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Check the file."}}',
  '{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig"}}',
  '{"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}',
  '{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Done."}}',
  '{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":9}}',
  '{"type":"message_stop"}',
);
