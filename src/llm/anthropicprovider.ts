import type { CacheTtl } from "../config/modelprofiles.ts";
import { Gathered } from "../events/gathered.ts";
import { JsonError, parseInSlices, type Fields } from "../events/json.ts";
import type { Header } from "../net/conn.ts";
import { asCount, asText, at } from "../net/jsonfields.ts";
import * as Probe from "./contextprobe.ts";
import { HttpProvider, shown } from "./httpprovider.ts";
import { ModelException, reply, systemText, type ChatReply, type ChatRequest, type OnDelta, type OnText } from "./modelprovider.ts";
import { STOP_SEQUENCES } from "./replyend.ts";
import * as Sse from "./sse.ts";

/** Stream error types that may succeed if the request is sent again (spec 020). */
const RETRYABLE_ERRORS = ["overloaded_error", "rate_limit_error", "api_error"];
/**
 * A text block that ends a cached prefix. Spec 205: the 5-minute cache sends no ttl, so that its requests stay byte for byte
 * what they were; all breakpoints share one TTL, so a longer one never follows a shorter one.
 */
const cached = (text: string, ttl: CacheTtl): Fields[] => [{ type: "text", text, cache_control: { type: "ephemeral", ...ttl === "1h" && { ttl } } }];
/** What Anthropic takes in one request. */
const MAX_MARKS = 4;
/**
 * The prompt's blocks that others share: the host's, the tools, the project. The block after them belongs to one agent, whose last message's mark covers it
 * (D-312). They get the marks that the messages leave, in this order: the project's covers all three, and the host's is every project's (D-314).
 */
const SHARED_BLOCKS = [2, 0, 1];
function system(blocks: readonly string[], ttl: CacheTtl, marks: number): Fields[] {
  const marked = SHARED_BLOCKS.filter(i => i < blocks.length).slice(0, marks);
  return blocks.flatMap((text, i) => marked.includes(i) ? cached(text, ttl) : [{ type: "text", text }]);
}
const set = (v: unknown): boolean => v !== undefined && v !== null;

/** A streaming client of Anthropic's own Messages API, for Claude (D-013). */
export class AnthropicProvider extends HttpProvider {
  readonly endpoint = this.profile.baseUrl + "/v1/messages";
  protected headers(): Header[] { return [["x-api-key", this.apiKey(true)!], ["anthropic-version", Probe.VERSION]]; }

  #stops(req: ChatRequest): readonly string[] { return req.oneBlock && !req.noStops ? STOP_SEQUENCES : []; }
  body(req: ChatRequest): Fields {
    // The last message's mark: the next request reads everything up to here from the cache (spec 040).
    const ttl = this.ttl(req), marks = new Set([...req.marks ?? [], req.messages.length - 1]), prompt = systemText(req.system);
    return {
      model: this.model, max_tokens: req.maxTokens > 0 ? req.maxTokens : this.maxTokens, stream: true,
      ...this.#stops(req).length > 0 && { stop_sequences: this.#stops(req) },
      // Without the cache one text: blocks would gain nothing, and a server like Anthropic's may take nothing else.
      ...prompt && { system: ttl ? system(typeof req.system === "string" ? [prompt] : req.system!, ttl, MAX_MARKS - marks.size) : prompt },
      messages: req.messages.map(({ role, content }, i) => ({ role, content: ttl && marks.has(i) ? cached(content, ttl) : content })),
    };
  }

  async parse(body: AsyncIterable<Uint8Array>, delta: OnText, thinkingDelta: OnDelta, req: ChatRequest): Promise<ChatReply> {
    const text = new Gathered(), thinking = new Gathered();
    let stopReason = "end_turn", input = 0, outputTokens = 0, read = 0, written = 0, thinkingTokens: number | null = null, usageEstimated = false, stopSequence: string | null = null;
    const stops = this.#stops(req);
    /** What went to the 1-hour cache; null until the reply splits its writes by TTL. */
    let hour: number | null = null;
    const split = (usage: unknown): void => {
      const h = at(usage, "cache_creation", "ephemeral_1h_input_tokens");
      if (set(h) || set(at(usage, "cache_creation", "ephemeral_5m_input_tokens"))) hour = asCount(h);
    };
    const stopped = await Sse.read(body, async (event, data) => {
      let j: unknown;
      try { j = await parseInSlices(data); }
      catch (e) { throw e instanceof JsonError ? new ModelException("bad stream event from Anthropic: " + e.message) : e; }
      switch (asText(at(j, "type"), event ?? "")) {
        case "message_start": {
          const usage = at(j, "message", "usage"), by = at(j, "message", "model");
          this.answeredBy = set(by) ? asText(by) : null;
          input = asCount(at(usage, "input_tokens"));
          read = asCount(at(usage, "cache_read_input_tokens"));
          written = asCount(at(usage, "cache_creation_input_tokens"));
          split(usage);
          break;
        }
        case "content_block_delta": {
          const kind = asText(at(j, "delta", "type")), t = asText(at(j, "delta", kind === "text_delta" ? "text" : "thinking"));
          if (kind === "text_delta") { text.add(t); if (!await delta(t)) { usageEstimated = true; return false; } }
          else if (kind === "thinking_delta") { thinking.add(t); thinkingDelta(t); }
          break;
        }
        case "message_delta": {
          const why = at(j, "delta", "stop_reason"), usage = at(j, "usage"), now = (name: string, before: number): number => set(at(usage, name)) ? asCount(at(usage, name)) : before;
          if (set(why)) stopReason = asText(why);
          // Spec 264: only one that this request asked for; a server may name another, or stop so by itself.
          const met = asText(at(j, "delta", "stop_sequence"));
          if (stopReason === "stop_sequence" && stops.includes(met)) stopSequence = met;
          if (at(usage, "output_tokens") !== undefined) outputTokens = asCount(at(usage, "output_tokens"));
          if (set(at(usage, "output_tokens_details", "thinking_tokens"))) thinkingTokens = asCount(at(usage, "output_tokens_details", "thinking_tokens"));
          // Spec 168: these counts are cumulative; input or cache counts here replace message_start's (a request whose server
          // tools ran the model more than once read more input).
          input = now("input_tokens", input);
          read = now("cache_read_input_tokens", read);
          written = now("cache_creation_input_tokens", written);
          split(usage);
          break;
        }
        case "message_stop": return false;
        case "error": throw new ModelException("Anthropic error: " + this.errorMessage(j, data), RETRYABLE_ERRORS.includes(asText(at(j, "error", "type"))));
        // Others, such as ping, content_block_start and content_block_stop, say nothing that is needed; new types may appear.
      }
      return true;
    });
    // Spec 163: retryable, so that a stream that ended before any text is sent again; text the user saw never is.
    if (!stopped) throw new ModelException("the stream from Anthropic ended before message_stop", true);
    return reply({
      text: text.text, thinking: thinking.text, stopReason, inputTokens: input + read + written, outputTokens, cacheReadTokens: read, cacheWriteTokens: written, thinkingTokens, usageEstimated, stopSequence,
      // Spec 205: writes the reply didn't split by TTL went to the cache this request asked for.
      cacheWrite1hTokens: hour !== null && hour >= 0 ? hour : this.ttl(req) === "1h" ? written : 0,
    });
  }
  errorMessage(body: unknown, text: string): string {
    const type = asText(at(body, "error", "type")), m = asText(at(body, "error", "message"));
    return m === "" ? shown(text) : type === "" ? m : `${type}: ${m}`;
  }

  protected probe(a: Probe.Asking): Promise<Probe.Found | null> { return Probe.anthropic(a); }
  protected contextNote(f: Probe.Found | null, window: number): string | null {
    const { name, model, contextWindow, contextWindowSet } = this.profile, n = (x: number): string => x.toLocaleString("en-US");
    if (contextWindowSet) return f && f.tokens < contextWindow
      ? `Anthropic reports ${n(f.tokens)} tokens of context for ${model}, less than profile ${name}'s contextWindow (${n(contextWindow)}); using ${n(f.tokens)}.` : null;
    return f ? `Context window: ${n(f.tokens)} tokens, as Anthropic reports for ${model}.`
      : `Anthropic didn't say how much context ${model} has, so JHarness assumes ${n(window)} tokens; set "contextWindow" in profile ${name} to change it.`;
  }
}
