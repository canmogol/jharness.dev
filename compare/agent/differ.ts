// Shows where the answers in OUT/java and OUT/bun differ. Ends with 1 when any do, or when there is nothing to compare.
import { join } from "node:path";

const read = async (name: string): Promise<any[]> => (await Bun.file(join(process.argv[2]!, name)).text()).trimEnd().split("\n").map(l => JSON.parse(l));
const [questions, java, own] = [await read("questions"), await read("java"), await read("bun")], each = Number(process.argv[3] ?? 3);
if (own.length === 0 || java.length !== own.length || questions.length !== own.length) throw new Error(`${java.length} answers from Java, ${own.length} from ` +
  `Bun, ${questions.length} questions`);
/** What differs on purpose (product/differences.md): Java's words for bytes that aren't UTF-8, whose deny list names a definition, and the api method of D-314. */
const same = (a: string): string => a.replace("  /** An old result of yours, by its note's number: the text as you read it then. Print a long one in parts. */\n  oldResult(number: number): string;\n", "").replace(/"?\boldResult\b"?(?:, ?|\+|\|| )/g, "").replace(/Input length = \d/g, "it isn't valid UTF-8")
  .replaceAll("; only the user can open it, in ~/.jharness/protected-files", "").replace(/is on the (?:deny list \((?:files\.deny(?: in ~\/\.jharness\/settings\.json)?|line \d+ of [^)]*)\)|built-in deny list), so it/g, "is on a deny list, so it");
for (const a of [...java, ...own]) a.a = same(a.a);
const differ = own.flatMap((a, i) => a.a === java[i].a ? [] : [i]);
/** The part that differs, with some of what is around it. */
const near = (a: string, b: string): string => { let i = 0; while (i < a.length && a[i] === b[i]) i++;
  return JSON.stringify(a.slice(Math.max(0, i - 200), i + 200)); };
for (const [kind, all] of Map.groupBy(differ, i => questions[i].kind as string)) for (const [n, i] of all.slice(0, each).entries())
  console.log(`${n === 0 ? `${kind}: ${all.length} differ\n` : ""}? ${JSON.stringify(questions[i]).slice(0, 700)}\n  java ${near(java[i].a, own[i].a)}\n  ` +
    `bun  ${near(own[i].a, java[i].a)}`);
const counts = Map.groupBy(questions, q => q.kind as string), refused = own.reduce((n, a) => n + a.a.split("E: ").length - 1, 0);
console.log([...counts].map(([kind, q]) => `${kind} ${q.length}`).join(", ") + `; ${refused} refusals`);
console.log(`${own.length - differ.length} of ${own.length} answers are the same`);
process.exit(differ.length === 0 ? 0 : 1);
