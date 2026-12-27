// The sandbox section: limit values per profile (main, subagent, plugin: spec 128), D-003. A value can be changed but not
// removed; what is fixed is rejected if named. The names are the original's, so that settings files stay valid.
import { fail, section } from "./check.ts";
import { asText, isNumber, isObject, isText, type Node } from "./jsonread.ts";
import * as Units from "./units.ts";

const KEYS = {
  "engine.MaxIsolateMemory": "size", "engine.MemoryProtection": "protection", "sandbox.MaxHeapMemory": "size", "sandbox.MaxCPUTime": "duration",
  "sandbox.MaxASTDepth": "count", "sandbox.MaxOutputStreamSize": "size", "sandbox.MaxErrorStreamSize": "size", "wallClock": "duration",
  "watchdog.engineCloseAfter": "duration", "watchdog.failAfter": "duration",
} as const;
/** An idle engine alone has about 50 MB. The engine refuses less too, but can't name the setting. */
const LEAST_MEMORY = 64 << 20;
export type Limit = keyof typeof KEYS;
type Values = Record<Limit, string>;
const FIXED = new Map([["sandboxPolicy", "UNTRUSTED"], ["hostAccess", "UNTRUSTED"], ["engine.SpawnIsolate", "true"], ["engine.IsolateMode", "internal"], ["sandbox.MaxThreads", "1"]]);
const EXPECTED = {
  size: "a size above zero such as 256KB or 512MB", duration: "a duration above zero such as 500ms, 30s or 15m", count: "a whole number above zero", protection: "off, auto or on",
};
const CANONICAL: Record<keyof typeof EXPECTED, (v: string) => string | null> = {
  size: Units.size, duration: Units.duration,
  count: v => /^[0-9]{1,9}$/.test(Units.trim(v)) && Number(Units.trim(v)) > 0 ? String(Number(Units.trim(v))) : null,
  protection: v => ["off", "auto", "on"].includes(Units.trim(v)) ? Units.trim(v) : null,
};

const MAIN: Values = {
  "engine.MaxIsolateMemory": "512MB", "engine.MemoryProtection": "off", "sandbox.MaxHeapMemory": "256MB", "sandbox.MaxCPUTime": "30s", "sandbox.MaxASTDepth": "100",
  "sandbox.MaxOutputStreamSize": "256KB", "sandbox.MaxErrorStreamSize": "256KB", "wallClock": "15m", "watchdog.engineCloseAfter": "10s", "watchdog.failAfter": "30s",
};
export type ProfileName = "main" | "subagent" | "plugin";
const DEFAULTS: Record<ProfileName, Values> = {
  main: MAIN,
  subagent: { ...MAIN, "engine.MaxIsolateMemory": "256MB", "sandbox.MaxHeapMemory": "128MB" },
  // Spec 128 (D-167): plugins run often and briefly; smaller limits, which the user can change but not remove.
  plugin: { ...MAIN, "engine.MaxIsolateMemory": "128MB", "sandbox.MaxHeapMemory": "64MB", "sandbox.MaxCPUTime": "2s", "wallClock": "60s" },
};

export class Profile {
  /** The values as written in settings, in their canonical form. */
  readonly values: Readonly<Values>;
  constructor(readonly name: string, values: Values) { this.values = values; }
  bytes(key: Limit): number { return Number(Units.bytes(this.values[key])); }
  millis(key: Limit): number { return Units.millis(this.values[key]); }
  /** A copy with some values replaced, checked like settings; for tests and probes. */
  with(changes: Readonly<Record<string, string>>): Profile {
    const v = { ...this.values };
    for (const [key, value] of Object.entries(changes)) put(v, this.name, key, value, "override");
    return checked(this.name, v);
  }
}
export type SandboxSettings = Readonly<Record<ProfileName, Profile>>;

export function parse(n: Node | undefined, source: string): SandboxSettings {
  const raw = structuredClone(DEFAULTS);
  for (const [profile, values] of section(n, source, "sandbox") ?? []) {
    if (!Object.hasOwn(raw, profile)) fail(`${source}: unknown sandbox profile "${profile}" (expected main, subagent or plugin)`);
    if (!isObject(values)) fail(`${source}: sandbox.${profile} must be an object`);
    for (const [key, v] of values) {
      if (!isText(v) && !isNumber(v)) fail(`${source}: sandbox.${profile}.${key} must be a string or number`);
      put(raw[profile as ProfileName], profile, key, asText(v), source);
    }
  }
  return { main: checked("main", raw.main), subagent: checked("subagent", raw.subagent), plugin: checked("plugin", raw.plugin) };
}

function put(into: Values, profile: string, key: string, value: string, source: string): void {
  const where = `${source}: sandbox.${profile}.${key}`, fixed = FIXED.get(key);
  if (fixed !== undefined) fail(`${where} is fixed at ${fixed} and cannot be changed`);
  if (!Object.hasOwn(KEYS, key)) fail(`${where} is not a known setting (known: ${Object.keys(KEYS).join(", ")})`);
  const kind = KEYS[key as Limit];
  const v = CANONICAL[kind](value) ?? fail(`${where}=${value}: expected ${EXPECTED[kind]}`);
  if (key === "engine.MaxIsolateMemory" && Units.bytes(v) < LEAST_MEMORY) fail(`${where}=${v}: the smallest that agent code can run with is 64MB`);
  into[key as Limit] = v;
}
function checked(profile: string, v: Values): Profile {
  const heap = v["sandbox.MaxHeapMemory"], isolate = v["engine.MaxIsolateMemory"];
  if (Units.bytes(heap) >= Units.bytes(isolate)) fail(`sandbox.${profile}: sandbox.MaxHeapMemory (${heap}) must be below engine.MaxIsolateMemory (${isolate})`);
  return new Profile(profile, v);
}
