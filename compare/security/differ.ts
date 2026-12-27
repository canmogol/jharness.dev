// Shows where the answers in OUT/java and OUT/bun differ. Ends with 1 when any do, or when there is nothing to compare.
import { join } from "node:path";

const lines = async (name: string): Promise<string[]> => (await Bun.file(join(process.argv[2]!, name)).text()).split("\n").slice(0, -1);
const [what, java, own] = [await lines("what"), await lines("java"), await lines("bun")];
if (own.length === 0 || java.length !== own.length || what.length !== own.length) throw new Error(`${java.length} answers from Java, ${own.length} from Bun`);
/**
 * An intended difference: without case, a class with a Turkish ı or İ denies some more names. Each name's nine answers are bits; the sixth says that it is in a
 * build folder and not denied, so that one may go instead.
 */
const deniesMore = (i: number): boolean => /\[[^\]]*[ıİ][^\]]*\]/.test(what[i]!) && what[i]!.includes('"ignoreCase":true') && java[i]!.length === own[i]!.length
  && [java, own].map(all => all[i]!.slice(0, all[i]!.lastIndexOf("] "))).every((s, _, [first]) => s === first)
  && own[i]!.slice(own[i]!.lastIndexOf("] ") + 2).split(" ").every((a, n) => {
    const b = java[i]!.slice(java[i]!.lastIndexOf("] ") + 2).split(" ")[n]!;
    return [...a].every((bit, at) => at === 5 || bit >= b[at]!);
  });
const all = own.flatMap((a, i) => a === java[i] ? [] : [i]), differ = all.filter(i => !deniesMore(i));
for (const i of differ.slice(0, 20)) console.log(`? ${what[i]}\n  java ${java[i]}\n  bun  ${own[i]}`);
console.log(`${own.length - all.length} of ${own.length} answers are the same${all.length === differ.length ? "" : `, ${all.length - differ.length} but for a class with a Turkish i, which denies more`}`);
process.exit(differ.length === 0 ? 0 : 1);
