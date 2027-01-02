// Spec 271: settings that the user's files include for some folders only count in a clone as if git made it in its place, though it makes it elsewhere.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { bareGit, type Bare, type Instead } from "../support/baregit.ts";
import { commitFile, GIT, HOST_ENV, repository, sh } from "../support/git.ts";
import { cleanUp, dir, file, Gen, link, temp } from "../support/help.ts";
import { mkfifo } from "../support/files.ts";
import { failure } from "../support/sandbox.ts";

setDefaultTimeout(120_000);
afterEach(cleanUp);
let tmp: string, home: string, ws: string, far: string;
beforeEach(() => {
  tmp = temp();
  home = dir(tmp, "Home");
  ws = dir(home, "work/Team a");
  far = dir(tmp, "far");
  const seed = repository(tmp + "/seed");
  file(seed + "/.gitattributes", "*.set filter=sees\n");
  file(seed + "/seen.set", "x\n");
  commitFile(seed, "a.txt", "a\n");
  sh(seed, "add", ".");
  sh(seed, "commit", "-q", "-m", "more");
  sh(tmp, "clone", "-q", "--bare", seed, far + "/x.git");
  // All that git has for settings while it checks the files out, by this repository.
  sees = `[filter "sees"]\n\tsmudge = "'${GIT.path}' config --list | grep -v '^jharness[.]\\\\|^include\\\\|^remote[.]\\\\|^http[.]\\\\|^url[.]'"\n`;
});
let sees: string;
const CLONE = { op: "clone", url: "https://git.test/x.git", dir: "new/c" };
const jharness = (instead: Instead = () => {}): Bare => bareGit(ws, { far, userHome: home, instead });
/** What both clones are compared by. */
function of(root: string): unknown {
  return [readFileSync(root + "/seen.set", "utf8").split("\n").filter(l => !/^(?:core\.(?!autocrlf)|credential|protocol|gpg|diff|submodule|push|fetch|gc|maintenance|hook|log|merge|pull|safe|commit|tag|alias|advice|color|init\.def|extensions|receive|transfer|uploadpack|pack|index|feature|status|rebase|trace2|promisor|branch|user\.signing)/.test(l)),
    readFileSync(root + "/a.txt", "utf8"), sh(root, "remote"), existsSync(root + "/.git/from-template"), /<([^>]*)>/.exec(readFileSync(root + "/.git/logs/HEAD", "utf8"))?.[1]];
}
/** The same clone by git alone, in its place. */
function plain(b: Bare): string {
  const { args, env } = b.ran.find(r => r.work)!, near = (s: string): string => s.replaceAll("https://git.test/", `file://${far}/`), { GIT_CONFIG_GLOBAL: _, ...rest } = { ...HOST_ENV, ...env };
  const p = Bun.spawnSync([GIT.path, ...args.slice(0, -1).map(near), "new/c-plain/c"], { cwd: ws, stderr: "pipe", env: { ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, near(v)])), HOME: home, GIT_ALLOW_PROTOCOL: "file" } });
  expect(p.exitCode, String(p.stderr)).toBe(0);
  return ws + "/new/c-plain/c";
}

describe("settings by folder", () => {
  test("count as in the clone's place, in the order of the files, nested, by any pattern", async () => {
    dir(tmp, "tpl");
    file(tmp + "/tpl/from-template");
    link(home + "/short", home + "/work");
    const g = new Gen(271);
    let turns = 0;
    for (let i = 0; i < 40; i++) {
      const cond = (): string => {
        const kind = g.of(["gitdir:", "gitdir:", "gitdir/i:", "worktree:", "onbranch:", "hasconfig:remote.*.url:"]);
        if (kind === "onbranch:") return kind + g.of(["main", "other", "**"]);
        if (kind.startsWith("has")) return kind + g.of(["https://git.test/**", "file:///**", "https://else/**"]);
        const at = g.of(["~/", "~/work/", "~/WORK/", "~/short/", "~/other/", "work/", "Team a/", "team A/", "Team?a/**", "./", "./work/", "**", "*", "c/", "c/.git", "new/", "[T]eam a/", home + "/", tmp + "/", "~/.jharness/", "clone/", "/"]);
        return kind + (kind.endsWith("/i:") ? at.replaceAll(/[[\]]/g, "?") : at);
      };
      const files = Array.from({ length: 5 }, (_, n) => ["inc/a b", "inc/deep/c", "d\"q", "e.inc", "\u00e9"][n]! + i), q = (s: string): string => '"' + s.replace(/[\\"]/g, "\\$&") + '"';
      /** Includes only files further down the list, so that there is no circle. */
      const text = (at: string, next: number): string => {
        let s = "";
        for (let k = 0; k < 3; k++) {
          s += g.of(["", "# [includeIf \"gitdir:/\"]\n", "; note\n", `[user]\n\temail = e${g.below(1000)}@x\n`, `[t]\n\tn = ${g.below(1000)}\n`, `[t "S.u b"]\n\tsecret = s${g.below(1000)} ; no\n`, `[core]\n\tautocrlf = ${g.of(["true", "false"])}\n`, `[clone]\n\tdefaultRemoteName = r${g.below(9)}\n`,
            `[init]\n\ttemplateDir = ${tmp}/tpl\n`, "[t]\n\tlong = a \\\n b\n\tbare\n"]);
          if (next < files.length && g.below(3) !== 0) {
            const to = files[next + g.below(files.length - next)]!, up = at.includes("/") ? "../".repeat(at.split("/").length - 1) : "";
            s += `${g.of(["", " "])}[${g.of(["includeIf", "includeif", "INCLUDEIF"])} ${q(cond())}]${g.of(["", " # why"])}\n\tpath = ${q(g.of([up + to, `${home}/${to}`, "~/" + to, up + "nowhere"]))}\n`;
          } else if (next < files.length && g.below(3) === 0) s += `[include]\n\tpath = ${q(`${home}/${files[next]!}`)}\n`;
        }
        return s;
      };
      files.forEach((f, n) => { file(`${home}/${f}`, text(f, n + 1)); });
      file(home + "/.gitconfig", sees + text(".gitconfig", 0));
      file(home + "/.config/git/config", text(".config/git/config", 1).replaceAll('= "../', '= "../../'));
      const b = jharness(), r = await b.git.run(CLONE, () => false);
      expect(r.exitCode, r.output).toBe(0);
      if (b.ran.find(x => x.work)!.env["GIT_CONFIG_GLOBAL"] !== undefined) turns++;
      expect(of(ws + "/new/c"), `${i}\n${readFileSync(home + "/.gitconfig", "utf8")}`).toEqual(of(plain(b)));
      Bun.spawnSync(["/bin/rm", "-rf", ws + "/new"]);
    }
    expect(turns, "or this compares nothing").toBeWithin(20, 41);
  });
  test("without any, git gets what it always gets, whatever is in the files, after one look", async () => {
    for (let i = 0; i < 12; i++) file(`${home}/inc${i}`, `[t]\n\tn = ${i}\n${i < 11 ? `[include]\n\tpath = ${i % 9 === 8 ? "nowhere" : "inc" + (i + 1)}\n` : ""}`);
    const many = Array.from({ length: 4 }, (_, i) => `[include]\n\tpath = inc${i * 3}\n`).join(""), circle = `[includeIf "onbranch:else"]\n\tpath = .gitconfig\n`, latin = Buffer.from("[include]\n\tpath = ~/caf\xe9\n", "latin1");
    for (const [what, text, looks] of [["many", many, 1], ["a circle that git doesn't walk", circle, 3], ["a path that isn't text", latin, 1], ["both", Buffer.concat([latin, Buffer.from(circle)]), 3]] as const) {
      writeFileSync(home + "/.gitconfig", Buffer.concat([Buffer.from(sees), Buffer.from(text as string)]));
      const b = jharness(), r = await b.git.run(CLONE);
      expect(r.exitCode, what + r.output).toBe(0);
      expect(b.ran.find(r => r.work)!.env["GIT_CONFIG_GLOBAL"], what).toBeUndefined();
      expect(b.ran.length, what).toBeLessThanOrEqual(looks + 1);
      rmSync(ws + "/new", { recursive: true });
    }
  });
  test("a mistake in a file is told by git, with its line", async () => {
    file(home + "/.gitconfig", "[user]\n\tname = x\n[t\n");
    const r = await jharness().git.run(CLONE);
    expect(r.exitCode).toBe(128);
    expect(r.output).toContain(`bad config line 3 in file ${home}/.gitconfig`);
    // A circle that every git here runs into.
    file(home + "/.gitconfig", `[includeIf "gitdir:~/work/"]\n\tpath = inc\n[include]\n\tpath = .gitconfig\n`);
    expect((await jharness().git.run(CLONE)).output).toContain("exceeded maximum include depth");
  });
  test("a file may begin with a byte order mark, and have the line ends of Windows", async () => {
    file(home + "/inc", "\ufeff[t]\r\n\tn = 1\r\n");
    file(home + "/.gitconfig", `\ufeff[includeIf "gitdir:~/work/"] ; why\r\n\tpath = inc\r\n${sees}`);
    expect((await jharness().git.run(CLONE)).exitCode).toBe(0);
    expect(readFileSync(ws + "/new/c/seen.set", "utf8")).toContain("t.n=1");
  });
  test("a copy is this clone's alone, is told by the user's own name, and goes", async () => {
    file(home + "/inc", "[http]\n\textraHeader = X-Key: SECRET\n");
    file(home + "/.gitconfig", `[http]\n\textraHeader = X-Key: SECRET\n[includeIf "gitdir:~/work/"]\n\tpath = inc\n`);
    let copy = "";
    const b = jharness(r => {
      if (!r.work) return undefined;
      copy = r.env["GIT_CONFIG_GLOBAL"]!;
      const at = copy.slice(0, copy.lastIndexOf("/")), names = readdirSync(at);
      expect(at).toMatch(/\/clones\/[0-9a-f-]{36}\/settings$/);
      expect(names.map(n => (lstatSync(`${at}/${n}`).mode & 0o777).toString(8))).toEqual(names.map(() => "600"));
      const first = names.find(n => readFileSync(`${at}/${n}`, "utf8").includes("SECRET"))!;
      return { exitCode: 128, output: `fatal: bad config line 7 in file ${at}/${first}\n` };
    }), r = await b.git.run(CLONE, () => false);
    expect(r.output).toBe(`fatal: bad config line 7 in file ${home}/.gitconfig\n`);
    expect([existsSync(copy), readdirSync(b.home + "/.jharness/clones")]).toEqual([false, []]);
    expect(JSON.stringify(b.events) + JSON.stringify(b.ran)).not.toContain("SECRET");
  });
  test("what can't be told for sure refuses the clone and names the file", async () => {
    const IF = '[includeIf "gitdir:~/work/"]\n\tpath = inc\n', f = home + "/.gitconfig", says = async (text: string | Buffer | (() => void), instead?: Instead): Promise<string> => {
      if (typeof text === "function") text(); else writeFileSync(f, text);
      const b = jharness(instead), e = await failure(() => b.git.run(CLONE, () => false));
      expect([e.constructor.name, existsSync(ws + "/new"), readdirSync(b.home + "/.jharness/clones"), b.ran.some(r => r.work)], e.message).toEqual(["OperationException", false, [], false]);
      const end = ", so what it sets for some folders only (includeIf) can't be told for a clone; the user can change that file, or clone in a terminal";
      expect(e.message).toEndWith(end);
      return e.message.slice(0, -end.length).replaceAll(home, "~");
    };
    file(home + "/inc", "[t]\n\tn = 1\n");
    for (const [text, why] of [
      [`[t] a = 1\n[includeIf "gitdir:~/work/"] path = inc\n`, "has an include in line 2 that doesn't stand on a line of its own"],
      [`${IF}[t]\n\ta = b \\\n${IF}`, "has an include in line 5 after a line that goes on"],
      [`${IF}[includeIf "gitdir/i:/[A]/"]\n\tpath = inc\n`, "has a condition gitdir/i: with a ["],
      [`${IF}# ${"x".repeat(1 << 20)}\n`, "is over 1 MB"],
      [`${IF}[includeIf "onbranch:else"]\n\tpath = .gitconfig\n`, "includes itself"],
      [Buffer.concat([Buffer.from(IF), Buffer.from("[include]\n\tpath = ~/caf\xe9\n", "latin1")]), "includes a path that isn't valid text"],
      [Buffer.concat([Buffer.from(IF), Buffer.from("[includeIf \"gitdir:~caf\xe9/\"]\n\tpath = inc\n", "latin1")]), "has a condition that isn't valid text"],
    ] as const) expect(await says(text)).toBe("~/.gitconfig " + why);
    expect(await says(IF, r => r.args.includes("^jharness\\.") ? { exitCode: 1 } : undefined)).toBe("~/.gitconfig has conditions that this git can't tell for another folder (it takes git 2.36)");
    expect(await says(() => { file(f, IF); for (let i = 0; i < 12; i++) file(`${home}/inc${i || ""}`, `[include]\n\tpath = inc${i + 1}\n`); })).toBe("~/inc8 is included over more than 9 levels");
    expect(await says(() => { file(home + "/inc", "[t\n"); })).toBe("~/inc can't be read by git");
    if (process.getuid!() !== 0) expect(await says(() => { file(home + "/inc", "[t]\n"); file(f, IF); }, r => { if (r.args.includes("^jharness\\.")) chmodSync(f, 0o200); })).toBe("~/.gitconfig can't be read");
  });
  test("nothing but a plain file is read, and nobody waits for it", async () => {
    file(home + "/.gitconfig", `[includeIf "gitdir:~/work/"]\n\tpath = inc\n`);
    file(home + "/inc", `[includeIf "gitdir:~/work/"]\n\tpath = nowhere\n`);
    // In place of the file, right before JHarness reads it.
    const b = jharness(r => { if (r.args.includes("^jharness\\.")) { Bun.spawnSync(["/bin/rm", home + "/inc"]); mkfifo(home + "/inc"); } });
    expect((await failure(() => b.git.run(CLONE))).message).toContain("/inc can't be read");
  });
  test("`~` is where the home really is", async () => {
    file(home + "/inc", "[t]\n\tn = 1\n");
    file(home + "/.gitconfig", sees + `[includeIf "gitdir:~/work/"]\n\tpath = ~/inc\n`);
    const b = bareGit(ws, { far, userHome: link(tmp + "/linked", home) });
    expect((await b.git.run(CLONE)).exitCode).toBe(0);
    expect(readFileSync(ws + "/new/c/seen.set", "utf8")).toContain("t.n=1");
  });
  test("JHarness's own settings still win", async () => {
    file(home + "/inc", "[core]\n\thooksPath = /evil\n[http]\n\tproxy = http://else/\n");
    file(home + "/.gitconfig", `[filter "sees"]\n\tsmudge = "'${GIT.path}' config --get core.hooksPath; '${GIT.path}' config --get http.proxy"\n[includeIf "gitdir:~/work/"]\n\tpath = inc\n`);
    await jharness().git.run(CLONE);
    const [hooks, proxy] = readFileSync(ws + "/new/c/seen.set", "utf8").split("\n");
    expect(hooks).not.toBe("/evil");
    expect(proxy).toStartWith("http://jharness:");
  });
});
