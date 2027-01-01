import { Gathered } from "../events/gathered.ts";
import { JsonError, parseInSlices, type Fields } from "../events/json.ts";
import type { Header } from "../net/conn.ts";
import { asCount, asText, at, str } from "../net/jsonfields.ts";
import * as Probe from "./contextprobe.ts";
import { HttpProvider, shown } from "./httpprovider.ts";
import { ModelException, reply, systemText, type ChatReply, type ChatRequest, type OnDelta, type OnText } from "./modelprovider.ts";
import * as Sse from "./sse.ts";
import { ThinkSplitter } from "./thinksplitter.ts";

/** Fields of a chunk that carry thinking: llama.cpp, LM Studio and vLLM use the first; Ollama and others the second. */
const REASONING_FIELDS = ["reasoning_content", "reasoning"];

/** What a field of a list's parts of one type says, all of it; "" for anything that isn't a list. */
const ofParts = (parts: unknown, type: string, says: (part: unknown) => string): string =>
  Array.isArray(parts) ? parts.map(p => at(p, "type") === type ? says(p) : "").join("") : "";
const textOf = (parts: unknown): string => ofParts(parts, "text", p => str(at(p, "text")));
/** The thinking in a list of parts, each of which has it as a list of text parts or as a text. */
const thinkingOf = (parts: unknown): string => ofParts(parts, "thinking", p => { const t = at(p, "thinking"); return str(t) || textOf(t); });

/** Streaming Chat Completions: Ollama, llama.cpp, vLLM and other OpenAI-compatible servers (D-013, D-035). */
export class OpenAiCompatibleProvider extends HttpProvider {
  readonly endpoint = this.profile.baseUrl + "/chat/completions";
  protected headers(): Header[] {
    const key = this.apiKey(false);
    return key === null ? [] : [["authorization", "Bearer " + key]];
  }

  body(req: ChatRequest): Fields {
    const system = systemText(req.system);
    return {
      model: this.model, stream: true, max_tokens: req.maxTokens > 0 ? req.maxTokens : this.maxTokens, stream_options: { include_usage: true },
      messages: [...system ? [{ role: "system", content: system }] : [], ...req.messages.map(({ role, content }) => ({ role, content }))],
    };
  }

  async parse(body: AsyncIterable<Uint8Array>, delta: OnText, thinkingDelta: OnDelta): Promise<ChatReply> {
    const { baseUrl } = this.profile;
    const text = new Gathered(), thinking = new Gathered();
    let fresh = "", stop: string | null = null, usage: unknown, goesOn = true;
    const think = (t: string): void => { thinking.add(t); thinkingDelta(t); };
    // A leading <think>…</think> in the content is thinking, not reply (D-046).
    const split = new ThinkSplitter(t => { fresh += t; }, think);
    const pass = async (): Promise<void> => {
      const t = fresh;
      if (t === "") return;
      fresh = "";
      text.add(t);
      goesOn &&= await delta(t);
    };
    const done = await Sse.read(body, async (_, data) => {
      if (data === "[DONE]") return false;
      let j: unknown;
      try { j = await parseInSlices(data); }
      catch (e) { throw e instanceof JsonError ? new ModelException(`bad stream chunk from ${baseUrl}: ${e.message}`) : e; }
      if (at(j, "error") !== undefined) throw new ModelException("openai-compatible error: " + this.errorMessage(j, data));
      const choice = at(j, "choices", 0), why = at(choice, "finish_reason");
      for (const field of REASONING_FIELDS) {
        const t = str(at(choice, "delta", field));
        if (t !== "") think(t);
      }
      const content = at(choice, "delta", "content");
      // Mistral sends lists while a model thinks; the last of them also has the first piece of the reply.
      if (Array.isArray(content)) {
        const t = thinkingOf(content);
        if (t !== "") think(t);
        split.feed(textOf(content));
      } else split.feed(asText(content));
      await pass();
      if (why !== undefined && why !== null) stop = asText(why);
      usage = at(j, "usage") ?? usage;
      // After the last words only the usage follows.
      return goesOn || stop !== null;
    });
    const usageEstimated = !goesOn && stop === null;
    split.finish();
    await pass();
    // Spec 163: retryable, so that a stream that ended before any text is sent again; text the user saw never is.
    if (!done && stop === null) throw new ModelException(`the stream from ${baseUrl} ended before the reply was complete`, true);
    const thought = at(usage, "completion_tokens_details", "reasoning_tokens");
    return reply({
      text: text.text, thinking: thinking.text, usageEstimated, thinkingTokens: thought === undefined || thought === null ? null : asCount(thought),
      stopReason: stop ?? "stop", inputTokens: asCount(at(usage, "prompt_tokens")), outputTokens: asCount(at(usage, "completion_tokens")),
      // Already part of prompt_tokens (OpenAI, vLLM and LM Studio report it; spec 040).
      cacheReadTokens: asCount(at(usage, "prompt_tokens_details", "cached_tokens")),
    });
  }
  errorMessage(body: unknown, text: string): string {
    const e = at(body, "error");
    return typeof e === "string" ? e : asText(at(e, "message")) || shown(text);
  }

  protected probe(a: Probe.Asking): Promise<Probe.Found | null> { return Probe.probe(a); }
  protected contextNote(f: Probe.Found | null, window: number): string | null {
    const { name, model, contextWindow, contextWindowSet } = this.profile, n = (x: number): string => x.toLocaleString("en-US");
    if (contextWindowSet) return f && f.tokens < contextWindow
      ? `${f.server} loaded ${model} with ${n(f.tokens)} tokens of context, less than profile ${name}'s contextWindow (${n(contextWindow)}); using ${n(f.tokens)}.` : null;
    return f ? `Context window: ${n(f.tokens)} tokens, as ${f.server} reports for ${model}.`
      : `The server didn't say how much context ${model} has, so JHarness assumes ${n(window)} tokens; set "contextWindow" in profile ${name} to the context the server loads.`;
  }
}
