// The git operations that reach a remote (spec 220). A session reaches https hosts by their real addresses and trusts the system's certificates only, so these run
// api.git in an engine of their own, with a proxy that knows the test's server and a git that trusts it.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import * as Sandbox from "../../src/config/sandboxsettings.ts";
import * as Timeouts from "../../src/config/timeouts.ts";
import { toLine, type Event } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { agentEngine, runJs } from "../../src/host/hostapi.ts";
import { search } from "../../src/process/search.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { allow } from "../../src/security/permissions.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { TEST_ENGINE } from "../agent/opened.ts";
import { holds, outOfTimeAt, sh, stub } from "../support/git.ts";
import { GitServer } from "../support/gitserver.ts";
import { dir, file as put, temp } from "../support/help.ts";
import { main } from "../support/sandbox.ts";
import { until } from "../support/until.ts";
import { ACCENT, pathFrom, Plants, textOf, versionOf } from "./leakplants.ts";
import { PRELUDE, rowOf, type Row } from "./leakprobes.ts";
import { namesOf, output, Scene } from "./leakscene.ts";
import { newName } from "./leaksearch.ts";
import { judge, type Result } from "./leaksuite.ts";

export const COVERS = ["git.fetch", "git.pull", "git.push", "git.clone"];

function cloned(bare: string, to: string): string {
  // Not by git clone: the sandbox has made the .jharness it keeps from processes.
  sh(dir(to), "init", "-q", "-b", "main");
  sh(to, "remote", "add", "origin", bare);
  sh(to, "fetch", "-q", "origin");
  sh(to, "switch", "-q", "--discard-changes", "-C", "main", "--track", "origin/main");
  sh(to, "config", "user.email", "t@example.invalid");
  sh(to, "config", "user.name", "T");
  return to;
}
export async function remote(): Promise<Result> {
  const srv = await GitServer.open(), scene = new Scene(), plants = new Plants(), rows = new Map<string, Row>(), bare = srv.root + "/repo.git";
  let now = "opening";
  const event = (e: Event): void => {
    scene.add(output(now, "EVENT", toLine(e), namesOf(e.type, e.body)));
    if (e.type !== "api.call") return;
    const all = scene.seen.get(now) ?? [];
    scene.seen.set(now, all);
    const api = String(e.body["api"]);
    all.push({ agent: "main", api, gitOp: api === "git" ? String(e.body["summary"]).split(" ")[1] ?? null : null, ok: e.body["status"] === "ok" });
  };
  // What git's own runner publishes goes to the row that runs then.
  const events: Event[] = Object.assign([] as Event[], { push: (...all: Event[]) => { all.forEach(event); return 0; } });
  srv.bus.subscribe(event);
  const tmp = temp(), theirs = cloned(bare, join(tmp, "theirs")), ws = cloned(bare, srv.ws);
  sh(ws, "remote", "set-url", "origin", srv.url());
  // No denied links: here they would come with a pull, and what git says of that pull can't know them yet.
  plants.plant(theirs, false, null);
  sh(theirs, "add", "-f", ".");
  sh(theirs, "commit", "-q", "-m", "more");
  sh(theirs, "push", "-q", "origin", "main");
  const workspace = new Workspace(ws), files = new FilePolicy(workspace, { deny: [...plants.userDeny, ...plants.projectDeny], home: temp() });
  const runner = new ProcessRunner(srv.bus, () => main, 30_000, srv.sandbox), services: ApiServices = {
    files, bus: srv.bus, origin: () => main, git: await srv.ops(ws, { events }),
    // The system's own error, as a folder that can't be read gives one: it has the whole path of a file the call didn't name.
    search: Object.assign(search(workspace, runner, Timeouts.DEFAULTS, files.denyList, () => files.mounts, { places: () => files.hiddenPlaces(), hidden: p => files.hidden(p) }),
      { grep: async () => readFileSync(join(plants.secrets.find(s => s.name !== null && !existsSync(join(ws, pathFrom(theirs, s))))!.file.replace(theirs, ws))) as never }),
    gate: { decide: async op => { scene.add(output(now, "QUESTION", `${op.summary} ${write(op.detail)}`, "NONE")); return allow("the test allows it"); } },
  };
  const engine = agentEngine("main", Sandbox.parse(undefined, "test").main, srv.bus, () => main, TEST_ENGINE);
  /** Runs one operation through api.git, and checks that it did what it is for. */
  const row = async (id: string, request: Fields, ran: () => boolean, ...proof: string[]): Promise<void> => {
    now = id;
    rows.set(id, rowOf(id, ["api.git", id.replace(/^git (\w+).*/, "git.$1")], [...proof, '"exitCode"']));
    scene.ran.add(id);
    const r = await runJs(engine, `${PRELUDE}t(() => api.git(${write(request)}));\nend()`, services);
    scene.answers(id, r.status === "ok" ? r.value ?? "" : r.error ?? r.status, "NONE", false);
    if (!ran()) throw new Error(`${id} did nothing, so it proves nothing: ${(r.value ?? r.error ?? "").slice(0, 2000)}`);
  };
  try {
    const o = plants.ordinary[0]!, name = pathFrom(theirs, o), change = (side: string, mark: string): void => {
      for (const s of plants.secrets) if (!s.file.includes("/.git/")) writeFileSync(join(side, pathFrom(theirs, s)), textOf(s, 0) + mark);
    };
    now = "failed call";
    rows.set(now, rowOf(now, [], ["<<END>>"]));
    scene.ran.add(now);
    const failed = await runJs(engine, `${PRELUDE}t(() => api.grep({pattern: 'x'}));\nend()`, services);
    if (!failed.value?.includes("a file hidden from the agent") && !failed.value?.includes(ws)) throw new Error(`the call didn't fail with a path: ${failed.value ?? failed.error}`);
    scene.answers(now, failed.value ?? "", "NONE", false);
    scene.add(output(now, "MODEL", "<<END>>", "NONE"));
    // git's own words when a listing fails: names with a space, with an escape and over two lines.
    const like = (kind: string): string => basename(plants.secrets.find(s => s.kind.startsWith(kind))!.file);
    for (const [op, command, words] of [["status", "status -z", `could not open ${like("name with a space")} now`],
      ["diff", "diff --name-only", `bad file \\"${like("name with an accent").replace(ACCENT, "mu\\\\314\\\\210\\\\303\\\\251-")}\\"`],
      ["show", "show --format=", `could not open '${like("name with a line break").replace("\n", "\\n")}'`]] as const) {
      now = `failed git ${op}`;
      rows.set(now, rowOf(now, [], ["<<END>>"]));
      scene.ran.add(now);
      const failing = await srv.ops(ws, { events, exe: stub(ws, command, `printf '%b' "fatal: ${words}\\n" >&2; exit 128`) }),
        r = await runJs(engine, `${PRELUDE}t(() => api.git(${write({ op, ...op === "show" && { rev: "HEAD" } })}));\nend()`, { ...services, git: failing });
      if (!r.value?.includes(`git ${op} failed (exit 128)`)) throw new Error(`git ${op} didn't fail: ${r.value ?? r.error}`);
      scene.answers(now, r.value, "NONE", false);
      scene.add(output(now, "MODEL", "<<END>>", "NONE"));
    }
    // The same words from a git that then hangs until the user stops it: they go nowhere but into git's own event.
    for (const [op, command, request] of [["switch", "switch --no-overwrite-ignore", { op: "switch", branch: "aside" }], ["commit", "commit --no-verify", { op: "commit", message: "x" }]] as const) {
      now = `stopped git ${op}`;
      if (op === "switch") sh(ws, "branch", "aside");
      rows.set(now, rowOf(now, ["process.git"], [op === "switch" ? "HEAD is on main" : "No commit was made."]));
      scene.ran.add(now);
      const reached = join(ws, ".git/reached-" + op), words = [like("name with a space"), like("name with an accent"), like("name with a line break").replace("\n", "\\n")];
      const hanging = await srv.ops(ws, { events, exe: stub(ws, command, `printf '%b' "error: ${words.join("\\n\\t")}\n"; : > '${reached}'; exec sleep 60`), waiting: ended => ended.then(() => true) });
      const run = runJs(engine, `${PRELUDE}t(() => api.git(${write(request)}));\nend()`, { ...services, git: hanging });
      await until("git to say it", () => existsSync(reached));
      engine.cancel();
      if ((await run).status !== "cancelled") throw new Error("the run wasn't stopped");
      const told = scene.outputs.findLast(o => o.row === now && o.text.includes('"type":"api.call"'))!, left = (JSON.parse(told.text) as Fields)["git"] as Fields;
      scene.add(output(now, "USER", `${String(left["left"])} ${String(left["leftForAgent"])}`, "NONE"));
    }
    // Time runs out in the middle of a name, which without its end no glob matches.
    for (const [op, command, request] of [["switch", "switch --no-overwrite-ignore", { op: "switch", branch: "aside" }], ["add", "add --dry-run", { op: "add", paths: ["."] }]] as const) {
      now = `git ${op}, out of time inside a name`;
      rows.set(now, rowOf(now, ["process.git"], ["not shown"]));
      scene.ran.add(now);
      const reached = join(ws, ".git/cut-" + op), half = plants.secrets.find(s => s.kind.startsWith("built-in *.key") && s.name !== null)!.name!;
      const cut = outOfTimeAt(reached, a => holds(a, command));
      const late = await srv.ops(ws, { events, exe: stub(ws, command, `printf '%b' "error: ok\nerror: open(${half}" >&2; : > '${reached}'; exec sleep 60`),
        // An add asks git twice: the mark goes, so that the second one is stopped after its words too.
        waiting: async (...w) => { const ended = await cut(...w); if (!ended) rmSync(reached, { force: true }); return ended; } });
      const r = await runJs(engine, `${PRELUDE}t(() => api.git(${write(request)}));\nend()`, { ...services, git: late });
      scene.answers(now, r.value ?? r.error ?? "", "NONE", false);
    }
    // A server that fails says why in words of its own, and a remote can be a folder of the user's.
    srv.failure = `cannot read ${like("built-in *.key")}?\nOn branch ${like("name with a space")}\n[main 1a2b3c4] \`${like("name with an accent")}\`\nask the owner\n`;
    await row("git fetch, failed", { op: "fetch" }, () => true, "remote: ask the owner");
    srv.failure = null;
    sh(ws, "config", "remote.other.url", join(ws, like("built-in *.key")));
    for (const request of [{ op: "fetch" }, { op: "push" }, { op: "pull" }, { op: "pr", title: "t", base: "x" }, { op: "prList" }, { op: "prView", number: 1 }]) {
      now = `git ${request.op}, refused for its remote`;
      rows.set(now, rowOf(now, [], ["<<END>>"]));
      scene.ran.add(now);
      const r = await runJs(engine, `${PRELUDE}t(() => api.git(${write({ ...request, remote: "other" })}));\nend()`, services);
      if (!r.value?.includes("is a place hidden from the agent; ")) throw new Error(`${now}: ${r.value ?? r.error}`);
      scene.answers(now, r.value, "NONE", false);
      scene.add(output(now, "MODEL", "<<END>>", "NONE"));
    }
    await row("git fetch", { op: "fetch" }, () => true, "origin/main");
    await row("git pull", { op: "pull" }, () => existsSync(join(ws, name)));
    await row("git clone", { op: "clone", url: srv.url(), dir: "cloned" }, () => existsSync(join(ws, "cloned", name)));
    // Every file changes on both sides, so git names what a pull would overwrite.
    for (const side of [theirs, ws]) {
      change(side, basename(side));
      writeFileSync(join(side, name), versionOf(o, 2) + basename(side));
    }
    sh(theirs, "commit", "-q", "-a", "-m", "theirs");
    sh(theirs, "push", "-q", "origin", "main");
    await row("git pull over changes", { op: "pull" }, () => true, o.name);
    sh(ws, "checkout", "-q", "--", ".");
    sh(ws, "merge", "-q", "--ff-only", "origin/main");
    change(ws, "again");
    sh(ws, "commit", "-q", "-a", "-m", "ours");
    const head = sh(ws, "rev-parse", "HEAD");
    // A server that refuses a push names files of the pushed commits, in words of its own; what is refused and why is still told.
    const hook = put(join(bare, "hooks/pre-receive"), `#!/bin/sh\ncat > /dev/null\nprintf '%b' "error: File ${like("built-in *.key")} is 120.00 MB; this exceeds GitHub's file size limit of 100.00 MB\\n`
      + `error: ${like("name with a space")} and ${like("name with a line break").replace("\n", "\\n")}\\nerror: GH001: Large files detected.\\n" >&2\nexit 1\n`);
    chmodSync(hook, 0o755);
    await row("git push, rejected", { op: "push" }, () => sh(bare, "rev-parse", "main") !== head, "pre-receive hook declined", "is 120.00 MB; this exceeds GitHub's file size limit", "GH001");
    rmSync(hook);
    // A name that is too long for the disk ends a clone's checkout.
    const blob = sh(ws, "hash-object", "-w", name), index = sh(ws, "write-tree");
    sh(ws, "update-index", "--add", "--cacheinfo", `100644,${blob},${newName() + "x".repeat(250)}.key`);
    sh(ws, "push", "-q", "-f", srv.root + "/a/x.git", sh(ws, "commit-tree", sh(ws, "write-tree"), "-p", "HEAD", "-m", "too long") + ":refs/heads/main");
    sh(ws, "read-tree", index);
    await row("git clone, failed", { op: "clone", url: srv.url("a/x.git"), dir: "failed" }, () => existsSync(join(ws, "failed")), "Clone succeeded, but checkout failed");
    await row("git push", { op: "push" }, () => sh(bare, "rev-parse", "main") === head);
  } finally { engine.close(); srv.close(); }
  return { outcomes: judge("remote", theirs, rows, plants, scene), covered: new Set(COVERS), api: null };
}
