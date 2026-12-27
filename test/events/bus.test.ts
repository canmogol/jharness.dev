import { describe, expect, test } from "bun:test";
import { ENVELOPE, EventBus, main, pluginEvent, toJson, toLine, type Event } from "../../src/events/bus.ts";
import { levelOf, LEVELS } from "../../src/events/eventlevel.ts";
import { EventError, HOST_TYPES, isPluginType, MAX_GUEST_EVENT_BYTES, type HostType } from "../../src/events/eventtypes.ts";
import type { Fields } from "../../src/events/json.ts";
import { events as contract } from "../support/contracts.ts";
import { JsonSchema } from "../support/jsonschema.ts";
import { SimClock } from "../support/simclock.ts";

const bus = (): { bus: EventBus; seen: Event[] } => {
  const b = new EventBus("s-test"), seen: Event[] = [];
  b.subscribe(e => seen.push(e));
  return { bus: b, seen };
};

describe("EventBusTest", () => {
  test("stampsEnvelope", () => {
    const { bus: b, seen } = bus(), e = b.publish({ agent: "main", turn: 3 }, "api.call", { api: "readFile", status: "ok" });
    expect(seen).toEqual([e]);
    const j = JSON.parse(toLine(e)) as Fields;
    // Spec 176: the level comes right after the type.
    expect(Object.keys(j)).toEqual(["id", "ts", "session", "agent", "turn", "source", "type", "level", "api", "status"]);
    expect(j).toEqual(toJson(e));
    expect(j).toMatchObject({ level: "details", session: "s-test", agent: "main", turn: 3, source: "host", api: "readFile" });
  });
  test("hostEventMissingFieldIsRejected", () => {
    expect(() => bus().bus.publish(main(1), "api.call", { api: "x" })).toThrow(new EventError("api.call is missing field status"));
    expect(() => bus().bus.publish(main(1), "api.call", { api: "x", status: undefined })).toThrow("api.call is missing field status");
  });
  test("unknownHostTypeIsRejected", () => {
    for (const t of ["file.deleted", "toString", "__proto__"]) expect(() => bus().bus.publish(main(1), t as HostType, {})).toThrow(new EventError("unknown host event type " + t));
  });
  test("hostBodyCannotOverrideEnvelope", () =>
    expect(toJson(bus().bus.publish(main(1), "model.delta", { text: "a", session: "evil" }))["session"]).toBe("s-test"));
  test("guestEventsAllowOnlyAgentAndCustomTypes", () => {
    const b = bus().bus, ok = b.publishGuest(main(1), '{"type":"agent.note","text":"hi"}');
    expect([ok.source, ok.type]).toEqual(["guest", "agent.note"]);
    b.publishGuest(main(1), '{"type":"custom.x-y_z"}');
    for (const bad of ['{"type":"api.call","api":"x","status":"ok"}', '{"type":"agent."}', '{"text":"no type"}', '{"type":"permission.decided"}', "[1]", "not json", '{"type":7}', '{"type":"agent.a\\n"}'])
      expect(() => b.publishGuest(main(1), bad), bad).toThrow(EventError);
    expect(() => b.publishGuest(main(1), '{"type":7}')).toThrow("guest events must have type agent.* or custom.*, got none");
    expect(() => b.publishGuest(main(1), "[1]")).toThrow("event is not a JSON object: expected a JSON object");
  });
  test("guestCannotForgeEnvelope", () => {
    const j = toJson(bus().bus.publishGuest({ agent: "main", turn: 2 }, '{"type":"agent.x","source":"host","session":"other","turn":99,"id":"forged"}'));
    expect(j).toMatchObject({ source: "guest", session: "s-test", turn: 2 });
    expect(j["id"]).not.toBe("forged");
  });
  test("levelIsTheHosts", () => {
    const b = bus().bus, g = b.publishGuest(main(1), '{"type":"agent.note","level":"none","text":"look at me"}');
    expect(g.level).toBe("all");
    expect(toJson(g)["level"]).toBe("all");
    expect(g.body).toEqual({ text: "look at me" });
    expect(b.publishPlugin({ agent: "plugin-x", turn: 1 }, "x", '{"type":"plugin.x.ping","level":"none"}').level).toBe("all");
    expect(b.publish(main(1), "loop.code", { step: 1, lines: 2, level: "none" }).level).toBe("steps");
  });
  test("guestEventSizeLimit", () => {
    const b = bus().bus, big = (n: number, c = "x"): string => `{"type":"agent.big","t":"${c.repeat(n)}"}`;
    expect(() => b.publishGuest(main(1), big(MAX_GUEST_EVENT_BYTES))).toThrow(`event is ${MAX_GUEST_EVENT_BYTES + 27} bytes; the limit is 65536`);
    expect(() => b.publishGuest(main(1), big(MAX_GUEST_EVENT_BYTES / 2, "é")), "bytes, not characters").toThrow("the limit is 65536");
    b.publishGuest(main(1), big(MAX_GUEST_EVENT_BYTES - 40));
  });
  test("subscribersSeeTheSameOrderAcrossThreads", async () => {
    const b = new EventBus("s-test"), one: string[] = [], two: string[] = [];
    b.subscribe(e => one.push(e.id));
    b.subscribe(e => two.push(e.id));
    await Promise.all(Array.from({ length: 8 }, async (_, t) => {
      for (let i = 0; i < 200; i++) { b.publish(main(t), "model.delta", { text: "t" }); if (i % 20 === 0) await Bun.sleep(0); }
    }));
    expect(one.length).toBe(1600);
    expect(two).toEqual(one);
    expect([...one].sort(), "ids are time-ordered in publish order").toEqual(one);
  });
  test("aPluginEmitsOnlyItsOwnTypesWithTheHostsEnvelope", () => {
    const b = new EventBus("s-1"), seen: Event[] = [], o = { agent: "plugin-changes", turn: 3 };
    b.subscribe(e => seen.push(e));
    const e = b.publishPlugin(o, "changes", '{"type": "plugin.changes.count", "agent": "main", "session": "other", "id": "x", "source": "host", "n": 2}');
    expect(e).toMatchObject({ agent: "plugin-changes", session: "s-1", source: "guest", turn: 3, body: { n: 2 } });
    expect(e.id).not.toBe("x");
    expect(Object.keys(e.body)).toEqual(["n"]);
    for (const bad of ['{"type": "agent.x"}', '{"type": "permission.decided"}', '{"type": "process.started"}', '{"type": "plugin.other.x"}', '{"type": "plugin.changes."}', '{"type": "plugin.changes"}', "{}", "[]",
      `{"type": "plugin.changes.big", "x": "${"a".repeat(MAX_GUEST_EVENT_BYTES)}"}`]) expect(() => b.publishPlugin(o, "changes", bad), bad.slice(0, 60)).toThrow(EventError);
    expect(() => pluginEvent("changes", '{"type":"agent.x"}')).toThrow("a plugin's events must have type plugin.changes.*, got agent.x");
    expect(seen.length).toBe(1);
    expect(isPluginType("changes", "plugin.changes.a.b")).toBe(true);
    expect(isPluginType("Bad", "plugin.Bad.a")).toBe(false);
  });
  test("a clock that goes back doesn't put ids out of order", () => {
    let at = SimClock.START_MILLIS;
    const b = new EventBus("s", { millis: () => at }), first = b.publish(main(1), "dictation.started", {});
    at -= 5000;
    const second = b.publish(main(1), "dictation.started", {});
    expect(second.id > first.id).toBe(true);
    expect(second.ts).toBe("2025-12-31T23:59:55Z");
  });
  test("the body is the event's own, with whole doubles written as Java wrote them", () => {
    const { bus: b } = bus(), body: Fields = { provider: "p", model: "m", stopReason: "stop", costUsd: 0, tokens: 3, 1: "one", gone: undefined };
    const e = b.publish(main(1), "model.completed", body);
    body["provider"] = "changed";
    expect(toLine(e)).toEndWith('"level":"none","1":"one","provider":"p","model":"m","stopReason":"stop","costUsd":0.0,"tokens":3}');
    expect(toLine(e)).toStartWith('{"id":');
    const g = b.publishGuest(main(1), '{"type":"agent.x","__proto__":{"agent":"main"}}');
    expect(toLine(g)).toEndWith('"__proto__":{"agent":"main"}}');
  });
});

describe("EventContractTest", () => {
  const types = Object.keys(HOST_TYPES) as HostType[];
  test("theSchemaHasEveryRegisteredTypeAndNoOther", () => expect([...types].sort() as string[]).toEqual(contract.hostTypes.sort()));
  test("requiredFieldsAreTheRegistrys", () => {
    for (const t of types) {
      const { required, properties } = contract.type(t), fields = Object.keys(properties);
      expect(required, t).toEqual([...HOST_TYPES[t]]);
      expect(fields, t + ": a required field has no type").toEqual(expect.arrayContaining(required));
      expect(fields.filter(f => (ENVELOPE as readonly string[]).includes(f)), t + ": a body field has an envelope name").toEqual([]);
    }
  });
  test("theEnvelopeIsTheBussAndCarriesALevel", () => {
    const env = (contract.doc["definitions"] as any).envelope;
    expect([...env.required].sort()).toEqual([...ENVELOPE].sort());
    expect(Object.keys(env.properties).sort()).toEqual([...ENVELOPE].sort());
    expect(env.properties.level.enum).toEqual([...LEVELS]);
    for (const t of types) expect(LEVELS).toContain(levelOf("main", t, {}));
  });
  test("publishedEventsFit", () => {
    const { bus: b, seen } = bus();
    const sample = (p: any): unknown => ({ integer: 1, number: 1.5, boolean: true, array: [], object: {}, null: null })[[p?.type ?? "string"].flat()[0] as string] ?? "x";
    for (const t of types) {
      const { required, properties } = contract.type(t);
      b.publish({ agent: "main", turn: 3 }, t, Object.fromEntries(required.map(r => [r, sample(properties[r])])));
    }
    b.publishGuest(main(1), '{"type":"agent.note","anything":[1,2]}');
    b.publishPlugin({ agent: "plugin-busy", turn: 1 }, "busy", '{"type":"plugin.busy.tick","n":1}');
    for (const e of seen) contract.requireEvent(e);
    expect(seen.length).toBe(types.length + 2);
  });
  test("eventsOutsideTheContractFail", () => {
    const ok = toJson(bus().bus.publish(main(1), "turn.started", { prompt: "hi" })), errors = (e: Fields): string => contract.errors(e).join("; ");
    expect(errors(ok)).toBe("");
    const without = (f: string): Fields => Object.fromEntries(Object.entries(ok).filter(([k]) => k !== f));
    expect(errors({ ...ok, surprise: 1 })).toContain('"surprise" is not allowed');
    expect(errors({ ...ok, prompt: 7 })).toContain('not "string"');
    expect(errors({ ...ok, type: "turn.paused" })).toContain("no type turn.paused");
    expect(errors(without("id"))).toContain('no "id"');
    expect(errors(without("level"))).toContain('no "level"');
    expect(errors({ ...ok, level: "loud" })).not.toBe("");
    expect(errors({ ...ok, source: "guest" })).toContain("source is guest");
    expect(["custom.x-y_z", "plugin.busy.a", "plugin.Bad.a"].map(t => contract.isGuestType(t))).toEqual([true, true, false]);
  });
  test("theSchemaCheckerKnowsItsKeywords", () => {
    const s = new JsonSchema({
      definitions: { n: { type: "integer", minimum: 1, maximum: 3 } }, type: "object", required: ["a"], additionalProperties: false,
      properties: {
        a: { $ref: "#/definitions/n" }, b: { enum: ["x", null] }, c: { const: true }, d: { type: "array", minItems: 1, items: { type: "string", minLength: 2, pattern: "^q" } },
        e: { anyOf: [{ type: "string" }, { type: "null" }] }, f: { oneOf: [{ type: "number" }, { type: "integer" }] }, g: { allOf: [{ type: "object" }, { required: ["h"] }] },
        i: { not: { type: "string" } }, j: { type: "object", patternProperties: { "^x-": { type: "integer" } }, additionalProperties: { type: "boolean" } },
      },
    });
    expect(s.errors("", { a: 2, b: null, c: true, d: ["qq"], e: null, g: { h: 1 }, i: 1, j: { "x-1": 3, y: false } })).toEqual([]);
    const all = s.errors("", { a: 4, b: "z", c: false, d: [], e: 1, f: 2, g: {}, i: "s", j: { "x-1": "a", y: 1 }, k: 0 }).join("; ");
    for (const want of ["$.a: 4 > 3", "$.b", "$.c", "$.d: fewer than 1", "$.e: fits none", "$.f: fits 2 of oneOf", '$.g: no "h"', "$.i: fits a schema it must not", "$.j.x-1", "$.j.y", '"k" is not allowed'])
      expect(all).toContain(want);
    expect(s.fits("", { a: 1, d: ["x"] }), "pattern").toBe(false);
    expect(s.fits("", { a: 1.5 }), "integer").toBe(false);
    expect(() => new JsonSchema({ uniqueItems: true }).errors("", [])).toThrow(RangeError);
    expect(() => s.errors("/definitions/none", {})).toThrow(RangeError);
  });
});
