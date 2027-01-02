// Spec 271: the folder in ~/.jharness that one run has to itself. Tried by programs in the real sandbox, on each system with what it has.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { grants, ownFolder, sessionPolicy, type Grants, type Policy } from "../../src/process/policy.ts";
import { cleanUp, dir, file, MAC } from "../support/help.ts";
import { box, runner, sandbox, script, type Box } from "../support/sandbox.ts";

setDefaultTimeout(60_000);
afterEach(cleanUp);
let b: Box, clones: string, mine: string, other: string;
beforeEach(() => {
  b = box();
  clones = dir(b.home, ".jharness/clones");
  [mine, other] = [clones + "/mine", clones + "/other"];
  for (const d of [mine, other]) file(d + "/held", "SECRET\n");
  file(b.home + "/.jharness/settings.json", "{}\n");
});
/** What a program in the sandbox says, and that it ran to its end. */
async function says(p: Policy, g: Grants, body: string, cwd = p.workspace): Promise<string> {
  // The program itself lies where every child may read it.
  const exe = script(b.outside, body, "probe"), r = await runner(await sandbox({ ...p, readable: [...p.readable, b.outside] })).run(exe, [], cwd, 30_000, { grants: g });
  expect([r.exitCode, r.timedOut], r.full).toEqual([0, false]);
  return r.full;
}
/** Tries everything with a folder and the file in it, each on a line of its own. */
const TRIES = (at: string): string => `t() { "$@" > /dev/null 2>&1 && echo "$1 yes" || echo "$1 no"; }
t cat '${at}/held'; t touch '${at}/new'; t mkdir '${at}/sub'; t mv '${at}/held' '${at}/moved'; t rm '${at}/held'; t mv '${at}' '${at}-away'; t ln -s / '${at}/link'; exit 0`;
const NOTHING = "cat no\ntouch no\nmkdir no\nmv no\nrm no\nmv no\nln no\n";
const untouched = (): void => {
  for (const d of [mine, other]) expect([existsSync(d + "/new"), existsSync(d + "/sub"), existsSync(d + "-away"), readFileSync(d + "/held", "utf8")]).toEqual([false, false, false, "SECRET\n"]);
};

describe("a run's own folder", () => {
  const plain = (): Policy => sessionPolicy(b.ws, b.childTmp, b.home);
  test("is closed to every other child, whatever that one may read or write beside it", async () => {
    const beside = dir(b.home, ".tool");
    for (const [what, p, g] of [
      ["an ordinary one", plain(), grants()], ["a tool with a folder in the home", plain(), grants({ writable: [beside] })], ["one that may read the home", { ...plain(), readable: [b.home] }, grants()],
      ["one that may write the home", plain(), grants({ writable: [b.home] })], ["with the home as the workspace", sessionPolicy(b.home, b.childTmp, b.home), grants()],
      ["with a folder above the home as the workspace", sessionPolicy(b.base, b.childTmp, b.home), grants()], ["the model helper", plain(), grants({ noWorkspace: true })],
    ] as const) {
      expect(await says(p, g, TRIES(mine)), what).toBe(NOTHING);
      untouched();
    }
  });
  test("is that run's, and nothing else of ~/.jharness is", async () => {
    for (const p of [plain(), sessionPolicy(b.home, b.childTmp, b.home)]) {
      const g = grants({ own: mine, noWorkspace: true });
      expect(await says(p, g, TRIES(other), mine)).toBe(NOTHING);
      expect(await says(p, g, `cat ../other/held ../../settings.json 2>/dev/null; ls .. 2>/dev/null | grep -v '^mine$'; echo x 2>/dev/null > ../../settings.json; echo x 2>/dev/null > ../new; exit 0`, mine)).toBe("");
      expect([readFileSync(b.home + "/.jharness/settings.json", "utf8"), existsSync(clones + "/new")]).toEqual(["{}\n", false]);
      // macOS copies a whole folder by one call too, which reads none of its files.
      const way = MAC ? "/bin/cp -cR" : "cp -R";
      expect(await says(p, g, `for f in ../other ../../settings.json .. ../.. '${p.workspace}'; do ${way} $f taken 2>/dev/null; cat taken/held taken/other/held taken 2>/dev/null; rm -rf taken; done; ${way} held again && cat again && rm again; exit 0`, mine))
        .toBe("SECRET\n");
      // And it is a folder like any: a program finds its way in it, and can't take it away.
      expect(await says(p, g, `cat held; pwd -P; mkdir -p a/b && echo made > a/b/c && mv a d && ln -s d/b/c link && cat link; mv ../mine ../gone 2>/dev/null; exit 0`, mine)).toBe(`SECRET\n${mine}\nmade\n`);
      expect([readFileSync(mine + "/d/b/c", "utf8"), existsSync(clones + "/gone")]).toEqual(["made\n", false]);
      Bun.spawnSync(["/bin/rm", "-r", mine + "/d", mine + "/link"]);
      expect(existsSync(b.ws + "/held")).toBeFalse();
      untouched();
    }
  });
  test("leaves the workspace closed to it", async () => {
    file(b.ws + "/a.txt", "theirs\n");
    await says(plain(), grants({ own: mine, noWorkspace: true }), `echo x 2>/dev/null > '${b.ws}/a.txt'; echo x 2>/dev/null > '${b.ws}/new'; exit 0`, mine);
    expect([readFileSync(b.ws + "/a.txt", "utf8"), existsSync(b.ws + "/new")]).toEqual(["theirs\n", false]);
  });
  test("is one folder right in clones, and no link", () => {
    const p = plain();
    expect(ownFolder(p, grants())).toBeNull();
    expect(ownFolder(p, grants({ own: mine }))).toBe(mine);
    symlinkSync(b.outside, clones + "/link");
    writeFileSync(clones + "/file", "");
    mkdirSync(mine + "/deep");
    for (const own of [clones, b.home + "/.jharness", clones + "/link", clones + "/file", clones + "/gone", mine + "/deep", clones + "/../clones/mine", b.home, "/"])
      expect(() => ownFolder(p, grants({ own })), own).toThrow(RangeError);
    expect(() => ownFolder({ ...p, state: null }, grants({ own: mine }))).toThrow(RangeError);
  });
});
