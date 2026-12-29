// Spec 253: a file in a folder that can't be read is neither gone nor changed, and each call says what is wrong.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { Fixture } from "../support/fixture.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";

afterEach(cleanUp);
setDefaultTimeout(30_000);

const CALLS: readonly (readonly [call: string, says: string])[] = [
  ["api.readFile('shut/a.txt')", "shut/a.txt wasn't read"],
  ["api.readBytes('shut/a.txt')", "shut/a.txt wasn't read"],
  ["api.writeFile('shut/a.txt', 'x')", "shut/a.txt wasn't written"],
  ["api.writeFile('shut/new.txt', 'x')", "shut/new.txt wasn't written"],
  ["api.writeFile('shut/deeper/new.txt', 'x')", "shut/deeper/new.txt wasn't written"],
  ["api.editFile('shut/a.txt', 'TEXT', 'x')", "shut/a.txt wasn't "],
  ["api.moveFile('shut/a.txt', 'b.txt')", "shut/a.txt wasn't moved"],
  ["api.moveFile('src/App.java', 'shut/App.java')", "shut/App.java wasn't written"],
  ["api.deleteFile('shut/a.txt')", "shut/a.txt wasn't deleted"],
];
for (const [name, mode] of [["can't be listed", 0o300], ["can't be entered", 0o600], ["is closed altogether", 0]] as const) {
  test(`every call says so of a folder that ${name}`, async () => {
    const fx = await Fixture.create();
    fx.write("shut/a.txt", "TEXT\n");
    for (const undo of [false, true]) {
      const s = fx.services(undefined, undo ? { checkpoints: fx.checkpoints() } : {});
      chmodSync(fx.path("shut"), mode);
      try {
        for (const r of await fx.each(CALLS.map(([c]) => c), s)) {
          const says = CALLS.find(([c]) => c === r.js)![1];
          expect(r.error, `${undo ? "with undo: " : ""}${r.js}`).toContain(says);
          expect(r.error).toEndWith(", as the folder shut can't be read");
        }
        const stat = (await fx.each(["JSON.parse(api.stat('shut/a.txt')).exists"], s))[0]!;
        if (mode === 0o300) expect(stat.value).toBe("true");
        else expect(stat.error, "it isn't known whether it exists").toContain("shut/a.txt wasn't looked at, as the folder shut can't be read");
      } finally { chmodSync(fx.path("shut"), 0o700); }
      expect(readFileSync(fx.path("shut/a.txt"), "utf8")).toBe("TEXT\n");
      expect([fx.path("src/App.java"), fx.path("b.txt"), fx.path("shut/new.txt")].map(p => existsSync(p))).toEqual([true, false, false]);
    }
    expect(fx.of("file.changed")).toEqual([]);
    fx.close();
  });
}
test("the first closed folder on the way is named, in a mount by its whole path", async () => {
  const other = temp();
  file(other + "/in/shut/a.txt");
  const fx = await Fixture.create({ policy: { mounts: [other] } });
  fx.write("x/y/z/a.txt");
  chmodSync(fx.path("x/y"), 0);
  chmodSync(other + "/in/shut", 0);
  const [here, there] = await fx.each(["api.readFile('x/y/z/a.txt')", `api.readFile(${JSON.stringify(other + "/in/shut/a.txt")})`]);
  expect(here!.error).toContain("x/y/z/a.txt wasn't read, as the folder x/y can't be read");
  expect(there!.error).toEndWith(`as the folder ${other}/in/shut can't be read`);
  chmodSync(fx.path("x/y"), 0o700);
  fx.close();
});
test("what is really gone, or can only not be written, is said as before", async () => {
  const fx = await Fixture.create();
  dir(fx.root, "open");
  fx.write("ro/a.txt");
  chmodSync(fx.path("ro"), 0o500);
  const said = await fx.each(["api.readFile('open/a.txt')", "api.readFile('nowhere/a.txt')", "api.deleteFile('open/a.txt')", "JSON.parse(api.stat('open/a.txt')).exists",
    "api.writeFile('ro/b.txt', 'x')"]);
  chmodSync(fx.path("ro"), 0o700);
  expect(said.map(r => r.error ?? r.value)).toEqual(["no such file: open/a.txt", "no such file: nowhere/a.txt", "no such file: open/a.txt", "false", "AccessDeniedException: b.txt"]);
  fx.close();
});
test("a deny-listed file in a closed build folder isn't named", async () => {
  const fx = await Fixture.create();
  fx.write("target/k.pem");
  const s = fx.services(undefined, { checkpoints: fx.checkpoints() });
  chmodSync(fx.path("target"), 0o300);
  const [r] = await fx.each(["api.deleteFile('target/k.pem')"], s);
  chmodSync(fx.path("target"), 0o700);
  expect(r!.error).toContain("can't be read");
  expect(existsSync(fx.path("target/k.pem"))).toBeTrue();
  fx.close();
});
