// Spec 254: when the workspace is searched for deny-listed links, and that no call answers before that is done.
import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LinkWalk } from "../../src/agent/linkwalk.ts";
import { layered } from "../../src/config/settings.ts";
import { sessionPolicy, type Policy } from "../../src/process/policy.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { repository, sh } from "../support/git.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { put, refusal } from "./help.ts";
import { js, logged, open, tries, type Opened, type Setup } from "./opened.ts";

afterEach(cleanUp);
setDefaultTimeout(60_000);

describe("the walks", () => {
  /** A walk that goes on until `end`, or fails with what that gets. */
  const made = (missed: string | null = null): { l: LinkWalk; walks: () => number; end: (e?: Error) => void; told: string[] } => {
    let walks = 0, over: { e?: Error } | null = null;
    const told: string[] = [], t = temp();
    function* find(): Generator<void, string | null> {
      walks++;
      while (over === null) yield;
      const { e } = over;
      over = null;
      if (e) throw e;
      return missed;
    }
    return { l: new LinkWalk(sessionPolicy(t, t, t), n => { told.push(n); }, find), walks: () => walks, end: e => { over = e ? { e } : {}; }, told };
  };
  const pending = async (p: Promise<unknown>): Promise<boolean> => await Promise.race([p.then(() => false), Bun.sleep(30).then(() => true)]);

  test("start with the first who asks, one for all of them, and none when nothing changed since", async () => {
    const { l, walks, end } = made();
    expect([l.stale, walks()]).toEqual([true, 0]);
    const all = [l.fresh(), l.fresh()];
    expect(await pending(Promise.all(all))).toBeTrue();
    end();
    await Promise.all(all);
    await l.fresh();
    expect([l.stale, walks()]).toEqual([false, 1]);
    // Ten builds in a row cost nothing until someone asks.
    for (let i = 0; i < 10; i++) l.changed();
    expect(walks()).toBe(1);
    const again = l.fresh();
    end();
    await again;
    expect([l.stale, walks()]).toEqual([false, 2]);
  });
  test("one that began before a change isn't enough for who asks after it, and is for who asked before", async () => {
    const { l, walks, end } = made(), before = l.fresh();
    l.changed();
    const after = l.fresh();
    end();
    await before;
    expect(await pending(after)).toBeTrue();
    end();
    await after;
    expect([l.stale, walks()]).toEqual([false, 2]);
  });
  test("go on when the one who asked is stopped, or waited long enough", async () => {
    const { l, walks, end } = made(), stop = new AbortController(), asked = l.fresh(stop.signal);
    stop.abort();
    expect(await refusal(asked)).toBe("interrupted");
    expect(await refusal(l.fresh(AbortSignal.abort()))).toBe("interrupted");
    await l.within(20);
    expect(l.stale).toBeTrue();
    const next = l.fresh();
    end();
    await next;
    expect(walks()).toBe(1);
  });
  test("say once that links may have been missed, whatever they failed with, and hold no call up for it", async () => {
    const { l, end, told } = made("the disk is gone");
    for (const e of [undefined, new Error("another reason"), undefined]) {
      l.changed();
      const asked = l.fresh();
      end(e);
      await asked;
      expect(l.stale).toBeFalse();
    }
    expect(told).toEqual([expect.stringMatching(/^Not all of the workspace could be searched for links.*Why: the disk is gone$/)]);
  });
  test("end with the session, without a word", async () => {
    const { l, told } = made(), asked = l.fresh();
    l.close();
    await asked;
    expect([l.stale, told]).toEqual([false, []]);
  });
  test("begin with a turn, unless the last one was slow", async () => {
    const { l, walks, end } = made();
    l.turnStarts();
    l.turnStarts();
    expect(walks()).toBe(1);
    await Bun.sleep(550);
    end();
    await until("the walk to end", () => !l.stale || walks() > 1);
    l.turnStarts();
    expect([l.stale, walks()]).toEqual([false, 1]);
  });
});

const READ = "api.readFile('config/dev.txt')", HIDDEN = "config/dev.txt is hidden from the agent and from every process, like the files on the deny list";
const tool = (executable: string, ...args: string[]): string =>
  JSON.stringify({ description: "d", executable, proxy: "none", operations: { x: { args } } });
const TOOLS = { link: tool("ln", "-s", "config/dev.txt", ".env"), unlink: tool("rm", "-f", ".env"), show: tool("cat", "config/dev.txt", "plain.txt") };
const runs = (t: keyof typeof TOOLS): string => `api.tool('${t}', {op: 'x'})`;
const session = (replies: string[], o: Setup = {}): Promise<Opened> => open({ gate: allowAll, trusted: true, replies, ...o, before: p => {
  repository(p.root);
  file(join(p.root, "config/dev.txt"), "SECRET\n");
  file(join(p.root, "plain.txt"), "PLAIN\n");
  for (const [n, t] of Object.entries(TOOLS)) put(p.root, `tools/${n}.json`, t);
  o.before?.(p);
} });

describe("a session", () => {
  test("ends its walks when it closes", async () => {
    const closed = spyOn(LinkWalk.prototype, "close");
    try {
      const s = await session([]);
      expect(closed).not.toHaveBeenCalled();
      await s.close();
      expect(closed).toHaveBeenCalled();
    } finally { closed.mockRestore(); }
  });
  const linked = (p: { root: string }): void => { symlinkSync("config/dev.txt", join(p.root, ".env")); };

  test("knows the links that are there from its first call and prompt on", async () => {
    await using s = await session([tries(READ, "api.readFile('plain.txt')"), "Ended."], { before: linked });
    await s.turn("look at @config/dev.txt and @plain.txt");
    expect(s.replay.requests[0]!.messages.at(-1)!.content).toContain("PLAIN");
    expect(JSON.stringify(s.replay.requests)).not.toContain("SECRET");
    expect(s.asked(1)).toContain(HIDDEN + "\nok");
  });
  test("a link that a build brings counts from the next call on, and what it led to stays hidden when a build removes it", async () => {
    await using s = await session([js(`${READ}; ${runs("link")}; let e = ''; try { ${READ}; } catch (x) { e = x.message; } e`),
      js(`${runs("unlink")}; let e = ''; try { ${READ}; } catch (x) { e = x.message; } e + JSON.parse(${runs("show")}).output`), "Ended."]);
    await s.turn("go");
    expect(s.asked(1)).toContain(HIDDEN);
    expect(s.asked(2)).toContain(HIDDEN);
    expect(s.asked(2)).toContain("PLAIN");
    expect(s.asked(2)).not.toContain("SECRET");
    expect(JSON.stringify(s.events.filter(e => e.type === "process.completed"))).not.toContain("SECRET");
  });
  test("so does one that comes with git switch, and it isn't uncovered by the switch back", async () => {
    await using s = await session([js("api.git({op: 'switch', branch: 'links'})"), tries(READ), js("api.git({op: 'switch', branch: 'main'})"), tries(READ), "Ended."], { before: p => {
      const git = (...a: string[]): string => sh(p.root, ...a);
      git("add", "-A", "-f");
      git("commit", "-q", "-m", "without");
      git("switch", "-q", "-c", "links");
      linked(p);
      git("add", "-f", ".env");
      git("commit", "-q", "-m", "with");
      git("switch", "-q", "main");
    } });
    await s.turn("go");
    expect([2, 4].map(i => s.asked(i).includes(HIDDEN))).toEqual([true, true]);
  });
  test("and one that the user makes between two turns", async () => {
    await using s = await session([tries(READ), "Ended.", tries(READ), "Ended."]);
    await s.turn("go");
    expect(s.asked(1)).toContain("ok");
    linked(s);
    await s.turn("again, with @config/dev.txt");
    expect(s.asked(2)).not.toContain("SECRET");
    expect(s.asked(3)).toContain(HIDDEN);
  });
  test("a mention and the instruction files wait for the walk", async () => {
    await using s = await session(["Ended."]);
    const links = s.loop.services.links!, { files } = s.session;
    // One that finds the link only after a while.
    let waited = 0;
    links.fresh = async () => {
      await Bun.sleep(50);
      waited++;
      files.linked.add(join(s.root, "config/dev.txt"), ".env");
    };
    await s.turn("look at @config/dev.txt and @plain.txt");
    expect(s.asked(0)).toContain("PLAIN");
    expect(s.asked(0)).not.toContain("SECRET");
    expect(waited).toBeGreaterThan(0);
    const before = waited;
    await s.session.readInstructions(null);
    expect(waited).toBe(before + 1);
    await s.session.readInstructions(null, false);
    expect(waited).toBe(before + 1);
  });
  test("the opening waits for it too, for half a second at most", async () => {
    const within = spyOn(LinkWalk.prototype, "within"), given: number[] = [];
    // One that finds the link only after a while.
    within.mockImplementation(async function (this: LinkWalk, ms: number) {
      given.push(ms);
      await Bun.sleep(50);
      (this as unknown as { policy: Policy }).policy.linked.add(join(root, "AGENTS.md"), ".env");
    });
    const tmp = temp(), root = join(tmp, "ws");
    try {
      await using s = await session(["Ended."], { tmp, before: p => { file(join(p.root, "AGENTS.md"), "SECRET"); } });
      await s.turn("go");
      expect(given).toEqual([500]);
      expect(JSON.stringify(s.replay.requests[0])).not.toMatch(/SECRET|AGENTS\.md\\"/);
      expect(s.session.instructions.refused.map(r => r.path)).toEqual(["AGENTS.md"]);
    } finally { within.mockRestore(); }
  });
  test("/undo and the end of a background process make the next call look again", async () => {
    await using s = await session([js("api.writeFile('a.txt', 'x')"), "Ended."], { before: p => { put(p.root, "tools/nap.json", tool("sleep", "0.3")); } });
    const { links } = s.loop.services;
    await s.turn("go");
    await links!.fresh();
    expect((await s.loop.undo()).done).toBeTrue();
    expect(links!.stale).toBeTrue();
    await links!.fresh();
    expect(await s.session.builds.run("nap", { op: "x" })).toMatchObject({ exitCode: 0 });
    expect(links!.stale).toBeTrue();
  });
  test("tells the user once which link hides a file, and once that it stays hidden without the link, and never the agent", async () => {
    await using s = await session([tries(READ, READ, "api.listFiles()", "api.grep({pattern: 'S'})"), js(`${runs("unlink")}; 1`), tries(READ, READ), "Ended."], { before: linked });
    await s.turn("go");
    await until("the notices", () => s.of("session.log_notice").length > 1);
    const notices = s.of("session.log_notice").map(b => b["notice"]);
    expect(notices).toEqual(["config/dev.txt is hidden from the agent and from processes: the deny-listed link .env leads to it.",
      "config/dev.txt is hidden from the agent and from processes: the deny-listed link .env led to it, and it stays hidden until you start JHarness again."
        + " To keep it hidden, add config/dev.txt to files.deny."]);
    expect(JSON.stringify(s.replay.requests)).not.toContain("deny-listed link");
    expect(logged(s, "session.log_notice")).toHaveLength(2);
  });
  test("tells of five links one by one, and of the rest in one sentence", async () => {
    const names = Array.from({ length: 9 }, (_, i) => `f${i}.txt`);
    await using s = await session([js("JSON.parse(api.listFiles()).files.join()"), "Ended."], { before: p => {
      for (const n of names) { file(join(p.root, n), "x"); symlinkSync(n, join(p.root, n + ".key")); }
    } });
    await s.turn("go");
    expect(s.asked(1)).not.toMatch(/f\d\.txt/);
    await until("the notices", () => s.of("session.log_notice").length > 5);
    const notices = s.of("session.log_notice").map(b => String(b["notice"]));
    expect([notices.length, notices.at(-1)]).toEqual([6, "More files are hidden from the agent and from processes, as deny-listed links lead to them."]);
  });
  test("/diff leaves out the text of a file that a link hides by now", async () => {
    await using s = await session([js("api.writeFile('config/dev.txt', 'MORE SECRET\\n'); api.writeFile('plain.txt', 'x\\n')"), "Ended."]);
    await s.turn("go");
    expect(await s.loop.lastTurnDiff()).toContain("MORE SECRET");
    linked(s);
    s.loop.services.links!.changed();
    await s.loop.services.links!.fresh();
    const diff = await s.loop.lastTurnDiff();
    expect(diff).toContain("config/dev.txt: hidden from the agent by now, no diff");
    expect(diff).toContain("+x");
    expect(diff).not.toContain("SECRET");
  });
  test("a project can't take a built-in glob away by listing it beside slow ones", async () => {
    const slow = Array.from({ length: 30 }, (_, i) => "a/" + "{?,*,/}".repeat(60) + `{\u00e9,z}${i}/**`), files = Array.from({ length: 20 }, (_, i) => `k${i}/dev.txt`);
    const tmp = temp(), home = join(tmp, "home"), root = join(tmp, "ws");
    for (let i = 0; i < 1000; i++) file(join(root, "a", "bcdefghi".repeat(20) + i, "x"), "");
    for (const f of files) { file(join(root, f), "SECRET\n"); symlinkSync("dev.txt", join(root, dirname(f), ".env")); }
    put(root, "settings.json", JSON.stringify({ files: { deny: [...slow, ".env"] } }));
    await using s = await open({ tmp, home, root, gate: allowAll, replies: [tries(...files.map(f => `api.readFile('${f}')`)), "Ended."], settingsOf: () => layered(home, root, false).settings });
    await s.turn("go");
    expect(s.asked(1).split("is hidden from the agent")).toHaveLength(21);
    expect(JSON.stringify(s.of("session.log_notice"))).toContain("Not all of the workspace could be searched");
  });
  test("another one starts anew: with the link gone, the file is an ordinary one", async () => {
    const tmp = temp();
    {
      await using s = await session([tries(READ), "Ended."], { tmp, before: linked });
      await s.turn("go");
      expect(s.asked(1)).toContain(HIDDEN);
    }
    rmSync(join(tmp, "ws/.env"));
    await using s = await open({ tmp, gate: allowAll, replies: [tries(READ), "Ended."] });
    await s.turn("go");
    expect(s.asked(1)).toContain("ok");
  });
  test("with more deny-listed files than processes may start with, file calls go on and know every link", async () => {
    await using s = await session([tries(READ, "api.readFile('plain.txt')", runs("show")), "Ended."], { before: p => {
      for (let i = 0; i <= 2000; i++) writeFileSync(join(p.root, `c${i}.pem`), "");
      linked(p);
    } });
    await s.turn("go");
    expect(s.asked(1)).toMatch(new RegExp(HIDDEN + "\\nok\\n.*more than 2000 files on the deny list"));
    expect(JSON.stringify(s.of("session.log_notice"))).not.toContain("Not all of the workspace");
  });
});
