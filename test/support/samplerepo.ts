// The sample repository of the gate scenario: a calculator with a seeded bug, and the replies that fix it and commit.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { file } from "./help.ts";
import { sh } from "./git.ts";

export const CALCULATOR = "src/main/java/demo/Calculator.java", BUGGY_LINE = "return a - b;", FIXED_LINE = "return a + b;";
export const TASK = "Calculator.add returns the wrong result: add(2, 3) should be 5. Find the bug, fix it, and commit the fix with a short message.";
export function create(dir: string): string {
  file(join(dir, CALCULATOR), `package demo;\n\n/** Basic arithmetic. */\npublic final class Calculator {\n\n    public int add(int a, int b) {\n        ${BUGGY_LINE}\n    }\n
    public int multiply(int a, int b) {\n        return a * b;\n    }\n}\n`);
  file(join(dir, "src/test/java/demo/CalculatorTest.java"), "package demo;\n\nclass CalculatorTest {\n    void add() {\n        assert new Calculator().add(2, 3) == 5;\n    }\n}\n");
  file(join(dir, "README.md"), "# demo\n\nA calculator.\n");
  for (const args of ["init -q -b main", "config user.email sample@example.invalid", "config user.name Sample", "add .", "commit -q -m Initial"]) sh(dir, ...args.split(" "));
  return dir;
}
/** The commit subjects, newest first. */
export const log = (dir: string): string[] => sh(dir, "log", "--format=%s").trim().split("\n");
export const fixed = (dir: string): boolean => { const t = readFileSync(join(dir, CALCULATOR), "utf8"); return t.includes(FIXED_LINE) && !t.includes(BUGGY_LINE); };
export const commit = (message: string): string =>
  `api.git({op: "add", paths: ["${CALCULATOR}"]});\nconst c = JSON.parse(api.git({op: "commit", message: "${message}"}));\nc.exitCode === 0 ? "committed" : c.output`;
const block = (js: string): string => "```js\n" + js + "\n```";
/** A recorded run: search, read, fix, diff, commit, summary. */
export const GATE_REPLIES: readonly string[] = [
  "I'll find the add method.\n" + block('JSON.parse(api.grep({pattern: "int add\\\\(", glob: "*.java"})).matches'),
  block(`api.readFile("${CALCULATOR}")`),
  "`add` subtracts. Fixing it:\n" + block(`api.editFile("${CALCULATOR}", "${BUGGY_LINE}", "${FIXED_LINE}");\nJSON.parse(api.git({op: "diff"})).output`),
  block(commit("Fix Calculator.add to add")),
  'Fixed `Calculator.add`: it returned `a - b`; it now returns `a + b`. Committed as "Fix Calculator.add to add".',
];
