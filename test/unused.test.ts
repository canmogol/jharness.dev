// scripts/unused.ts finds what it is there for: planted exports that nothing uses, or only a test, however the use is written.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { modules } from "../scripts/modules.ts";
import { unused } from "../scripts/unused.ts";
import { cleanUp, file, temp } from "./support/help.ts";

afterEach(cleanUp);
/** What the script says of a repository with these files. */
function says(files: Record<string, string>, reasons: Record<string, string[]> = {}): string[] {
  const root = temp();
  for (const [f, text] of Object.entries(files)) file(join(root, f), text);
  return unused(modules(root, [...new Set(Object.keys(files).map(f => f.split("/")[0]!))]), reasons).map(w => w.replace(/:\d+ (\S+): (nothing|only|FOR).*/, " $1 $2"));
}
const A = "export const one = 1, { two } = { two: 2 };\nexport function three(): void { three(); }\nexport class Four {}\nexport type Five = Five[];\nexport interface Six { a: Six }\nexport enum Seven { A }\nexport default 8;\n";

test("what nothing uses is found, whatever it is", () => {
  expect(says({ "src/a.ts": A })).toEqual(["one", "two", "three", "Four", "Five", "Six", "Seven", "default"].map(n => `src/a.ts ${n} nothing`));
  expect(says({ "src/a.ts": 'const x = 1, y = 2;\nexport { x, y as z };\n// import { x } from "./a.ts"\n', "src/b.ts": 'const text = \'import { x } from "./a.ts"\'; text;\n' }), "a comment or a text is no use").toEqual([
    "src/a.ts x nothing", "src/a.ts z nothing"]);
});
test("a use counts however it is written", () => {
  const uses = (text: string): string[] => says({ "src/a.ts": A, "src/b.ts": text }).map(w => w.split(" ")[1]!);
  const but = (...names: string[]): string[] => ["one", "two", "three", "Four", "Five", "Six", "Seven", "default"].filter(n => !names.includes(n));
  expect(uses('import { one as other, type Five } from "./a.ts"; other;\n'), "a renamed import and a type").toEqual(but("one", "Five"));
  expect(uses('import eight from "./a.ts"; eight;\n')).toEqual(but("default"));
  expect(uses('import * as A from "./a.ts"; A.one; A["two"]; type X = A.Six; let s: typeof A.Seven;\n'), "by the names taken of the whole").toEqual(but("one", "two", "Six", "Seven"));
  expect(uses('import * as A from "./a.ts"; console.log(A);\n'), "the whole goes elsewhere").toEqual([]);
  expect(uses('(await import("./a.ts")).three();\n')).toEqual(but("three"));
  expect(uses('const { one, two: t } = await import("./a.ts"); const m = await import("./a.ts"); m.Four;\n')).toEqual(but("one", "two", "Four"));
  expect(uses('void import("./a.ts").then(a => a.one);\n'), "nobody can tell what").toEqual([]);
  expect(uses('type X = import("./a.ts").Five;\n')).toEqual(but("Five"));
});
test("a use goes through files that hand names on", () => {
  const files = { "src/a.ts": A, "src/all.ts": 'export * from "./a.ts";\n', "src/some.ts": 'export { one as first, two } from "./all.ts";\n' };
  expect(says(files)).toEqual([...["one", "two", "three", "Four", "Five", "Six", "Seven", "default"].map(n => `src/a.ts ${n} nothing`), "src/some.ts first nothing", "src/some.ts two nothing"]);
  expect(says({ ...files, "src/b.ts": 'import { first } from "./some.ts"; import { three } from "./all.ts"; first; three;\n' }),
    "export * gives no default").toEqual(["two", "Four", "Five", "Six", "Seven", "default"].map(n => `src/a.ts ${n} nothing`).concat("src/some.ts two nothing"));
  expect(says({ "src/a.ts": 'export * from "./b.ts"; export const a = 1;\n', "src/b.ts": 'export * from "./a.ts"; export const b = 1;\n', "src/c.ts": 'import { a, b, c } from "./b.ts";\n' }), "a circle ends").toEqual([]);
});
test("the file's own use counts, but not one inside what it declares", () => {
  expect(says({ "src/a.ts": "export const one = 1;\nexport const two = (): number => one + two();\n" })).toEqual(["src/a.ts two nothing"]);
});
test("what only tests use needs a reason, and a reason needs it", () => {
  const files = { "src/a.ts": "export const one = 1, two = 2, three = 3;\n", "src/b.ts": 'import { two } from "./a.ts"; two;\n', "src/all.ts": 'export * from "./a.ts";\n',
    "test/a.test.ts": 'import { one, two } from "../src/a.ts"; import { three as x } from "../src/all.ts"; one; two; x;\n' };
  expect(says(files)).toEqual(["src/a.ts one only", "src/a.ts three only"]);
  expect(says(files, { "a reason": ["src/a.ts one"], "another": ["src/a.ts three"] })).toEqual([]);
  expect(says(files, { "a reason": ["src/a.ts one", "src/a.ts two", "src/a.ts three", "src/a.ts gone"] })).toEqual(["FOR_TESTS: src/a.ts two needs no reason any more", "FOR_TESTS: src/a.ts gone needs no reason any more"]);
});
