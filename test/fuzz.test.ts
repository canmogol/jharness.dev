// scripts/fuzz.ts: what it finds that input from a seed alone doesn't.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { PARSERS } from "./support/lockedparser.ts";

const ROOT = join(import.meta.dir, "..");
async function fuzz(...args: string[]): Promise<{ code: number; says: string }> {
  const own = ["--from", "test/support/lockedparser.ts", "--seed", "1", "--seconds", "60", "--tries", "200000"];
  const p = Bun.spawn([process.execPath, "scripts/fuzz.ts", ...own, ...args],
    { cwd: ROOT, env: { PATH: process.env["PATH"] }, stdout: "pipe", stderr: "inherit" });
  return { says: await new Response(p.stdout).text(), code: await p.exited };
}

test("led by the lines that its input reaches, it finds a fault behind six conditions, and prints the input for a test", async () => {
  expect(() => PARSERS.locked.holds("sesame")).toThrow("behind the last lock");
  const [led, alone] = await Promise.all([fuzz(), fuzz("--unguided")]);
  expect(alone.says).toStartWith("- locked: 200000 inputs in ");
  expect(alone.code, "the same changes, led by nothing, don't get there").toBe(0);
  expect(led.says).toContain("**locked broke**: TypeError: behind the last lock.");
  expect(led.says).toContain('```js\n"sesame"\n```');
  expect(led.code).toBe(1);
}, 180_000);
test("a parser that isn't there is no search", async () => {
  expect((await fuzz("other")).code).toBe(2);
});
