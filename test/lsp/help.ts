import { copyFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { from, type Obj } from "../../src/config/jsonread.ts";
import { parse as languageServers, type LanguageServerSettings } from "../../src/config/languageserversettings.ts";
import { EventBus, type Event, type Origin } from "../../src/events/bus.ts";
import { parse, type Fields } from "../../src/events/json.ts";
import * as P from "../../src/events/paths.ts";
import type { Project } from "../../src/lsp/codeedits.ts";
import { LanguageServers } from "../../src/lsp/languageservers.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { dir, file, goesAfterTheTest } from "../support/help.ts";
import { box, main, policyOf, processesWith, sandbox, type Box } from "../support/sandbox.ts";
import { TestProxy } from "../support/testproxy.ts";

export { main };
export const settings = (servers: Fields): LanguageServerSettings => languageServers(from(servers) as Obj, "test");

/** What the host's search gives a rename, by walking a small workspace; hidden folders and node_modules are left out. */
export const wordSearch = (root: string): Project => word => {
  const p = new RegExp(`(?<![\\w$])${word.replace(/[^\w]/g, "\\$&")}(?![\\w$])`);
  const files = (readdirSync(root, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).map(e => join(e.parentPath, e.name))
    .filter(f => !P.relativize(root, f).startsWith("node_modules/") && !P.relativize(root, f).startsWith("."));
  return { project: files.filter(f => p.test(readFileSync(f, "utf8"))).sort(), others: [], complete: true };
};

/** A session's language servers around the fake server (python3), in the real OS sandbox. */
export class Kit {
  readonly events: Event[] = [];
  readonly bus = new EventBus("test");
  readonly opened: LanguageServers[] = [];
  readonly script: string;
  /** What the agent may read; a test narrows it. */
  readable: (f: string) => boolean = () => true;
  private constructor(readonly box: Pick<Box, "ws" | "home">, readonly runner: (bus: EventBus) => ProcessRunner) {
    this.bus.subscribe(e => this.events.push(e));
    this.script = join(box.ws, "fake_lsp_server.py");
    copyFileSync(join(import.meta.dir, "fake_lsp_server.py"), this.script);
  }
  static async start(b: Pick<Box, "ws" | "home" | "childTmp"> = box()): Promise<Kit> {
    const s = await sandbox(policyOf(b));
    return new Kit(b, bus => new ProcessRunner(bus, () => main, 4000, s));
  }
  /** The same with an egress proxy, for servers with `network: true`; close the proxy after the servers. */
  static async withProxy(): Promise<{ k: Kit; proxy: TestProxy }> {
    const b = box(), proxy = await TestProxy.open(await sandbox(policyOf(b)), dir(b.tmp, "net"), new EventBus("proxy"));
    return { k: new Kit(b, bus => new ProcessRunner(bus, () => main, 4000, proxy.sandbox)), proxy };
  }
  /** On a system without an OS sandbox, where nothing starts, and why. */
  static async withoutSandbox(): Promise<{ k: Kit; reason: string }> {
    const b = box(), none = await ChildSandbox.detect(policyOf(b), "an unknown system");
    return { k: new Kit(b, bus => new ProcessRunner(bus, () => main, 4000, none)), reason: none.reason! };
  }
  get ws(): string { return this.box.ws; }
  /** @param more settings besides the fake's own */
  servers(more: Fields = {}, args: readonly string[] = [], trusted = true): LanguageServers {
    const l = new LanguageServers({
      settings: settings({ fake: { command: "python3", args: ["-I", this.script, ...args], files: ["*.fake"], settle: "200ms", wait: "10s", ...more } }),
      runner: this.runner(this.bus), workspace: this.ws, home: this.box.home, trusted, bus: this.bus, origin: () => main, readable: f => this.readable(f),
    });
    this.opened.push(l);
    return l;
  }
  write(rel: string, text: string): string { return file(join(this.ws, rel), text); }
  changed(rel: string, who: Origin = main, more: Fields = {}): void { this.bus.publish(who, "file.changed", { path: rel, diff: "", ...more }); }
  /** A step that changed the file, or nothing. */
  step(l: LanguageServers, n: number, rel?: string, text?: string): Promise<string> {
    l.beginStep("main");
    if (rel !== undefined) { this.write(rel, text!); this.changed(rel); }
    return l.afterStep(main, n);
  }
  of(type: string): Fields[] { return this.events.filter(e => e.type === type).map(e => e.body); }
  /** Stops every server, and says whether a process is left. */
  async close(): Promise<number[]> {
    await Promise.all(this.opened.map(l => l.close()));
    return processesWith(this.script);
  }
}
/** Every text the server got, as [uri, text]. */
export const received = (log: string): [string, string][] => readFileSync(log, "utf8").split("\n").filter(l => l !== "").map(l => parse(l) as [string, string]);
export { dir, goesAfterTheTest };
