// The page reads only fields that the contract of the event stream has for the type at hand (spec 168). A function that takes a whole event is only looked at for
// fields that no type has.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ENVELOPE } from "../../src/events/bus.ts";
import { events } from "../support/contracts.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { pageReads, type Read } from "../support/pagereads.ts";

afterEach(cleanUp);
const ROOT = join(import.meta.dir, "../..");
/** The fields of a type, or of a record that shares the stream; null for one that the contract doesn't have. */
function fieldsOf(type: string): string[] | null {
  if (events.hostTypes.includes(type)) return Object.keys(events.type(type).properties);
  const r = events.record(type) as { properties: object } | undefined;
  return r === undefined ? null : Object.keys(r.properties);
}
const ANY = new Set(events.hostTypes.flatMap(t => fieldsOf(t)!));
const wrong = (reads: readonly Read[]): string[] => reads.flatMap(({ types, field, line }) => {
  const unknown = types.filter(t => fieldsOf(t) === null).map(t => `${line}: ${t} isn't in the contract`);
  if ((ENVELOPE as readonly string[]).includes(field)) return unknown;
  if (types.length === 0) return ANY.has(field) ? [] : [`${line}: no type has ${field}`];
  return [...unknown, ...types.filter(t => fieldsOf(t)?.includes(field) === false).map(t => `${line}: ${t} has no ${field}`)];
});
/** What is wrong with a page that says this. */
function says(js: string): string[] {
  const root = temp();
  file(join(root, "app.js"), js);
  return wrong(pageReads(root, "app.js"));
}

describe("the page", () => {
  test("theViewerReadsOnlyFieldsTheContractDefines", () => {
    const reads = pageReads(ROOT, "assets/web/app.js");
    expect(reads.length).toBeGreaterThan(250);
    expect(new Set(reads.flatMap(r => r.types)).size).toBeGreaterThan(50);
    expect(wrong(reads)).toEqual([]);
  });
  test("theViewerCheckCatchesAWrongRead", () => {
    const page = (cases: string, after = ""): string => `function show(ev) {\n  switch (ev.type) {\n${cases}\n  }\n${after}}\n`;
    expect(says(page('case "turn.started": case "turn.completed": step(ev.prompt + ev.stopReason); break;'))).toEqual(["3: turn.completed has no prompt", "3: turn.started has no stopReason"]);
    expect(says(page('case "model.retry": { step("}", ev.waitMs, ev.agent); break; }\ncase "result": step(ev.exitCode, ev.waitMs);'))).toEqual(["4: result has no waitMs"]);
    expect(says(page('case "turn.begun": step(ev.agent);')), "a type that isn't there").toEqual(["3: turn.begun isn't in the contract"]);
    expect(says(page('default: step(ev.waitMs, ev.nowhere);', "return ev.nothing;\n")), "any type's outside of a case").toEqual(["3: no type has nowhere", "5: no type has nothing"]);
    expect(says(page('case "model.retry": step(ev.waitMs);\ncase "turn.started": step(ev.prompt);')), "a case that goes on into the next").toEqual(["4: model.retry has no prompt"]);
    expect(says(page('case "turn.started": const { prompt, waitMs: w } = ev; step(ev["stopReason"], "http://x", ev.steps); // ev.nowhere'))).toEqual(["3: turn.started has no waitMs",
      "3: turn.started has no stopReason", "3: turn.started has no steps"]);
  });
});
