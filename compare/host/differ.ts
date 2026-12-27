// Shows where the answers in OUT/java and OUT/bun differ. Ends with 1 when any do, or when there is nothing to compare.
import { join } from "node:path";

const read = async (name: string): Promise<any[]> => (await Bun.file(join(process.argv[2]!, name)).text()).trimEnd().split("\n").map(l => JSON.parse(l));
const [questions, java, own] = [await read("questions"), await read("java"), await read("bun")], each = Number(process.argv[3] ?? 3);
if (own.length === 0 || java.length !== own.length || questions.length !== own.length) throw new Error(`${java.length} answers from Java, ${own.length} from Bun, ${questions.length} questions`);
/** What differs on purpose: Java gives no reason for a folder that isn't empty, and an undo that leaves a file's text in no file says so. */
const same = (a: string): string => a.replace(/( |, |(?<=\[))What [^\n]*? had before is only in (its saved copy|their saved copies) until then\./g, "").replaceAll("[, ", "[").replace(/^removeFolder E: (null|[^\n/]*: Directory not empty)$/gm, "removeFolder E: not empty");
for (const a of [...java, ...own]) a.a = same(a.a);
/** An intended difference: an undo that can't see into a folder does nothing, where the original takes its files for changed, or forced for gone. */
const unseen = (a: string, b: string): boolean => {
  const [own, theirs] = [a.split("\n"), b.split("\n")], at = own.findIndex((l, i) => l !== theirs[i]);
  return own[at]?.startsWith("restore E: Nothing was undone: d/") ?? false;
};
const all = own.flatMap((a, i) => a.a === java[i].a ? [] : [i]), differ = all.filter(i => !unseen(own[i].a, java[i].a));
/** The part that differs, with some of what is around it. */
const near = (a: string, b: string): string => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return JSON.stringify(a.slice(Math.max(0, i - 200), i + 160)); };
for (const [kind, all] of Map.groupBy(differ, i => questions[i].kind as string)) for (const [n, i] of all.slice(0, each).entries())
  console.log(`${n === 0 ? `${kind}: ${all.length} differ\n` : ""}? ${JSON.stringify(questions[i]).slice(0, 900)}\n  java ${near(java[i].a, own[i].a)}\n  bun  ${near(own[i].a, java[i].a)}`);
const counts = Map.groupBy(questions, q => q.kind as string), refused = own.filter(a => a.a.startsWith("E: ")).length;
console.log([...counts].map(([kind, q]) => `${kind} ${q.length}`).join(", ") + `; ${refused} end in a refusal`);
console.log(`${own.length - all.length} of ${own.length} answers are the same${all.length === differ.length ? "" : `, ${all.length - differ.length} but for an undo in a folder that can't be read`}`);
process.exit(differ.length === 0 ? 0 : 1);
