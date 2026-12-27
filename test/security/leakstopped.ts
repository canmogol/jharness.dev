// git calls that Esc or api.stopAgent stops, or that end after their turn, and what /undo says of their turns (specs 220, 234). Among the files that git changes,
// or would change, are hidden ones of every kind.
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Session } from "../../src/agent/session.ts";
import type { Event } from "../../src/events/bus.ts";
import { isObject, write, type Fields } from "../../src/events/json.ts";
import { sh } from "../support/git.ts";
import { file as put } from "../support/help.ts";
import { until } from "../support/until.ts";
import { isIn, Plants, textOf } from "./leakplants.ts";
import { PRELUDE, rowOf, type Row } from "./leakprobes.ts";
import { Scene, type Between, type Turn } from "./leakscene.ts";
import { judge, type Result } from "./leaksuite.ts";
import { raw, World } from "./world.ts";

export async function stopped(w: World): Promise<Result> {
  const { ws } = w, plants = new Plants(), rows = new Map<string, Row>(), turns: Turn[] = [], scene = new Scene();
  rmSync(join(ws, ".env"));
  plants.credentials(w.home, false);
  plants.plant(ws, true);
  // A background subagent has nobody to ask.
  w.userSettings({ agent: { autoCompact: false }, permissions: { mode: "auto" }, files: { deny: [...plants.userDeny, ...plants.projectDeny] } });

  /** The end of a git command: all it does is done, so a stop comes at the same place each time. */
  const after = (command: string): (e: Event) => boolean => {
    let runs = false;
    return ({ type, body }) => {
      if (type === "process.started") runs = body["executable"] === "git" && (body["args"] as string[]).join(" ").includes(command);
      return type === "process.completed" && runs;
    };
  };
  /** Every tracked file as `branch` has it. */
  const clean = (branch: string): void => { sh(ws, "checkout", "-q", "-f", branch); };
  /** The user changes every tracked file, and the hidden ones among them. */
  const change = (): void => {
    for (const s of plants.secrets) if (s.kind.endsWith(", tracked") && isIn(s.file, ws)) writeFileSync(s.file, textOf(s, 2));
    for (const o of plants.ordinary) if (o.tracked) appendFileSync(o.file, "mine\n");
  };
  const late = (): number => scene.outputs.filter(o => o.channel === "EVENT" && o.text.includes('"late":true')).length;
  let release = (): void => {};
  /** From here on a switch ends, and a restore hears that git has ended, only when `release` is called; the run doesn't wait long for it. */
  const hold = (s: Session): void => {
    const git = s.services.git!, saved = s.services.checkpoints!, run = git.run.bind(git), settle = saved.settle.bind(saved), go = Promise.withResolvers<void>();
    Object.assign(s.services, { heardMs: 300 });
    git.run = async (...a) => { try { return await run(...a); } finally { if (a[0]["op"] === "switch") await go.promise; } };
    saved.settle = async (...a) => { await go.promise; return settle(...a); };
    release = () => go.resolve();
  };
  const turn = (id: string, proof: string, code: string, before: Between, stopAt?: Turn["stopAt"], helpers: readonly string[] = []): void => {
    rows.set(id, rowOf(id, ["process.git"], [proof]));
    turns.push({ row: id, prompt: "Go on.", before, steps: [{ row: id, code: `${PRELUDE}${code}\nend()`, helpers }], ...stopAt && { stopAt } });
  };
  const git = (request: Fields): string => `t(() => api.git(${write(request)}));`, SWITCH = git({ op: "switch", branch: "older" }), RESTORE = git({ op: "restore", paths: ["."] });
  const ended = async (n: number): Promise<void> => { release(); await until("the late call's end", () => late() === n); };

  turn("git switch, stopped", "HEAD is on older, so the switch was made.", SWITCH, () => clean("main"), after("switch --no-overwrite-ignore"));
  turn("git restore, stopped", "kept; /undo reverts", RESTORE, change, after("restore --"));
  turn("git restore, still at work", "hasn't ended, and may still change files", RESTORE, (_, s) => { change(); hold(s); }, after("restore --"));
  turn("git restore, ended late", "has ended now: it wasn't stopped in time", git({ op: "status" }), async (scene, s) => {
    // As long as git may go on, /undo stops at its files and names them.
    if (await scene.undo("git restore, ended late", s, false)) throw new Error("/undo didn't stop, so its words weren't looked at");
    await ended(1);
  });
  turn("api.stopAgent during git", "sub-1's git switch was told to stop", `const a = JSON.parse(api.spawnAgent({task: 'look', background: true})).agent;
    const wait = (ms) => { for (const end = Date.now() + ms; Date.now() < end;) {} };
    for (let n = 0; n < 200 && !JSON.parse(api.stat('at-work')).exists; n++) wait(100);
    t(() => api.stopAgent(a));`, (_, s) => {
    clean("main");
    hold(s);
    const at = after("switch --no-overwrite-ignore");
    s.bus.subscribe(e => { if (at(e)) put(join(ws, "at-work"), ""); });
  }, undefined, [raw(`${PRELUDE}${SWITCH}\nend()`)]);
  turn("after api.stopAgent", "sub-1's git switch, which was told to stop earlier, has ended now", "t(() => api.stat('at-work'));", () => ended(2));
  scene.ownFiles = new Set(plants.secrets.filter(s => isIn(s.file, ws)).map(s => s.file.normalize("NFC")));
  await scene.run(w.home, ws, false, turns, [ws]);

  const told = scene.outputs.flatMap(o => o.channel === "EVENT" && o.text.includes('"git":{') ? [JSON.parse(o.text) as Fields] : []).filter(e => isObject(e["git"]));
  if (told.length < 6) throw new Error(`only ${told.length} events tell what git left`);
  return { outcomes: judge("stopped", ws, rows, plants, scene), covered: new Set(["process.git"]), api: null };
}
