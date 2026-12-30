// Shows where the answers in OUT/java and OUT/bun differ, each at its first different part. Ends with 1 when any do, or when there is
// nothing to compare.
import { join } from "node:path";

// A commit has the time it was made in its hash, and rg's summary says how long it took; as a failed search's words, ours has a sentence instead. The stand-in of a policy without a session is in a folder with a random name on each side.
const lines = async (name: string): Promise<string[]> =>
  (await Bun.file(join(process.argv[2]!, name)).text()).replace(/\/tmp\/jharness-empty-\w+/g, "/tmp/jharness-empty-X").replace(/\/tree\/(one|two)\//g,
    "/tree/X/").replace(/\[([\w ]+?)( \(root-commit\))? [0-9a-f]{4,64}\]/g, "[$1$2 HASH]").replace(/The commit was made: [0-9a-f]{12}/g, "The commit was made: HASH").replace(
    /ran out of time \(\d+ ms\)/g, "ran out of time (N ms)").replace(/(human\\+":\\+"|nanos\\+":)[\d.]+/g, "$1N")
    .replace(/rg failed: \{\\"data.*?\\"type\\":\\"summary\\"\}/g, "rg failed: it couldn't look into everything")
    // Here git's label stays before a line that is replaced, and a failed status, diff or show repeats the lines that name no hidden file (spec 255).
    .replace(/(git (?:status|diff|show) failed \(exit -?\d+\)): (?:[^"\\]|\\.)*/g, "$1")
    .replace(/(?:(?:remote|fatal|error|warning|hint): )+(?=\(a line about a file hidden)/g, "").split("\n").slice(0, -1);
const [what, java, own] = [await lines("what"), await lines("java"), await lines("bun")];
if (own.length === 0 || java.length !== own.length || what.length !== own.length) throw new Error(`${java.length} answers from Java, ${own.length} from Bun`);

/** Where two values first differ: the way there, and what each has. */
function first(a: unknown, b: unknown, at = ""): string | null {
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = first((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`);
      if (d !== null) return d;
    }
    return null;
  }
  return a === b ? null : `${at}\n  java ${JSON.stringify(a)}\n  bun  ${JSON.stringify(b)}`;
}
// Answers of pattern.ts, a letter for each text: M over f over -, where Java's may be a lower one.
const missed = Bun.file(join(process.argv[2]!, "misses.json")), misses = new Set<number>(await missed.exists() ? await missed.json() as number[] : []);
const isMiss = (i: number): boolean => misses.has(i) && java[i]!.length === own[i]!.length
  && [...java[i]!].every((c, j) => "\"-fM".indexOf(c) <= "\"-fM".indexOf(own[i]![j]!)) && java[i] !== own[i];
const known = own.filter((_, i) => isMiss(i)).length;
if (known > 0) console.log(`${known} where java.util.regex misses a match of a counted group that may be empty`);
const differ = own.flatMap((a, i) => { if (isMiss(i)) return []; const d = first(JSON.parse(java[i]!), JSON.parse(a)); return d === null ? []
  : [[i, d] as const]; });
for (const [i, d] of differ.slice(0, Number(process.argv[3] ?? 20))) console.log(`? ${what[i]}\n  at ${d}`);
console.log(`${own.length - differ.length - known} of ${own.length} answers are the same`);
process.exit(differ.length === 0 ? 0 : 1);
