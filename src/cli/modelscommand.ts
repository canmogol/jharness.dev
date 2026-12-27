// `jharness models [list | pull NAME | remove NAME]` (spec 075): the models that the local action reviewer (Laya) and dictation (Whisper, spec 111) use. A pull
// asks first, adds the allow rules it needs to ~/.jharness/network.rules, and downloads through the egress proxy. Its events go to a log of the models folder.
import { existsSync, mkdirSync } from "node:fs";
import { generalRules } from "../agent/sessionnetwork.ts";
import { ConfigError } from "../config/check.ts";
import { EventBus, main as ofMain, newSessionId } from "../events/bus.ts";
import { firstLine } from "../agent/javatext.ts";
import { strip } from "../events/paths.ts";
import { SessionLog } from "../events/sessionlog.ts";
import { EgressProxy } from "../net/egressproxy.ts";
import { client, stopProxy, useProxy } from "../net/httpclient.ts";
import { folderOf, missingRules, MODELS, ModelStore, sizeText, WHISPER_BASE_EN, type LocalModel } from "../net/modelstore.ts";
import { empty, load, type RulesFile } from "../net/networkrules.ts";
import { add } from "../net/ruleseditor.ts";
import { Progress } from "./progress.ts";
import { say, type Run, type Subcommand } from "./subcommand.ts";
import { textTable } from "./table.ts";

export const models: Run = async c => {
  const { given: { action = "list", name, url }, home, out, err } = c, store = new ModelStore(folderOf(home));
  const usage = (): number => { say(err, "usage: jharness models [list | pull NAME [--yes] | remove NAME]"); return 2; };
  if (action === "list") {
    if (name !== undefined) return usage();
    say(out, ...textTable(["NAME", "SIZE", "LICENSE", "STATUS", "DESCRIPTION"],
      ...MODELS.map(m => [m.name, sizeText(m), m.license, store.present(m) ? "downloaded" : "not downloaded", m.description])),
      `Folder: ${store.folder}. Download one with jharness models pull NAME.`);
    return 0;
  }
  if (action !== "pull" && action !== "remove" || name === undefined) return usage();
  const m = MODELS.find(x => x.name === name);
  if (m === undefined) { say(err, `jharness models: no model ${name as string} (known: ${MODELS.map(x => x.name).join(", ")})`); return 2; }
  return action === "remove" ? remove(c, store, m) : pull(c, store, url === undefined ? m : { ...m, url: url as string });
};

/** Runs `work` with a log of its own in the models folder. */
async function logged<T>(home: string, folder: string, work: (bus: EventBus) => T | Promise<T>): Promise<T> {
  const id = newSessionId(), bus = new EventBus(id), log = SessionLog.open(home, folder, id);
  try {
    bus.subscribe(log.accept);
    bus.publish(ofMain(0), "session.started", { workspace: folder });
    return await work(bus);
  } finally { log.close(); }
}

async function pull({ given, options, home, out, err, ask, ended }: Subcommand, store: ModelStore, m: LocalModel): Promise<number> {
  const no = (why: string): number => { say(err, "jharness models: " + why); return 2; }, path = store.path(m), rules = generalRules(home), origin = ofMain(0);
  if (store.present(m)) { say(out, `${m.name} is already downloaded: ${path}`); return 0; }
  if (options.offline) return no("offline mode downloads nothing; run without --offline");
  let now: RulesFile;
  try { now = load(rules); } catch (e) { if (e instanceof ConfigError) return no(e.message); throw e; }
  const missing = missingRules(now);
  say(out, `Download ${m.name}: ${m.description}.`, `  ${sizeText(m)}, license ${m.license}, from ${m.source}`,
    `  to ${path}, through the egress proxy; the SHA-256 is checked.`,
    ...missing.length > 0 ? [`  This adds to ${rules}: ${missing.map(x => "allow " + x).join(", ")}`] : []);
  if (given["yes"] !== true) {
    if (ask === null) return no("no terminal to ask on; run with --yes to download");
    if (strip(firstLine(await ask("Download? [y/N] "))).toLowerCase() !== "y") { say(out, "Nothing downloaded."); return 2; }
  }
  const progress = new Progress(s => err.write(s), ask !== null, m.bytes), signal = ended();
  try {
    mkdirSync(store.folder, { recursive: true });
    await logged(home, store.folder, async bus => {
      for (const host of missing) bus.publish(origin, "network.rule_added", { file: rules, line: add(rules, "allow", host), reason: "jharness models pull "
        + m.name });
      const proxy = await EgressProxy.start({ rules: () => ({ general: load(rules), project: empty(rules), trusted: false }), prompter: null, bus, origin: () =>
        origin, projectRules: rules });
      try {
        useProxy(proxy.address, proxy.credentials);
        await store.pull(m, client(), bus, origin, n => progress.update(n), signal);
      } finally {
        stopProxy(proxy.address);
        await proxy.close();
      }
    });
    progress.done();
    say(out, `Downloaded ${m.name} to ${path}.`, m.name === WHISPER_BASE_EN.name
      ? "Press Ctrl+G (or the key in ui.dictationKey) on the prompt to dictate; it needs whisper.cpp's whisper-cli on PATH (brew install whisper-cpp on macOS)."
      : 'Turn on the local reviewer in ~/.jharness/settings.json: "reviewer": {"enabled": true, "model": "local"}');
    return 0;
  } catch (e) {
    progress.done();
    no(`${m.name} was not downloaded: ${(e as Error).message}`);
    return 1;
  }
}

async function remove({ home, out, err }: Subcommand, store: ModelStore, m: LocalModel): Promise<number> {
  if (!existsSync(store.path(m))) { say(out, m.name + " is not downloaded."); return 0; }
  try { await logged(home, store.folder, bus => store.remove(m, bus, ofMain(0))); }
  catch (e) { say(err, `jharness models: cannot remove ${m.name}: ${(e as Error).message}`); return 1; }
  say(out, `Removed ${m.name}.`);
  return 0;
}
