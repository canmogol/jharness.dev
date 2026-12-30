// Shows where the answers in OUT/java and OUT/bun differ. Ends with 1 when any do, or when there is nothing to compare.
import { join } from "node:path";

/** What differs on purpose (product/differences.md), in one form. */
const same = (a: string): string => a
  // Only the port keeps a project's globs apart (D-309).
  .replace(/,"projectDeny":\[(?:"(?:[^"\\]|\\.)*",?)*\]/g, "")
  // Only the port lets old results go (D-314).
  .replace(/"letGoAt":[\d.]+,/g, "").replace(/(is not a known setting \(known: [^)]*compactAt, )letGoAt, /g, "$1")
  // Only the port has /diffs (spec 260).
  .replace(/"diffs":"show",/g, "").replace(/(is not a known setting \(known: events, thinking, )diffs, /g, "$1")
  // Java's words for bytes that aren't UTF-8, and how many of them.
  .replace(/Input length = \d/g, "it isn't valid UTF-8")
  // A glob whose class doesn't end: the original shows what Java says of the regular expression it made of it.
  .replace(/(is not a glob: )(Unclosed character class near index|[A-Z][^]* near index \d+\\a\^)[^]*$/, "$1its class doesn't end")
  // The original lists a profile's settings in another order in each run.
  .replace(/^(no: [^]*models\.[^]*is not a known setting \(known: )([a-zA-Z, ]+)\)$/, (_, start: string, list: string) => `${start}${list.split(", ").sort().join(", ")})`);
const lines = async (name: string): Promise<string[]> => (await Bun.file(join(process.argv[2]!, name)).text()).split("\n").slice(0, -1);
const [what, java, own] = [await lines("what"), (await lines("java")).map(same), (await lines("bun")).map(same)];
if (own.length === 0 || java.length !== own.length || what.length !== own.length) throw new Error(`${java.length} answers from Java, ${own.length} from Bun, ${what.length} questions`);
const differ = own.flatMap((a, i) => a === java[i] ? [] : [i]), each = Number(process.argv[3] ?? 3);
/** The part that differs, with some of what is around it. */
const near = (a: string, b: string): string => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return `${i > 60 ? "…" : ""}${a.slice(Math.max(0, i - 60), i + 160)}`; };
const kinds = Map.groupBy(differ, i => { const q = JSON.parse(what[i]!); return String(q.what ?? q.kind); });
for (const [kind, all] of kinds) for (const [n, i] of all.slice(0, each).entries()) console.log(`${n === 0 ? `${kind}: ${all.length} differ\n` : ""}? ${what[i]!.slice(0, 400)}\n  java ${near(java[i]!, own[i]!)}\n  bun  ${near(own[i]!, java[i]!)}`);
console.log(`${own.length - differ.length} of ${own.length} answers are the same`);
process.exit(differ.length === 0 ? 0 : 1);
