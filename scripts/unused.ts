#!/usr/bin/env bun
// Exports that nothing uses, neither another file nor their own, and those of src that only tests and comparisons use. The second may stay when the list
// below says why.
import { dirname, join, normalize } from "node:path";
import { modules, type Module } from "./modules.ts";

/** What `bun lint` takes of its plugins. */
const ELSEWHERE: readonly string[] = ["scripts/modules.ts default", "scripts/mutants.ts default", "test/support/pagereads.ts default"];
/** Exports of src that only the tests use, by "FILE NAME", under the reason why each stays. */
const FOR_TESTS: Readonly<Record<string, readonly string[]>> = {
  "puts a stand-in in the place of something of this system's, or takes it away": [
    "src/events/files.ts diskForTests", "src/events/memorylimit.ts memoryLimitForTests", "src/events/realpath.ts forTests", "src/events/safefs.ts watchOpens",
    "src/llm/contextprobe.ts forgetReported", "src/process/clonefolder.ts otherDiskForTests", "src/process/childsandbox.ts bubblewrapForTests", "src/process/childsandbox.ts newProcForTests",
    "src/process/confined.ts confinedForTests", "src/process/hostpaths.ts userHomeForTests", "src/process/runner.ts listedForTests", "src/process/sharedproc.ts alsoAboveForTests"],
  "makes in one step what the program makes in several, or with more around it": [
    "src/config/modelprofiles.ts profileOf", "src/config/settings.ts defaults", "src/config/settings.ts parse", "src/process/hiding.ts deniedInWorkspace", "src/process/policy.ts policy",
    "src/process/tooldefinition.ts parse", "src/process/tooldefinitions.ts defaults", "src/agent/mentions.ts find", "src/cli/highlighter.ts tokens"],
  "reads back what the program wrote or gave": [
    "src/cli/output.ts Kept", "src/events/pieces.ts words", "src/events/sessionlog.ts read", "src/mcp/mcpclient.ts texts", "src/process/runner.ts stillRuns", "src/security/userfiles.ts mode"],
  "states a rule or a list that the tests hold the rest to": [
    "src/config/theme.ts SYNTAX_CONTRAST", "src/process/gitrequest.ts operations", "src/process/reviewbudget.ts expectedMs"],
  "is a gate that answers without a user": ["src/security/permissions.ts allowAll", "src/security/permissions.ts defaultGate"],
  "is a part of 0.0.6 that compare/ asks both sides for": ["src/agent/agentdefinition.ts describe", "src/net/gitremote.ts text", "src/process/gitwords.ts sides"],
  "makes a recording that --replay plays": ["src/llm/replay.ts RecordingProvider"],
};

/** What is wrong, one line each: an export nobody uses, one that only tests use and that has no reason, and a reason that nothing needs any more. */
export function unused(files: ReadonlyMap<string, Module>, reasons: Readonly<Record<string, readonly string[]>>): string[] {
  /** Of each export "FILE NAME": whether a file of src uses it, not only a test. */
  const used = new Map<string, boolean>(), src = (f: string): boolean => f.startsWith("src/");
  const use = (by: string, file: string, name: string, seen: ReadonlySet<string> = new Set()): void => {
    const m = files.get(file), key = `${file} ${name}`;
    if (m === undefined || seen.has(key)) return;
    const on = new Set([...seen, key]);
    for (const e of m.exports) if (name === "*" || e.name === name) used.set(`${file} ${e.name}`, used.get(`${file} ${e.name}`) === true || src(by));
    for (const p of m.passes) {
      const to = normalize(join(dirname(file), p.from));
      if (p.as !== "*" && (name === "*" || p.as === name)) { used.set(`${file} ${p.as}`, used.get(`${file} ${p.as}`) === true || src(by)); use(by, to, p.name, on); }
      else if (p.as === "*" && name !== "default" && !m.exports.some(e => e.name === name)) use(by, to, name, on);
    }
  };
  for (const [f, m] of files) for (const i of m.imports) if (i.from.startsWith(".")) {
    const to = normalize(join(dirname(f), i.from));
    if (to !== f) for (const n of i.names) use(f, to, n);
  }
  for (const [f, m] of files) for (const e of m.exports) if (e.own) used.set(`${f} ${e.name}`, src(f));
  const out: string[] = [], listed = Object.values(reasons).flat(), needed = new Set<string>();
  for (const [f, m] of files) for (const { name, line } of [...m.exports, ...m.passes.filter(p => p.as !== "*").map(p => ({ name: p.as, line: 1 }))]) {
    const key = `${f} ${name}`, by = used.get(key);
    if (by === undefined) out.push(`${f}:${line} ${name}: nothing uses it`);
    else if (!by && src(f)) {
      if (listed.includes(key)) needed.add(key);
      else out.push(`${f}:${line} ${name}: only tests use it, and FOR_TESTS doesn't say why`);
    }
  }
  return [...out, ...listed.filter(k => !needed.has(k)).map(k => `FOR_TESTS: ${k} needs no reason any more`)];
}

if (import.meta.main) {
  const files = modules(join(import.meta.dir, ".."), ["src", "test", "compare", "scripts"]), wrong = unused(files, FOR_TESTS).filter(w => !ELSEWHERE.includes(w.replace(/:\d+ (\S+): .*/, " $1")));
  for (const w of wrong) console.log(w);
  console.log(wrong.length === 0 ? `Every export of ${files.size} files is used.` : `${wrong.length} exports to look at.`);
  process.exit(wrong.length === 0 ? 0 : 1);
}
