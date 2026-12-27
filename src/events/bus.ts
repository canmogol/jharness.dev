// Stamps, validates and publishes events (D-006). Subscribers are called in the order they subscribed, before publish returns, so
// every subscriber sees the same order.
import { randomBytes } from "node:crypto";
import { instant, SYSTEM, type HostClock } from "./clock.ts";
import { levelOf, type Level } from "./eventlevel.ts";
import { checkHost, DOUBLES, EventError, isGuestType, isPluginType, MAX_GUEST_EVENT_BYTES, type HostType } from "./eventtypes.ts";
import { copy, double, Num, parseObject, utf8, write, type Fields } from "./json.ts";

/** Who an event is about: the agent name and the turn number. */
export interface Origin { readonly agent: string; readonly turn: number }
export const main = (turn: number): Origin => ({ agent: "main", turn });

/** One event: the host's envelope and the type's own fields (D-006, constitution Article VIII). */
export interface Event extends Origin {
  readonly id: string;
  /** The time, as Instant.toString gives it. */
  readonly ts: string;
  readonly session: string;
  readonly source: "host" | "guest";
  readonly type: string;
  /** Spec 176: the lowest /events choice that shows it. */
  readonly level: Level;
  /** The type's fields; never one of the envelope's names. */
  readonly body: Fields;
}
export const ENVELOPE = ["id", "ts", "session", "agent", "turn", "source", "type", "level"] as const;

/** The event as one JSON object, envelope first. */
export const toJson = ({ id, ts, session, agent, turn, source, type, level, body }: Event): Fields =>
  ({ id, ts, session, agent, turn, source, type, level, ...body });
/** The event as its line in the log. */
export const toLine = (e: Event): string => write(exact(e));
/** What that line says, for `writing`. */
export function exact(e: Event): ReadonlyMap<string, unknown> {
  // A Map, as an object would put a body's field named "1" before the envelope.
  const all = new Map<string, unknown>([...ENVELOPE.map((k): [string, unknown] => [k, e[k]]), ...Object.entries(e.body)]);
  if (e.source === "host") for (const [k, v] of all) if (DOUBLES.has(k) && typeof v === "number") all.set(k, new Num(double(v), false));
  return all;
}

/** A session id (D-070): s-, the UTC start time to the second, and 4 random hex characters, such as s-2026-11-24T105226Z-18a9. */
export const newSessionId = (millis = Date.now()): string =>
  `s-${new Date(millis).toISOString().slice(0, 19).replaceAll(":", "")}Z-${randomBytes(2).toString("hex")}`;

/** A guest's or plugin's event, whose size is checked before it is parsed. */
function received(raw: string): Fields {
  const size = utf8(raw).length;
  if (size > MAX_GUEST_EVENT_BYTES) throw new EventError(`event is ${size} bytes; the limit is ${MAX_GUEST_EVENT_BYTES}`);
  try { return parseObject(raw); }
  catch (e) { throw new EventError("event is not a JSON object: " + (e as Error).message); }
}
const withoutEnvelope = (body: Fields): Fields => Object.fromEntries(Object.entries(body).filter(([k]) => !(ENVELOPE as readonly string[]).includes(k)));

/** Spec 128: checks a plugin's event without publishing it. */
export function pluginEvent(plugin: string, raw: string): { type: string; body: Fields } {
  const body = received(raw), type = body["type"];
  if (typeof type !== "string" || !isPluginType(plugin, type))
    throw new EventError(`a plugin's events must have type plugin.${plugin}.*, got ${typeof type === "string" ? type : "none"}`);
  return { type, body: withoutEnvelope(body) };
}

export class EventBus {
  readonly #subscribers: ((e: Event) => void)[] = [];
  readonly #clock: Pick<HostClock, "millis">;
  #last = 0;
  #sequence = 0;
  constructor(readonly session: string, clock: Pick<HostClock, "millis"> = SYSTEM) { this.#clock = clock; }

  subscribe(s: (e: Event) => void): void { this.#subscribers.push(s); }

  /** Publishes a host event; the body must carry the type's required fields. */
  publish(origin: Origin, type: HostType, body: Fields): Event {
    const own = withoutEnvelope(copy(body) as Fields);
    checkHost(type, own);
    return this.#emit(origin, "host", type, own);
  }
  /**
   * Publishes an event that a guest sent as JSON through api.emit. The type must be agent.* or custom.*; envelope fields the
   * guest sent are replaced by the host's.
   */
  publishGuest(origin: Origin, raw: string): Event {
    const body = received(raw), type = body["type"];
    if (typeof type !== "string" || !isGuestType(type))
      throw new EventError("guest events must have type agent.* or custom.*, got " + (typeof type === "string" ? type : "none"));
    return this.#emit(origin, "guest", type, withoutEnvelope(body));
  }
  /** Spec 128 (D-167): as publishGuest, for an event a plugin sent; the type must be one of this plugin's own. */
  publishPlugin(origin: Origin, plugin: string, raw: string): Event {
    const { type, body } = pluginEvent(plugin, raw);
    return this.#emit(origin, "guest", type, body);
  }

  #emit({ agent, turn }: Origin, source: Event["source"], type: string, body: Fields): Event {
    const now = this.#clock.millis();
    const e: Event = { id: this.#id(now), ts: instant(now), session: this.session, agent, turn, source, type, level: levelOf(agent, type, body), body };
    for (const s of [...this.#subscribers]) s(e);
    return e;
  }
  /** Time-ordered: 12 hex digits of milliseconds, 4 of sequence, 6 random. */
  #id(millis: number): string {
    if (millis <= this.#last) this.#sequence++;
    else { this.#last = millis; this.#sequence = 0; }
    return this.#last.toString(16).padStart(12, "0") + (this.#sequence & 0xffff).toString(16).padStart(4, "0") + randomBytes(3).toString("hex");
  }
}
