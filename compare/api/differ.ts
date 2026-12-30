// Shows where the answers in OUT/java and OUT/bun differ. Ends with 1 when any do, or when there is nothing to compare.
import { join } from "node:path";

const read = async (name: string): Promise<any[]> => (await Bun.file(join(process.argv[2]!, name)).text()).trimEnd().split("\n").map(l => JSON.parse(l));
/** Without what is another each time: ids, times, how long something took, and commits, whose hashes have the time in them. */
const same = (s: string): string => s
  // The words of D-318 in a refusal.
  .replaceAll("; only the user can open it, and JHarness tells them how", "")
  // Half a surrogate pair is an escape in our answers, as they go through a pipe.
  .replace(/\\*u[dD][89a-fA-F][0-9a-fA-F]{2}|\p{Surrogate}/gu, "HALF")
  .replace(/\.jh-[0-9a-f]{16}\.tmp/g, ".jh-X.tmp")
  // Only the port's event says of a moved file where it came from, and whether its text changed too (spec 260).
  .replace(/^(! .* file\.changed \{.*),"movedFrom":"(?:[^"\\]|\\.)*"(?:,"edited":true)?\}$/, "$1}")
  // An undo that leaves a swapped file's text in no file says so.
  .replace(/ What [^\n"]*? had before is only in (its saved copy|their saved copies) until then\./g, "")
  // A search that failed after rg had printed something says so in a sentence, as what it printed may be a hidden file's.
  .replace(/rg failed: (?:\{.*?type\\*":\\*"summary\\*"\}|it couldn't look into everything)/g, "rg failed: COUNTS")
  // A name with a line break is on one line of a diff's head.
  .replace(/((?:---|\+\+\+) [ab]\/a)\\+nb\.txt/g, "$1 b.txt")
  // Java gives no reason for a folder that isn't empty.
  .replace(/DirectoryNotEmptyException: null|FileSystemException: [^"\\]*: Directory not empty/g, "not empty")
  // The made MCP servers have no client: a call that is allowed ends there, in each runtime's own words.
  .replace(/NullPointerException: Cannot invoke .*callTool.* is null|null is not an object \(evaluating 's\.client\.callTool'\)/g, "no client")
  .replace(/(\\*"modified\\*":\\*")[^"\\]*/g, "$1TIME").replace(/(\\*"durationMs\\*":)\d+/g, "$10").replace(/\[(\w+)( \(root-commit\))? [0-9a-f]{4,64}\]/g,
    "[$1$2 HASH]")
  .replace(/(human\\*":\\*"|nanos\\*":|secs\\*":)[\d.]+/g, "$1N").replace(/ event ok [0-9a-f]{22} null$/, " event ok ID null");
/**
 * An intended difference: a code edit writes new files before it removes old ones, so files are saved for undo in another order, which is the order in which
 * undo names them.
 */
const inAnyOrder = (all: string[]): string[] => {
  const out: string[] = [], saved: string[] = [], flush = (): void => { out.push(...saved.splice(0).sort()); };
  for (const l of all) {
    if (/^! \S+ \d+ \S+ checkpoint\.saved /.test(l)) { saved.push(l); continue; }
    flush();
    out.push(l.startsWith("undo ") ? l.replace(/[^\s,:]+(?:, [^\s,:]+)+(?=[.;])/g, names => names.split(", ").sort().join(", ")) : l);
  }
  flush();
  return out;
};
const [questions, java, own] = [await read("questions"), (await read("java")).map((a: string[]) => inAnyOrder(a.map(same))),
  (await read("bun")).map((a: string[]) => inAnyOrder(a.map(same)))], each = Number(process.argv[3] ?? 4);
if (own.length === 0 || java.length !== own.length || questions.length !== own.length) throw new Error(
  `${java.length} sessions from Java, ${own.length} from Bun, ${questions.length} questions`);
const near = (a = "(nothing)", b = "(nothing)"): string => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return JSON.stringify(a.slice(Math.max(0,
  i - 160), i + 240)); };
/**
 * An intended difference: when a rename fails and neither of its names can be written any more, the original has only the new file, and the port both, as it
 * removes the old one last.
 */
const oldNameLast = (a = "", b = ""): boolean => /these couldn't be put back: (Gadget\.fake, Widget\.fake|Widget\.fake, Gadget\.fake); /.test(b)
  && /these couldn't be put back: (Gadget|Widget)\.fake; /.test(a);
/**
 * An intended difference, from the same order of writing: when the edit fails at a new file, the port hasn't come to the renamed one yet, so there is no copy
 * of that, and undo has nothing to restore of it.
 */
const notComeTo = (a: string[], b: string[]): boolean => {
  const [x, y] = [a, b].map(all => all.filter(l => !/ checkpoint\.saved /.test(l)).map(l => l.startsWith("undo Undid") ? "undo" : l)) as [string[], string[]];
  return a.some(l => /^= .*couldn't write the edit \(refused: .*the files it touched were put back/.test(l)) && x.length === y.length && x.every((l, i) => l === y[i]);
};
let both = 0;
let expected = 0, unexpected = 0, calls = 0, differ = 0, refused = 0, changes = 0;
const kinds = new Map<string, number>();
/** An intended difference: the question about an edit whose old text is half an emoji shows no change in the original. */
const withoutDiff = (l: string): string => l.replace(/^(asked \S+ editFile write .*"diff":").*"\}$/, "$1\"}");
for (const [i, ours] of own.entries()) {
  const q = questions[i];
  let a = ours, b = java[i]!;
  if (q.calls.some((c: unknown[]) => c[0] === "editFile" && typeof c[2] === "string" && !c[2].isWellFormed())) [a, b] = [a.map(withoutDiff), b.map(withoutDiff)];
  calls += q.calls.length;
  refused += a.filter((l: string) => l.startsWith('= {"error"')).length;
  changes += a.filter((l: string) => /^! .* (file\.changed|folder\.deleted|code\.applied) /.test(l)).length;
  if (q.expect) {
    expected++;
    const wrong = [["java", b], ["bun", a]].flatMap(([side, lines]) => (lines as string[]).some(l => new RegExp(q.expect[side as string].replace(/[(){}[\]]/g,
      "\\$&")).test(l)) ? []
      : [`${side as string} doesn't say ${q.expect[side as string]}: ${JSON.stringify((lines as string[]).filter(l => l.startsWith("= "))).slice(0, 500)}`]);
    if (wrong.length > 0) {
      unexpected++;
      console.log(`? session ${i} (purpose): ${JSON.stringify(q.calls).slice(0, 200)}\n  ${wrong.join("\n  ")}`);
    }
    continue;
  }
  const at = a.findIndex((l: string, j: number) => l !== b[j]);
  if (at < 0 && a.length === b.length) continue;
  if (oldNameLast(a[at], b[at]) || notComeTo(a, b)) {
    both++;
    continue;
  }
  differ++;
  const line = at < 0 ? a.length : at, done = a.slice(0, line).filter((l: string) => l.startsWith("= ")).length, call = q.calls[done] ?? ["the end"],
    n = kinds.get(call[0]) ?? 0;
  kinds.set(call[0], n + 1);
  if (n < each) console.log(
    `? session ${i} (${q.kind}), call ${done}: ${JSON.stringify(call).slice(0, 400)}\n  java ${near(b[line], a[line])}\n  bun  ${near(a[line], b[line])}`);
}
if (kinds.size > 0) console.log([...kinds].map(([name, n]) => `${name} ${n}`).join(", "));
const alike = own.length - expected, onPurpose = expected > 0 ? `; ${expected - unexpected} of ${expected} in which both must differ do, as expected` : "";
console.log(`${calls} calls (${refused} end in an error, ${changes} changes of files); ${alike - differ - both} of ${alike} sessions are the same${both === 0 ? "" : `, ${both} but for an old name that goes last`}${onPurpose}`);
process.exit(differ + unexpected === 0 ? 0 : 1);
