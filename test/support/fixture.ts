// A session's api without the agent loop: a workspace with a git repository, a bus that keeps its events, and the services in the real OS sandbox.
import { join } from "node:path";
import * as Sandbox from "../../src/config/sandboxsettings.ts";
import * as Timeouts from "../../src/config/timeouts.ts";
import type { AgentEngine, RunResult } from "../../src/engine/agentengine.ts";
import { EventBus, type Event, type Origin } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { forges } from "../../src/net/forges.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { Checkpoints } from "../../src/host/checkpoints.ts";
import { agentEngine, runJs } from "../../src/host/hostapi.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { GitOperations, type GitOptions } from "../../src/process/gitoperations.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { search, type Search } from "../../src/process/search.ts";
import { WalkSearch } from "../../src/process/walksearch.ts";
import { FilePolicy, type PolicyOptions } from "../../src/security/filepolicy.ts";
import type { Operation } from "../../src/security/operation.ts";
import { allow, allowAll, deny, type PermissionGate } from "../../src/security/permissions.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { ENGINE } from "./engine.ts";
import { GIT, repository } from "./git.ts";
import { dir, file, temp } from "./help.ts";
import { policyOf, sandbox } from "./sandbox.ts";

/** A gate that says no, or whatever `answer` gives, and keeps what it was asked. */
export class Asked implements PermissionGate {
  readonly ops: Operation[] = [];
  constructor(private readonly answer: (op: Operation) => boolean | Promise<boolean> = () => false) {}
  async decide(op: Operation) { this.ops.push(op); return await this.answer(op) ? allow("test") : deny("test"); }
  get summaries(): string[] { return this.ops.map(o => o.summary); }
  get kinds(): string[] { return this.ops.map(o => o.kind); }
}

export interface FixtureOptions {
  /** The home whose hidden files the policy and the sandbox know; by default one beside the workspace. */
  readonly home?: (root: string) => string;
  readonly policy?: Omit<PolicyOptions, "home">;
  readonly git?: Partial<GitOptions>;
}
export class Fixture {
  readonly events: Event[] = [];
  /** The turn that calls are made in. */
  turn = 1;
  readonly #engines: AgentEngine[] = [];
  private constructor(readonly tmp: string, readonly ws: Workspace, readonly home: string, readonly files: FilePolicy, readonly bus: EventBus,
    readonly runner: ProcessRunner,
    readonly git: GitOperations, readonly search: Search) { bus.subscribe(e => { this.events.push(e); }); }

  static async create({ home, policy = {}, git = {} }: FixtureOptions = {}): Promise<Fixture> {
    const tmp = temp(), root = repository(join(tmp, "ws")), ws = new Workspace(root), at = dir(home?.(ws.root) ?? join(tmp, "home")),
      bus = new EventBus("s-api");
    file(join(root, "src/App.java"), "class App {\n  // TODO fix the bug\n  int answer() { return 41; }\n}\n");
    // As every session does first, so that no process can make it with settings of its own.
    dir(at, ".jharness");
    const files = new FilePolicy(ws, { ...policy, home: at }), box: ChildSandbox = await sandbox(policyOf({ ws: root, childTmp: dir(tmp, "child-tmp"),
      home: at }));
    let f: Fixture | null = null;
    const runner = new ProcessRunner(bus, () => f!.origin(), 30_000, box);
    return f = new Fixture(tmp, ws, at, files, bus, runner, new GitOperations(runner, GIT, ws, { timeoutMs: 30_000, forges: forges(), ...git }),
      search(ws, runner, Timeouts.DEFAULTS, files.denyList, () => files.mounts));
  }
  get root(): string { return this.ws.root; }
  origin = (): Origin => ({ agent: "main", turn: this.turn });
  path(rel: string): string { return join(this.root, rel); }
  write(rel: string, text = "x\n"): string { return file(this.path(rel), text); }
  /** The search as on a machine without rg. */
  walk(): Search { return new WalkSearch(this.ws, Timeouts.DEFAULTS.rg, this.files.denyList, () => this.files.mounts); }
  checkpoints(): Checkpoints { return new Checkpoints(join(this.home, ".jharness/checkpoints/s-test"), this.root, this.bus, this.origin); }

  services(gate: PermissionGate = allowAll, more: Partial<ApiServices> = {}): ApiServices {
    return { files: this.files, gate, bus: this.bus, origin: this.origin, search: this.search, git: this.git, ...more };
  }
  /** @param limits values of the main profile, as in the settings */
  engine(limits: Record<string, string> = {}, agent = "main"): AgentEngine {
    const e = agentEngine(agent, Sandbox.parse(undefined, "test").main.with(limits), this.bus, this.origin, { program: ENGINE, cgroup: "none" });
    this.#engines.push(e);
    return e;
  }
  /** Runs one block of agent code. */
  run(js: string, s: ApiServices | PermissionGate = this.services()): Promise<RunResult> {
    return runJs(this.#engines[0] ?? this.engine(), js, "files" in s ? s : this.services(s));
  }
  /** The value of a block that must work. */
  async ok(js: string, s?: ApiServices | PermissionGate): Promise<string> {
    const r = await this.run(js, s);
    if (r.status !== "ok") throw new Error(`${js}: ${r.status}: ${r.error}`);
    return r.value ?? "";
  }
  /** The error of a block that must fail. */
  async fails(js: string, s?: ApiServices | PermissionGate): Promise<string> {
    const r = await this.run(js, s);
    if (r.status !== "error") throw new Error(`${js}: ${r.status}: ${r.value}`);
    return r.error!;
  }
  /** What each of these calls ends in, all made in one block. */
  async each(calls: readonly string[], s?: ApiServices | PermissionGate): Promise<{ js: string; value?: string; error?: string }[]> {
    const js = `[${calls.map(c => `() => ${c}`).join(",\n")}].map(f => { try { return {value: String(f())}; } catch (e) { return {error: e.message}; } })`;
    return (JSON.parse(await this.ok(js, s)) as { value?: string; error?: string }[]).map((r, i) => ({ js: calls[i]!, ...r }));
  }
  types(): string[] { return this.events.map(e => e.type); }
  of(type: string): Fields[] { return this.events.filter(e => e.type === type).map(e => e.body); }
  close(): void { for (const e of this.#engines.splice(0)) e.close(); }
}
