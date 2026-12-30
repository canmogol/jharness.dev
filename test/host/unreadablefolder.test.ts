// Spec 253: a file in a folder that can't be read is neither gone nor changed, and each call says what is wrong.
import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { allow } from "../../src/security/permissions.ts";
import { Fixture } from "../support/fixture.ts";
import { cleanUp, dir, file, MAC, temp } from "../support/help.ts";

afterEach(cleanUp);
setDefaultTimeout(30_000);
// Nobody keeps root out of a folder.
if (process.getuid!() === 0) throw new Error("run these tests as a normal user");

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
        // Where the folder can be entered it is known what is there and what isn't.
        const known = await fx.each(["JSON.parse(api.stat('shut/a.txt')).exists", "JSON.parse(api.stat('shut/gone.txt')).exists", "api.readFile('shut/gone.txt')",
          "api.deleteFile('shut/gone.txt')"], s);
        expect(known.map(r => r.error ?? r.value)).toEqual(mode === 0o300 ? ["true", "false", "no such file: shut/gone.txt", "no such file: shut/gone.txt"]
          : [["a.txt", "looked at"], ["gone.txt", "looked at"], ["gone.txt", "read"], ["gone.txt", "deleted"]].map(([f, did]) => `shut/${f} wasn't ${did}, as the folder shut can't be read`));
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
test("a hidden file isn't named, nor its folder, when a folder to delete can't be read", async () => {
  const fx = await Fixture.create({ policy: { deny: ["private"] } });
  fx.write("pkg/target/k.pem");
  fx.write("open/.env");
  // The folder is closed while the question waits.
  const s = fx.services({ decide: async () => { chmodSync(fx.path("pkg"), 0o300); return allow("test"); } }, { checkpoints: fx.checkpoints() });
  const [late] = await fx.each(["api.deleteFolder('pkg')"], s);
  chmodSync(fx.path("pkg"), 0o700);
  expect(late!.error).toBe("a file on the deny list wasn't deleted, as its folder can't be read");
  chmodSync(fx.path("open"), 0o600);
  const [early] = await fx.each(["api.deleteFolder('open')"]);
  chmodSync(fx.path("open"), 0o700);
  expect(early!.error).toBe("open wasn't deleted, as the folder open can't be read");
  expect([fx.path("pkg/target/k.pem"), fx.path("open/.env")].map(f => existsSync(f))).toEqual([true, true]);
  fx.close();
});
test.skipIf(MAC)("a hidden file that goes while its folder is looked at isn't named", async () => {
  const fx = await Fixture.create(), hidden = fx.write("open/.env"), list = fs.readdirSync;
  const spy = spyOn(fs, "readdirSync").mockImplementation(((...a: Parameters<typeof list>) => {
    const names = list(...a) as unknown as (string | Buffer)[];
    if (names.some(n => String(n) === ".env")) fs.rmSync(hidden, { force: true });
    return names;
  }) as unknown as typeof list);
  let said: string;
  try { said = (await fx.each(["api.deleteFolder('open')"]))[0]!.error ?? ""; }
  finally { spy.mockRestore(); }
  expect(existsSync(hidden)).toBeFalse();
  expect(said).toBe("open wasn't deleted, as the folder open changed while it was looked at");
  fx.close();
});
test("a write that did happen isn't called off because its folder was closed right after", async () => {
  const fx = await Fixture.create(), rename = fs.renameSync, target = fx.write("shut/a.txt", "OLD");
  let closed = false;
  // The new text goes to a file beside it, which is then renamed over it.
  const spy = spyOn(fs, "renameSync").mockImplementation((from, to) => {
    rename(from, to);
    if (closed || readFileSync(target, "utf8") !== "NEW") return;
    closed = true;
    chmodSync(fx.path("shut"), 0);
  });
  let said: string;
  try { said = (await fx.each(["api.writeFile('shut/a.txt', 'NEW')"]))[0]!.error ?? ""; }
  finally { spy.mockRestore(); chmodSync(fx.path("shut"), 0o700); }
  expect(readFileSync(target, "utf8")).toBe("NEW");
  // macOS renames by a call of its own, which no test can stand in for.
  expect(closed).toBe(!MAC);
  expect(said).not.toContain("wasn't written");
  if (closed) expect(said).toContain("was changed by someone else while it was written");
  fx.close();
});
