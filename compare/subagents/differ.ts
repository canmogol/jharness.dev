// Shows where the answers in OUT/java and OUT/bun differ. Ends with 1 when any do, or when there is nothing to compare.
import { join } from "node:path";

const read = async (name: string): Promise<any[]> => (await Bun.file(join(process.argv[2]!, name)).text()).trimEnd().split("\n").map(l => JSON.parse(l));
const each = Number(process.argv[3] ?? 3);
/**
 * Without what is another each time: ids, times and how long something took, in events and in texts that hold their JSON. The turn of an event that comes after
 * a held question is the call's own here, and the latest one there.
 */
const same = (s: string): string => tail(s
  // The api method that only the port has (D-314).
  .replace(/ {2}\/\*\* An old result of yours[^;]*;(?:\\+n|\n)/g, "").replace(/\\*"?\boldResult\b\\*"?(?:, ?|\+)/g, "")
  .replace(/(\\*"(?:durationMs|idleMs|contextTokens)\\*":)\d+/g, "$10").replace(/(\\*"ts\\*":\\*")[^"\\]*/g,
  "$1TIME").replace(/(\\*"id\\*":\\*")[0-9a-f]{22}/g, "$1ID")
  .replace(/^(events of (?!main:)\S+: )\d+ /, "$1")
  .replace(/s-\d{4}-\d\d-\d\dT\d{6}Z-[0-9a-f]{4}/g, "SESSION").replace(/\bok [0-9a-f]{22}\b/g, "ok ID")
  // The end of an id, where the cut fell.
  .replace(/(characters cut\]\\*n?\n?)[0-9a-f]{1,21}\b/g, "$1ID"));
/** Of a result that was cut only its end: it may have times in it, and how long they were moves the cut. */
const tail = (s: string): string => /\[\d+ characters cut\]/.test(s) ? s.slice(0, s.search(/\[\d+ characters cut\]/)) + s.slice(-1200) : s;
/** Events of other parts, which their own comparisons look at. */
const other = (l: string): boolean => /^events of \S+: \d+ (sandbox|session|model|checkpoints?|tools|hooks|instructions|network|git)\./.test(l);
/** A question's call whose agent was stopped meanwhile: denied there, broken off here, as product/differences.md says. */
function ended(all: string[]): string[] {
  let after = false;
  return all.filter(l => {
    // A plugin whose run was ended didn't fail, here.
    if (/ plugins\.failed .*"error":"interrupted"\}$| plugins\.toggled .* in a row: interrupted"\}$/.test(l)) return false;
    if (/^events of \S+: \d+ subagent\.wait_ended \{"outcome":"stopped"\}$/.test(l)) return after = true;
    if (after && /^events of \S+: \d+ (permission\.decided .*no one answered while|api\.call .*("denied"|"interrupted"))/.test(l)) return false;
    after = false;
    return true;
  });
}
/** What the user did with a plugin, after the rest: there its thread may run what was asked before the event says who asked. */
const byUser = (l: string): boolean => / plugins\.(action|toggled) .*"by":"terminal"/.test(l), apart = (all: string[]): string[] =>
  [...all.filter(l => !byUser(l)), ...all.filter(byUser)];
const [questions, java, own] = [await read("questions"), ...(await Promise.all(["java",
  "bun"].map(read))).map(all => all.map((a: string[]) => apart(ended(a.filter(l => !other(l)))).map(same)))] as [any[], string[][], string[][]];
if (own.length === 0 || java.length !== own.length) throw new Error(`${java.length} sessions from Java, ${own.length} from Bun`);
const near = (a = "(nothing)", b = "(nothing)"): string => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return JSON.stringify(a.slice(Math.max(0,
  i - 200), i + 300)); };
let differ = 0;
const lines = own.flat(), count = (r: RegExp): number => lines.filter(l => r.test(l)).length;
for (const [i, a] of own.entries()) {
  const b = java[i]!, at = a.findIndex((l, j) => l !== b[j]);
  if (at < 0 && a.length === b.length) continue;
  const line = at < 0 ? a.length : at, done = a.slice(0, line).filter(l => l.startsWith("= ")).length, { kind, steps } = questions[i];
  if (differ++ < each) console.log(`? session ${i} (${kind}), step ${done}: ${JSON.stringify(steps[done] ?? steps.at(-1)).slice(0, 300)}\n  java ${near(b[line], a[line])}\n  bun  ${near(a[line], b[line])}`);
}
console.log(`${own.length} sessions, ${count(/^= /)} steps, ${lines.length} lines; ${count(/subagent\.started/)} subagents started, ${count(/subagent\.waiting/)} questions held, ` +
  `${count(/subagent\.delivered/)} deliveries, ${count(/plugins\.ran/)} plugin runs, ${count(/plugins\.failed/)} of them failed, ${count(/"allowed":false/)} calls refused; ${own.length - differ} sessions are the same`);
process.exit(differ === 0 ? 0 : 1);
