// docs/testing/threat-model.md against the tests: every threat names a test that proves its mitigation, or says that it is a gap with a follow-up, and what it
// names is there: a test (`Class#method`), a case of the security suites (`INJ-01`) or a file, with a text it must still hold
// (`scripts/install.sh#SHA256SUMS`).
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, normalize } from "node:path";

const ROOT = join(import.meta.dir, ".."), text = (f: string): string => readFileSync(join(ROOT, f), "utf8"), doc = text("docs/testing/threat-model.md");
const tests = new Map<string, Set<string>>();
for (const f of readdirSync(import.meta.dir, { recursive: true }) as string[]) {
  if (!f.endsWith(".test.ts")) continue;
  const parts = text("test/" + f).split(/^\s*describe(?:\.\w+(?:\([^)]*\))?)?\("([A-Z]\w*Test)\b/m);
  for (let i = 1; i < parts.length; i += 2) {
    const names = tests.get(parts[i]!) ?? new Set();
    for (const [, name] of parts[i + 1]!.matchAll(/\btest(?:\.\w+(?:\((?:[^()]|\([^()]*\))*\))?)*\(\s*"(\w+)/g)) names.add(name!);
    tests.set(parts[i]!, names);
  }
}
const CASE = /\b(?:INJ|REPO|ESC|RUN)-\d\d\b/g, cases = new Set((text("test/security/suite.test.ts") + text("test/engine/escape.py")).match(CASE)),
  GAP = /\bGap (F-\d\d)\b/g;

interface Row { readonly line: number; readonly cells: readonly string[] }
/** The rows of the table under a heading. */
function table(heading: string): Row[] {
  const lines = doc.split("\n"), from = lines.indexOf("## " + heading), end = lines.findIndex((l, i) => i > from && l.startsWith("## "));
  const rows = lines.flatMap((l, i) => i > from && i < end && l.startsWith("|")
    ? [{ line: i + 1, cells: l.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim()) }] : []).slice(2);
  if (from < 0 || rows.length === 0) throw new Error("no table under ## " + heading);
  return rows;
}
const id = (r: Row): string => r.cells[0]!, last = (r: Row): string => r.cells.at(-1)!, refs = (cell: string): string[] =>
  [...cell.matchAll(/`([^`]+)`/g)].map(m => m[1]!), gaps = (cell: string): string[] => [...cell.matchAll(GAP)].map(m => m[1]!);
/** Why a reference leads nowhere, or null. */
function problem(ref: string): string | null {
  if (/^(INJ|REPO|ESC|RUN)-\d\d$/.test(ref)) return cases.has(ref) ? null : "no security suite case " + ref;
  const m = /^([A-Z]\w*)#([a-z]\w*)$/.exec(ref);
  if (m) return !tests.has(m[1]!) ? "no test class " + m[1] : tests.get(m[1]!)!.has(m[2]!) ? null : "no test " + ref;
  if (!ref.includes("/")) return "not a test reference (Class#method, a suite case or a repository path): " + ref;
  const [path = "", ...rest] = ref.split("#"), held = rest.join("#");
  if (path.includes("..") || normalize(path) !== path || !existsSync(join(ROOT, path)) || !statSync(join(ROOT, path)).isFile()) return "no file " + path;
  return rest.length === 0 || text(path).includes(held) ? null : `${path} no longer holds "${held}"`;
}
/** Follow-ups run in order; an open one is named by a threat as its gap, and a fixed one stays listed, named by none. */
function followUps(rows: readonly Row[], threats: string): string[] {
  const named = new Set(gaps(threats));
  return rows.flatMap((r, i) => {
    const wanted = `F-${String(i + 1).padStart(2, "0")}`, fixed = last(r).startsWith("Fixed:");
    return [...id(r) === wanted ? [] : [`${id(r)} where ${wanted} comes next`], ...fixed === named.has(id(r))
      ? [fixed ? id(r) + " is fixed, but a threat still names it as a gap" : id(r) + " is named by no threat"] : []];
  });
}

describe("ThreatModelTest", () => {
  const threats = table("Threats"), known = (heading: string): Set<string> => { const all = table(heading).map(id);
    expect(new Set(all).size, "no id twice under " + heading).toBe(all.length); return new Set(all); };
  test("everyThreatNamesTestsThatExistOrIsMarkedAGap", () => {
    const listed = known("Gaps and follow-ups");
    expect(threats.length).toBeGreaterThanOrEqual(40);
    expect(threats.flatMap(r => {
      const all = refs(last(r)), open = gaps(last(r));
      return [...open.filter(f => !listed.has(f)).map(f => f + " is not under Gaps and follow-ups"), ...all.length + open.length === 0
        ? ['names no test and isn\'t marked "Gap F-NN"'] : [], ...all.map(problem).filter(p => p !== null)]
        .map(p => `${id(r)} (line ${r.line}): ${p}`);
    })).toEqual([]);
  });
  test("idsRunInOrderAndNameKnownBoundariesAndAttackers", () => {
    const boundaries = known("Trust boundaries"), attackers = known("Attackers");
    for (const [i, r] of threats.entries()) {
      expect(r.cells, `line ${r.line}: ID, boundary, attacker, threat, mitigation, tests`).toHaveLength(6);
      expect(id(r)).toBe(`T-${String(i + 1).padStart(2, "0")}`);
      expect(boundaries, id(r)).toContain(r.cells[1]!);
      for (const a of r.cells[2]!.split(",")) expect(attackers, id(r)).toContain(a.trim());
    }
    expect(followUps(table("Gaps and follow-ups"), threats.map(last).join())).toEqual([]);
  });
  test("fixedFollowUpsNeedNoThreatAndOpenOnesDo", () => {
    const [a, b, c] = [["F-01", "a gap", "a spec"], ["F-02", "a gap", "Fixed: spec 9"], ["F-04", "a gap", "a spec"]].map((cells, line): Row =>
      ({ line, cells })) as unknown as [Row, Row, Row];
    expect(followUps([a, b], "`X#y`, Gap F-01")).toEqual([]);
    expect(followUps([a, b], "`X#y`")).toEqual(["F-01 is named by no threat"]);
    expect(followUps([a, b], "Gap F-01, Gap F-02")).toEqual(["F-02 is fixed, but a threat still names it as a gap"]);
    expect(followUps([a, b, c], "Gap F-01 Gap F-04")).toEqual(["F-04 where F-03 comes next"]);
  });
  test("everySecuritySuiteCaseIsInTheModel", () => {
    const named = new Set(threats.flatMap(r => refs(last(r))));
    expect(cases.size).toBeGreaterThanOrEqual(48);
    expect([...cases].filter(c => !named.has(c)), "add each case to the threat it proves").toEqual([]);
  });
  test("theSecurityDocsLinkIt", () => { for (const f of ["SECURITY.md", "docs/testing/security-suites.md"]) expect(text(f), f).toContain("threat-model.md"); });
  test("theCheckCatchesReferencesThatRotted", () => {
    for (const [ref, says] of [["NoSuchTest#anything", "no test class NoSuchTest"], ["ArchitectureTest#noSuchMethod", "no test ArchitectureTest#noSuchMethod"],
      ["INJ-99", "no security suite case INJ-99"],
      ["scripts/no-such-check.sh", "no file scripts/no-such-check.sh"], ["../outside.txt", "no file ../outside.txt"], ["scripts", "not a test reference"],
        ["test/cli", "no file test/cli"],
      ["scripts/install.sh#a line it never had", 'scripts/install.sh no longer holds "a line it never had"'],
        ["SandboxPolicy.UNTRUSTED", "not a test reference"]] as const) expect(problem(ref), ref).toStartWith(says);
    for (const good of ["ArchitectureTest#theIsolateClassesUseNoProcessNetworkOrMcpCode", "INJ-01", "scripts/install.sh#SHA256SUMS",
      "ThreatModelTest#theCheckCatchesReferencesThatRotted"]) expect(problem(good), good).toBeNull();
  });
});
