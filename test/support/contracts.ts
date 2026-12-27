// The checked-in contracts under contracts/ (spec 168), for every part's contract tests.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ENVELOPE, toJson, type Event } from "../../src/events/bus.ts";
import { isObject, write, type Fields } from "../../src/events/json.ts";
import { JsonSchema } from "./jsonschema.ts";

/** A file or folder under contracts/. */
export const path = (...parts: string[]): string => join(import.meta.dir, "../../contracts", ...parts);
export const json = (...parts: string[]): Fields => JSON.parse(readFileSync(path(...parts), "utf8")) as Fields;

/**
 * The events of a server-sent event stream: `event:` and `data:` fields, comments skipped, an event ended by a blank line (or the
 * end of the text). Lines end with LF, CR or CRLF.
 */
export function sse(stream: string): { event: string | null; data: string }[] {
  const out: { event: string | null; data: string }[] = [], value = (s: string): string => s.replace(/^ /, "");
  let event: string | null = null, data: string[] | null = null;
  for (const line of [...stream.split(/\r\n|\r|\n/), ""]) {
    if (line.startsWith("event:")) event = value(line.slice(6));
    else if (line.startsWith("data:")) (data ??= []).push(value(line.slice(5)));
    else if (line === "") {
      if (data !== null || event !== null) out.push({ event, data: (data ?? []).join("\n") });
      event = data = null;
    }
  }
  return out;
}

const at = (v: unknown, ...names: string[]): unknown => names.reduce((x, n) => isObject(x) && Object.hasOwn(x, n) ? x[n] : undefined, v);
const cut = (s: string): string => s.length > 300 ? s.slice(0, 300) + "…" : s;

/**
 * The event stream's contract, contracts/events/events.schema.json. An event fits when its envelope does and, for a host type, its
 * body has the type's required fields and no field the schema doesn't list; a guest or plugin type matches one of `guestTypes` and
 * may carry anything.
 */
export const events = {
  doc: json("events", "events.schema.json"),
  get hostTypes(): string[] { return Object.keys(this.doc["types"] as Fields); },
  /** The schema of a host type's body. */
  type(type: string): { required: string[]; properties: Fields } {
    const t = at(this.doc, "types", type);
    return { required: (at(t, "required") ?? []) as string[], properties: (at(t, "properties") ?? {}) as Fields };
  },
  /** The schema of a record that isn't an event but shares the stream, such as `result`. */
  record(type: string): unknown { return at(this.doc, "records", type); },
  isGuestType(type: string): boolean { return (this.doc["guestTypes"] as { pattern: string }[]).some(g => new RegExp(g.pattern).test(type)); },
  /** What in a whole event line breaks the contract. */
  errors(event: Fields): string[] {
    const out = new JsonSchema(this.doc).errors("/definitions/envelope", event), type = String(event["type"] ?? ""), source = String(event["source"] ?? "");
    if (at(this.doc, "types", type) !== undefined) {
      if (source !== "host") out.push(`${type} is a host type but its source is ${source}`);
      const body = Object.fromEntries(Object.entries(event).filter(([k]) => !(ENVELOPE as readonly string[]).includes(k)));
      out.push(...new JsonSchema({ type: "object", additionalProperties: false, ...this.type(type) }).errors("", body).map(e => `${type} ${e}`));
    } else if (!this.isGuestType(type)) out.push(`no type ${type} in contracts/events/events.schema.json`);
    else if (source !== "guest") out.push(`${type} is a guest type but its source is ${source}`);
    return out;
  },
  /** Throws an error naming `what` when the event breaks the contract. */
  require(event: Fields, what: string): void {
    const e = this.errors(event);
    if (e.length > 0) throw new Error(`${what}: ${e.join("; ")} in ${cut(write(event))}`);
  },
  requireEvent(e: Event): void { this.require(toJson(e), "event " + e.type); },
};

/**
 * The MCP messages JHarness speaks, against contracts/mcp/: the JSON-RPC envelope from the vendored schema, then the method's own
 * definition (the request's for a request, the result's for a result). A fake MCP server checks each answer it gives.
 */
export const mcp = {
  contract: json("mcp", "contract.json"),
  get protocol(): string { return String(at(this.contract, "contract", "protocol")); },
  /** @param answering the method of the request that a result or error answers, or null when unknown */
  errors(message: Fields, answering: string | null): string[] {
    const schema = new JsonSchema(json("mcp", String(at(this.contract, "contract", "schema")))), method = message["method"], out: string[] = [];
    const check = (pointer: unknown, v: unknown): string[] => typeof pointer === "string" ? schema.errors(pointer, v) : [];
    if (typeof method === "string" && "id" in message) out.push(...check("/definitions/JSONRPCRequest", message), ...check(at(this.contract, "methods", method, "request"), message));
    else if (typeof method === "string") out.push(...check("/definitions/JSONRPCNotification", message), ...check(at(this.contract, "notifications", method), message));
    else if ("error" in message) out.push(...check("/definitions/JSONRPCError", message));
    else {
      out.push(...check("/definitions/JSONRPCResponse", message));
      if (answering !== null && "result" in message) out.push(...check(at(this.contract, "methods", answering, "result"), message["result"]).map(e => "result " + e));
    }
    return out;
  },
  /** Throws when a fake server's message breaks the contract. */
  requireFromServer<T extends Fields>(message: T, answering: string | null): T {
    const e = this.errors(message, answering);
    if (e.length > 0) throw new Error(`the fake MCP server's answer to ${answering} breaks contracts/mcp: ${e.join("; ")} in ${write(message)}`);
    return message;
  },
};
