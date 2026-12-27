// Spec 168: the stream rules of the model contracts, contracts/models/.
import { parse, type Fields } from "../../src/events/json.ts";
import { asText, at, items } from "../../src/net/jsonfields.ts";
import * as Contracts from "./contracts.ts";
import { JsonSchema } from "./jsonschema.ts";

export const MESSAGES = "anthropic-messages", CHAT = "openai-chat";
export const contract = (name: string): Fields => Contracts.json("models", name, "contract.json");
/**
 * What in a stream breaks its contract; empty when nothing.
 * @param how whole: it starts and ends as the rules say. cut: a reply cut short, which starts as a real one does. events: single events, such as a docs snippet
 */
export function broken(name: string, stream: string, how: "whole" | "cut" | "events"): string[] {
  const schema = new JsonSchema(contract(name)), events = Contracts.sse(stream), bad: string[] = [], messages = name === MESSAGES;
  let done = false, finished = false;
  for (const [i, { event, data }] of events.entries()) {
    const last = i === events.length - 1;
    if (!messages && data === "[DONE]") {
      done = last;
      if (!last) bad.push(`event ${i}: [DONE] before the end`);
      continue;
    }
    let j: unknown;
    try { j = parse(data); } catch { bad.push(`event ${i} is not JSON: ${data}`); continue; }
    // An OpenAI-compatible event with an error field is an error body.
    bad.push(...schema.errors(!messages && at(j, "error") !== undefined ? "/definitions/errorBody" : "/definitions/event", j).map(m => `event ${i} ${m}`));
    const type = asText(at(j, "type"));
    if (!messages) { finished ||= items(at(j, "choices")).some(c => (at(c, "finish_reason") ?? null) !== null); continue; }
    if (event !== type) bad.push(`event ${i}: named ${event} but of type ${type}`);
    if (i === 0 && how !== "events" && type !== "message_start") bad.push(`the stream starts with ${type}, not message_start`);
    finished = type === "message_stop" && last;
  }
  if (how !== "whole") return bad;
  if (events.length === 0) bad.push("no events");
  else if (messages && !finished) bad.push("a whole stream ends with message_stop");
  else if (!messages && !(finished && done)) bad.push("a whole stream has a finish_reason and ends with [DONE]");
  return bad;
}
