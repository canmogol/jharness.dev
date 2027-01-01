// One session: its bus and log, workspace, tools, servers, the main agent and what the user does with it. sessionopen.ts puts it together; what it does with
// extensions is in extensionlist.ts, extensionreload.ts and hookdraft.ts.
//
// What is shared, and how it is kept now that every `await` lets others in:
// - The conversation is the loop's (agentloop.ts). `#mainTurns` counts the turns that were asked for, so that a reload waits for them.
// - What a block of code uses (tools, MCP servers, functions) changes only in a reload, which `#blocks` keeps apart from every agent's blocks. Reloads go one
//   at a time (`#reloads`).
// - The system prompt is made of the instruction files, the user's file and the tools; /model and a reload change it, one after the other (`#prompt`).
// - The slash commands are loaded one load at a time (`#commandLoads`), when a file of theirs changed.
// - Models are switched one after the other (`#switches`), as a switch asks its server first. A reload of the profiles goes the same way, so that neither sees
//   half of the other.
// - Closing runs once. It ends the turns first, so that nothing starts anything on what is being closed, and waits for a reload and a switch under way.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ModelProfile, ModelProfiles } from "../config/modelprofiles.ts";
import type { McpSettings } from "../config/mcpsettings.ts";
import * as ProjectFolder from "../config/projectfolder.ts";
import type { ProfileName } from "../config/sandboxsettings.ts";
import type { Secrets } from "../config/secrets.ts";
import type { Settings } from "../config/settings.ts";
import type { Theme } from "../config/theme.ts";
import type { AgentEngine, RunResult } from "../engine/agentengine.ts";
import type { Options as EngineOptions } from "../engine/engine.ts";
import type { BodyLog } from "../events/bodylog.ts";
import type { Event, EventBus } from "../events/bus.ts";
import { SYSTEM, within, type HostClock } from "../events/clock.ts";
import type { HostType } from "../events/eventtypes.ts";
import type { Fields } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import type { Line } from "../events/pieces.ts";
import type { SessionLog } from "../events/sessionlog.ts";
import { inSlices } from "../events/slices.ts";
import type { ApiServices } from "../host/apiservices.ts";
import { agentEngine, runJs } from "../host/hostapi.ts";
import { HttpProvider } from "../llm/httpprovider.ts";
import type { ModelProvider, OnDelta } from "../llm/modelprovider.ts";
import { create } from "../llm/modelproviders.ts";
import type { LanguageServers } from "../lsp/languageservers.ts";
import type { McpServers } from "../mcp/mcpservers.ts";
import type { EgressProxy } from "../net/egressproxy.ts";
import { stopProxy } from "../net/httpclient.ts";
import { asText } from "../net/jsonfields.ts";
import type { BuildOperations, Started } from "../process/buildoperations.ts";
import { Cancel, Interrupted } from "../process/cancel.ts";
import type { ProcessRunner } from "../process/runner.ts";
import type { ToolDefinitions, Updates, Writes } from "../process/tooldefinitions.ts";
import type { FilePolicy } from "../security/filepolicy.ts";
import { changesState } from "../security/operation.ts";
import { deny, modeOf, type Mode, type PermissionEngine, type PermissionGate } from "../security/permissions.ts";
import type { Workspace } from "../security/workspace.ts";
import * as Agents from "./agentdefinition.ts";
import type { AgentDefinition } from "./agentdefinition.ts";
import { threshold, type AgentLoop } from "./agentloop.ts";
import { BranchWatch } from "./branchwatch.ts";
import { CHECKING, CommandRunner, type RunScript } from "./commandrunner.ts";
import { ConfigError } from "../config/check.ts";
import type { DefinitionDeny } from "./denieddefinitions.ts";
import type { Protection } from "./protection.ts";
import { stamping, type Places } from "./extensionfiles.ts";
import type { FolderInstructions } from "./folderinstructions.ts";
import type { FunctionLibrary } from "./functionlibrary.ts";
import type { HookRunner } from "./hookrunner.ts";
import * as InstructionFiles from "./instructionfiles.ts";
import type { LinkWalk } from "./linkwalk.ts";
import * as Mentions from "./mentions.ts";
import type { ModelsReloaded } from "./modelchange.ts";
import type { MountStore } from "./mountstore.ts";
import type { PlanState } from "./planstate.ts";
import type { Holding, SessionParts, SessionPlugins, SessionSubagents } from "./sessionparts.ts";
import { describe as describeReviewing, type ReviewerSwitch, type Switched } from "./sessionreviewer.ts";
import type { Entry, SessionModels } from "./sessionmodels.ts";
import type { Resume } from "./sessionstate.ts";
import type { SessionTemp } from "./sessiontemp.ts";
import type { SkillLibrary } from "./skilllibrary.ts";
import * as SystemPrompt from "./systemprompt.ts";
import { TurnCounter } from "./turncounter.ts";
import type { TurnResult } from "./turnstop.ts";
import { Turnstile } from "./turnstile.ts";

/** The prompt of a turn that background subagents' replies start (spec 054); the replies come before it. */
export const AUTO_PROMPT = "[No message from the user: this turn started because background subagents finished. Their replies are above. Tell the user briefly " +
  "what came back, and go on if the task needs more.]";
/** How long closing waits for a turn, and for a reload, that was told to end. */
const END_MS = 5000;

/** What the system prompt is made of besides the custom agent. */
export interface PromptParts {
  readonly context: string | null;
  readonly instructions: InstructionFiles.Loaded;
  /** The user's own JHARNESS.md. */
  readonly userMd: string | null;
  /** The build tools' and MCP servers' part. */
  readonly tools: string;
}
/** What sessionopen.ts made, all but what needs the session itself. */
export interface Made extends Places {
  readonly settings: Settings;
  readonly secrets: Secrets;
  readonly bus: EventBus;
  readonly log: SessionLog;
  readonly bodies: BodyLog;
  readonly turns: TurnCounter;
  readonly clock: HostClock;
  readonly interactive: boolean;
  readonly models: SessionModels;
  readonly agent: AgentDefinition | null;
  readonly permissions: PermissionEngine | null;
  readonly startMode: Mode;
  readonly ws: Workspace;
  readonly files: FilePolicy;
  readonly links: LinkWalk;
  readonly proxy: EgressProxy;
  readonly temp: SessionTemp;
  readonly childTmp: string;
  readonly runner: ProcessRunner;
  readonly dictationRunner: ProcessRunner;
  readonly tools: ToolDefinitions;
  readonly toolUpdates: Updates;
  /** The project's tool files that the user confirmed, by name; null when the project's tools don't count. */
  readonly projectTools: ReadonlyMap<string, string> | null;
  readonly builds: BuildOperations;
  readonly plans: PlanState;
  readonly functions: FunctionLibrary;
  readonly skills: SkillLibrary;
  readonly definitionDeny: DefinitionDeny;
  readonly protection: Protection;
  readonly folders: FolderInstructions | null;
  readonly mcp: McpServers;
  readonly lsp: LanguageServers;
  readonly reviewing: ReviewerSwitch;
  readonly theme: { readonly theme: Theme; readonly problem: string | null };
  readonly resumed: Resume | null;
  readonly contextNotice: string | null;
  readonly branch: BranchWatch;
  readonly serverWrites: readonly Writes[];
  /** Why no plugin loads in this session, or null when they may. */
  readonly pluginsOff: string | null;
  readonly engineOptions: EngineOptions;
}

/** The sentence for a system on which no agent code runs, for this reason. */
export const cantWork = (why: string | null | undefined): string | null => why == null ? null : "The agent can't run any code here, so it can't do its work: " + why;

export class Session implements SessionParts {
  readonly home: string;
  readonly workspace: string;
  readonly trusted: boolean;
  /** A reload changes its models, and nothing else of it. */
  settings: Settings;
  /** As they were read at the start; the model profiles' keys are in their entries. */
  readonly secrets: Secrets;
  readonly bus: EventBus;
  readonly turns: TurnCounter;
  readonly clock: HostClock;
  readonly interactive: boolean;
  readonly permissions: PermissionEngine | null;
  readonly plans: PlanState;
  readonly functions: FunctionLibrary;
  readonly skills: SkillLibrary;
  readonly definitionDeny: DefinitionDeny;
  readonly protection: Protection;
  readonly folders: FolderInstructions | null;
  readonly agent: AgentDefinition | null;
  readonly files: FilePolicy;
  readonly proxy: EgressProxy;
  readonly mcp: McpServers;
  readonly lsp: LanguageServers;
  readonly builds: BuildOperations;
  readonly branch: BranchWatch;
  /** Spec 111: runs whisper-cli for dictation in the children's sandbox; its events carry the agent name `dictation`. */
  readonly dictationRunner: ProcessRunner;
  /** The children's private temp folder, which goes with the session. */
  readonly childTmp: string;
  readonly toolUpdates: Updates;
  readonly projectTools: ReadonlyMap<string, string> | null;
  readonly theme: Made["theme"];
  readonly resumed: Resume | null;
  readonly pluginsOff: string | null;
  // Set by sessionopen.ts, right after the session was made and before anyone has it.
  services!: ApiServices;
  pluginServices!: ApiServices;
  loop!: AgentLoop;
  hooks!: HookRunner;
  mounts!: MountStore;
  subagents: SessionSubagents | null = null;
  plugins: SessionPlugins | null = null;
  // Changed by a reload only.
  tools: ToolDefinitions;
  mcpSettings: McpSettings;
  /** The folders that the MCP and language servers may write, which no tool reads back. */
  serverWrites: readonly Writes[];
  /** Changed in `changingPrompt` only. */
  promptParts!: PromptParts;

  #contextNotice: string | null;
  readonly #made: Made;
  readonly #blocks = new Turnstile();
  readonly #prompt = new Mutex();
  readonly #switches = new Mutex();
  readonly #reloads = new Mutex();
  readonly #commandLoads = new Mutex();
  /** Set in what a load of the commands runs: a script that asks for the commands would wait for itself. */
  readonly #loadingCommands = new AsyncLocalStorage<true>();
  /** Work that belongs to no call or agent runs in the context the session was opened in. */
  readonly #asSession = AsyncLocalStorage.snapshot();
  #commands: { readonly runner: CommandRunner; readonly stamp: string } | null = null;
  /** The engines of commands and of code that is checked before it is saved. */
  readonly #scripts = new Set<AgentEngine>();
  /** How often they were stopped. */
  #stops = 0;
  readonly #providers = new Set<ModelProvider>();
  /** Those of subagents, with what each was made from, until they are closed. */
  readonly #lent = new Map<HttpProvider, Entry>();
  readonly #engineNotices = new Set<string>();
  /** Kept until a screen takes them; later ones reach it as events. */
  #startNotices: string[] | null = [];
  #mainTurns = 0;
  #pendingReload: (() => Promise<void>) | null = null;
  #closing: Promise<void> | null = null;

  constructor(m: Made) {
    this.#made = m;
    ({ home: this.home, workspace: this.workspace, trusted: this.trusted, settings: this.settings, secrets: this.secrets, bus: this.bus, turns: this.turns,
      clock: this.clock, interactive: this.interactive, permissions: this.permissions, plans: this.plans, functions: this.functions, skills: this.skills,
      definitionDeny: this.definitionDeny, protection: this.protection,
      folders: this.folders, agent: this.agent, files: this.files, proxy: this.proxy, mcp: this.mcp, lsp: this.lsp, builds: this.builds, branch: this.branch,
      dictationRunner: this.dictationRunner, childTmp: this.childTmp, toolUpdates: this.toolUpdates, projectTools: this.projectTools, theme: this.theme,
      resumed: this.resumed, pluginsOff: this.pluginsOff, tools: this.tools, serverWrites: this.serverWrites,
      contextNotice: this.#contextNotice } = m);
    this.mcpSettings = m.settings.mcp;
  }

  // ---- What it is

  get id(): string { return this.bus.session; }
  get logPath(): string { return this.#made.log.path; }
  /** Spec 206: where bodies are logged, when the current profile logs them. */
  get bodyLogPath(): string | null { return this.#current?.logBodies ? this.#made.bodies.path : null; }
  get offline(): boolean { return this.settings.offline; }
  get models(): ModelProfiles { return this.settings.models; }
  /** The name stays when a reload found the profile gone, as the session goes on with it. */
  get profile(): string | null { return this.#current?.name ?? null; }
  get #current(): ModelProfile | null { return this.#made.models.main?.profile ?? null; }
  /** Spec 066: a line about the model's context window, for the start or after /model, or null. */
  get contextNotice(): string | null { return this.#contextNotice; }
  /** The line about the action reviewer at the start, or null when there is none. */
  get reviewerLine(): string | null { const { now } = this.#made.reviewing; return now && describeReviewing(now); }
  /** Publishes a host event in the main agent's turn. */
  publish(type: HostType, body: Fields): void { this.bus.publish(this.turns.origin(), type, body); }

  /** Keeps a notice that comes while no screen listens. sessionopen.ts subscribes it first of all. */
  static keeping(): { readonly onEvent: (e: Event) => void; readonly kept: string[] } {
    const kept: string[] = [];
    return { kept, onEvent: e => { if (e.type === "session.log_notice") kept.push(asText(e.body["notice"])); } };
  }
  startNotices(kept: string[]): void { this.#startNotices = kept; }
  /** The notices published while the session opened, for whoever shows it; empty the second time. */
  takeStartNotices(): readonly string[] {
    const kept = this.#startNotices ?? [];
    this.#startNotices = null;
    return [...kept];
  }
  /** Subscribes a screen, and gives the notices from before for it to print: each is in the list or goes to the screen, never both. */
  showOn(screen: (e: Event) => void): readonly string[] {
    this.bus.subscribe(screen);
    return this.takeStartNotices();
  }

  // ---- Engines, providers and prompts, for every agent

  /** Why no agent code can run on this system, in a sentence for the user, or null when it can. */
  get cantWork(): string | null { return cantWork(this.#made.engineOptions.without); }
  engine(agent: string, turns: TurnCounter, profile: ProfileName, { bus = this.bus, ...o }: { bus?: EventBus; spare?: boolean } = {}): AgentEngine {
    return agentEngine(agent, this.settings.sandbox[profile], bus, turns.origin, { onNotice: this.engineNotice, ...this.#made.engineOptions, ...o });
  }
  /** What an engine misses is told once; each hook's run has an engine of its own. */
  readonly engineNotice = (notice: string): void => {
    if (this.#engineNotices.has(notice)) return;
    this.#engineNotices.add(notice);
    this.publish("session.log_notice", { notice });
  };
  provider(profile: string, turns: TurnCounter): ModelProvider {
    const e = this.#made.models.entry(profile), p = create(e.profile, this.bus, turns.origin, n => e.secrets.get(n), { bodies: this.#made.bodies, offline: this.offline });
    this.#lent.set(p, e);
    return p;
  }
  /** The profiles that an agent's requests go out with now: main's, also one that `/model` or a reload replaced during a request, and open subagents'. */
  profilesInUse(): ModelProfile[] {
    for (const p of this.#lent.keys()) if (p.closed) this.#lent.delete(p);
    return [this.loop.provider, this.loop.calling, ...this.#lent.keys()].flatMap(p => p instanceof HttpProvider ? [p.profile] : []);
  }
  instructionFiles(profile: string | null): readonly string[] { return this.#made.models.instructions(profile); }
  outdated(p: ModelProvider): boolean {
    const e = p instanceof HttpProvider ? this.#lent.get(p) : undefined;
    return e !== undefined && this.#made.models.outdated(e);
  }
  /** Keeps a provider of the main agent, to be closed with the session. */
  owns(p: ModelProvider): ModelProvider { this.#providers.add(p); return p; }

  readonly around: SessionParts["around"] = (block, who) => this.#blocks.enter(async () => {
    // A folder that can't be read costs the block nothing: it has the functions as they were read last.
    await this.functions.read().catch(() => {});
    return block();
  }, who);
  async prompt(profile: string | null, agent: AgentDefinition | null): Promise<readonly string[]> {
    const { context, userMd, tools } = this.promptParts, { files } = await this.readInstructions(profile);
    return SystemPrompt.build({ context, tools, files, userMd, saved: await this.#savedText(), agent, subagent: true });
  }
  /** @param wait whether the list of what deny-listed links lead to has to be up to date first */
  async readInstructions(profile: string | null, wait = true): Promise<InstructionFiles.Loaded> {
    if (wait) await this.#made.links.fresh(Cancel.current());
    return InstructionFiles.read(this.files, this.instructionFiles(profile));
  }
  /** The blocks of the main agent's prompt from these parts. */
  systemPrompt = async ({ context, tools, instructions: { files }, userMd }: PromptParts): Promise<readonly string[]> =>
    SystemPrompt.build({ context, tools, files, userMd, saved: await this.#savedText(), agent: this.agent });
  /** The saved functions' and the skills' part of a prompt, as they are now. */
  async #savedText(): Promise<string> { return await this.functions.prompt() + await this.skills.prompt(); }
  /** The build tools' and MCP servers' part of a prompt, as they are now. */
  async toolsText(): Promise<string> {
    return await SystemPrompt.tools(this.builds.list()) + (this.mcp.any ? await SystemPrompt.mcp(JSON.stringify(this.mcp.list())) : "");
  }
  /** What is wrong with a settings file, as the log may have it. */
  cleaned(message: string): string { return this.#made.models.cleaned(message); }
  /** Runs `body`, which changes `promptParts`, while nothing else does. */
  changingPrompt<T>(body: () => Promise<T>): Promise<T> { return this.#prompt.run(body); }
  get instructions(): InstructionFiles.Loaded { return this.promptParts.instructions; }

  // ---- Turns of the main agent

  /** One user turn, with the files that its @path mentions attached (spec 040). */
  turn(prompt: string, onDelta?: OnDelta): Promise<TurnResult> {
    return this.#main(() => this.loop.turn(prompt, { attach: () => this.mentions(prompt), ...onDelta && { onDelta } }));
  }
  /** A turn with the replies of the background subagents that finished (spec 054), or null when there are none. */
  async deliveryTurn(onDelta?: OnDelta): Promise<TurnResult | null> {
    if (!this.subagents?.deliveryPending) return null;
    return this.#main(() => this.loop.turn(AUTO_PROMPT, { auto: true, ...onDelta && { onDelta } }));
  }
  async #main<T>(turn: () => Promise<T>): Promise<T> {
    this.#mainTurns++;
    this.#made.links.turnStarts();
    try { return await turn(); }
    finally {
      const next = this.#pendingReload;
      if (--this.#mainTurns === 0 && next !== null) {
        this.#pendingReload = null;
        this.#startReload(next);
      }
    }
  }
  async mentions(prompt: string): Promise<Mentions.Result> {
    if (prompt.includes("@")) await this.#made.links.fresh(Cancel.current());
    return Mentions.attach(prompt, this.files, Mentions.budget(this.loop.provider.contextWindow), Cancel.current());
  }
  /** Tab completion for an @path word. */
  completeMention(word: string): Promise<string[]> { return Mentions.complete(word, this.files); }
  /**
   * /clear (spec 064): empties the main agent's conversation and its todo list, and forgets the skills it loaded. Files, the log, plan mode and subagents stay.
   * Gives the number of messages removed.
   */
  clear(): Promise<number> {
    return this.loop.clear(() => {
      this.plans.clearTodos("main");
      this.skills.forget("main");
    });
  }
  /** Spec 214 (D-252): no agent of this session sends another model request once `stop` says so. */
  gateRequests(stop: () => boolean): void { this.loop.requestGate = stop; }

  // ---- Models and modes

  /**
   * /model NAME: another profile for the rest of the session; the conversation is kept (D-032). With `now` (spec 171, D-207), when the main agent's request
   * waits to be sent again, the wait ends and the request goes to the new model at once. Says whether it did.
   */
  switchModel(name: string, now = false): Promise<boolean> {
    return this.#switches.run(async () => {
      if (this.#closing) throw new Error("the session is closed");
      const e = this.#made.models.entry(name), retried = await this.#runOn(e, now ? "retry" : null);
      await this.#switchInstructions(e.profile.name);
      return retried;
    });
  }
  /** Has the main agent's next request go out with this entry; with "retry" one that waits to be sent again too. Says whether one did. */
  async #runOn(e: Entry, during: "retry" | "reload" | null): Promise<boolean> {
    const { profile: p, secrets } = e, { models, bodies } = this.#made, provider = this.owns(create(p, this.bus, this.turns.origin, n => secrets.get(n),
      { bodies, clock: this.clock, offline: this.offline }));
    const notice = await provider.discoverContext();
    if (this.#closing) throw new Error("the session is closed");
    this.#contextNotice = notice;
    const now = during === "retry", retried = now && this.loop.useProviderNow(provider);
    if (!now) this.loop.useProvider(provider);
    models.main = e;
    // Spec 085: the new model's context window, so that the status line shows it at once.
    const c = this.loop.context();
    this.publish("session.model_changed", { profile: p.name, provider: provider.provider, model: provider.model, contextWindow: c.window,
      compactAtTokens: threshold(c), priceTier: c.priceTier > 0 ? c.priceTier : null, ...provider.cacheTtl !== null && { promptCacheTtl: provider.cacheTtl },
      ...p.logBodies && { bodyLog: bodies.path }, ...(retried || during === "reload") && { during } });
    return retried;
  }
  /**
   * Spec 267 (D-320): the model profiles and their keys as the files have them now, for /extensions reload. A mistake in them changes nothing. Gives what is to
   * be said, or null when the session has no files. Another list of instruction files is the caller's to read.
   */
  reloadModels(): Promise<ModelsReloaded | null> {
    return this.#switches.run(async () => {
      const { models } = this.#made;
      let read;
      try { read = models.read(); }
      catch (e) { if (e instanceof ConfigError) return { profiles: [], error: e.message }; throw e; }
      if (read === null) return null;
      const { said, next } = models.take(read);
      this.settings = { ...this.settings, models: models.profiles };
      if (next === null) return said;
      await this.#runOn(next, "reload");
      return { ...said, ...this.#contextNotice !== null && { notice: this.#contextNotice } };
    });
  }
  /** Spec 144: a profile with another instruction list gets a system prompt with its files; the next request then reads only the first two blocks from the cache. */
  #switchInstructions(profile: string): Promise<void> {
    return this.changingPrompt(async () => {
      const before = this.instructions.listed, next = this.instructionFiles(profile);
      if (next.length === before.length && next.every((n, i) => n === before[i])) return;
      const parts = { ...this.promptParts, instructions: await this.readInstructions(profile) };
      this.loop.system = await this.systemPrompt(parts);
      this.promptParts = parts;
      this.publish("instructions.changed", { ...instructionsEvent(parts.instructions), profile, before });
    });
  }
  /** The permission mode now (specs 042 and 069). */
  get mode(): Mode { return this.permissions?.mode ?? this.#made.startMode; }
  /** /mode NAME and Shift+Tab (spec 069); false when it already was that mode. Throws when a custom agent sets the mode. */
  switchMode(name: string, by: string): boolean { return this.plans.switchTo(modeOf(name), by); }

  // ---- What /todos, /processes, /checks, /reviewer, /lsp and /a-NAME do

  /** Spec 091: changes an agent's todo list for the user and tells the agent; says what changed. */
  changeTodos(agent: string, action: string, arg: string | null): string {
    if (agent !== "main" && !this.subagents?.list().some(a => a.name === agent)) throw new Error(`no agent ${agent} in this session`);
    return this.plans.userTodo(agent, action, arg);
  }
  get processes(): Started[] { return this.builds.started(); }
  /** Spec 164: the configured checks and their last results, or null when none are set. */
  describeChecks(): Line[] | null { return this.loop.checks?.describe() ?? null; }
  /** /checks on|off for this session; false when none are set. */
  checksOn(on: boolean): boolean {
    this.loop.checks?.turn(on, "user");
    return this.loop.checks !== null;
  }
  /** Spec 257: /reviewer on|off for this session. Throws when a reviewer that the settings name can't start. */
  switchReviewer(on: boolean): Switched { return this.#made.reviewing.turn(on, "user"); }
  /** Spec 072: the custom agents the user can start, by name, each with its description. */
  async customAgents(): Promise<Map<string, string>> {
    const all = (await Agents.find(this.home, this.workspace, this.trusted, this.definitionDeny)).filter(Agents.loads), out = new Map<string, string>();
    // One that isn't valid can't start; /extensions agents says why.
    for (const d of await Agents.readAll(all)) if (!(d instanceof ConfigError) && !out.has(d.name)) out.set(d.name, d.description);
    return out;
  }

  // ---- Questions that background subagents and plugins hold

  #holders(): Holding[] { return [this.subagents, this.plugins].filter(h => h !== null); }
  #holder(agent: string): Holding { return this.#holders().find(h => h.owns(agent)) ?? this.subagents ?? fails(`no subagent ${agent} in this session`); }
  /** The agents that hold a question for the user, oldest first. */
  held(): string[] { return this.#holders().flatMap(h => h.held()); }
  heldQuestions(): ReturnType<Holding["heldQuestions"]> { return new Map(this.#holders().flatMap(h => [...h.heldQuestions()])); }
  /** /answer NAME (spec 054). */
  answer(agent: string): Promise<boolean> { return this.#holder(agent).answer(agent); }
  /** The browser's answer (spec 099): null when it was taken, else why not. */
  answerWith(...a: Parameters<Holding["answerWith"]>): string | null { return this.#holder(a[0]).answerWith(...a); }
  answerRefusal(...a: Parameters<Holding["refusal"]>): string | null { return this.#holder(a[0]).refusal(...a); }

  // ---- Slash commands (spec 035), and code that is run once

  /** The commands, loaded on first use and again when a file in either folder changed (spec 175). */
  async commands(): Promise<CommandRunner> {
    if (this.#loadingCommands.getStore()) throw new Error("the commands are being loaded; a command's file can't ask for them");
    return this.#commandLoads.run(async () => {
      if (this.#closing) throw new Error("the session is closed");
      const { home, workspace, trusted } = this, project = trusted && ProjectFolder.loads(home, workspace, "commands"), signal = Cancel.current();
      const stamp = await inSlices(stamping("user", home, "commands", false)) +
        (project ? "\n\n" + await inSlices(stamping("project", workspace, "commands", false)) : "") + this.definitionDeny.version;
      if (this.#commands?.stamp === stamp) return this.#commands.runner;
      const stops = this.#stops, runner = await this.#loadingCommands.run(true, () =>
        CommandRunner.load({ home, workspace, trusted, deny: this.definitionDeny }, this.#runScript,
        this.bus, this.turns.origin, signal));
      // The last script may have been cut off: that isn't what is wrong with its file.
      if (signal?.aborted || stops !== this.#stops) throw new Interrupted("interrupted");
      this.#commands = { runner, stamp };
      return runner;
    });
  }
  /** After a change through the api: the next use reads the files again. */
  forgetCommands(): void { this.#commands = null; }
  readonly #runScript: RunScript = (name, js, checking) =>
    this.runOnce("command-" + name, js, checking === null ? this.services : quiet(this.services, checking, CHECKING));
  /** Runs code in an engine of its own with a subagent's limits; it ends with the call it is made in. */
  runOnce(agent: string, js: string, services: ApiServices): Promise<RunResult> {
    return this.#blocks.enter(async () => {
      const signal = Cancel.current();
      signal?.throwIfAborted();
      if (this.#closing) throw new Error("the session is closed");
      // Only now, as it starts a process.
      const engine = this.engine(agent, new TurnCounter(agent, this.turns), "subagent"), stop = (): void => engine.cancel();
      this.#scripts.add(engine);
      signal?.addEventListener("abort", stop);
      try { return await runJs(engine, js, services); }
      finally {
        signal?.removeEventListener("abort", stop);
        this.#scripts.delete(engine);
        engine.close();
      }
      // A block may wait for the commands that load.
    }, agent, !this.#loadingCommands.getStore());
  }
  /** Spec 079: loads a function's code once with every change refused and no hook, and gives `typeof NAME`. */
  readonly checkFunction = async (name: string, code: string, gate: PermissionGate): Promise<string> => {
    const r = await this.runOnce("function-" + name, `(function () {\n${code}\n;return typeof ${name};\n})()`,
      quiet(this.services, gate, "a function only loads to be checked; it changes nothing"));
    if (r.status !== "ok") throw new Error(r.error ?? r.status);
    return r.value ?? "";
  };
  /** Ends the commands that run or load now. */
  stopCommands(): void { this.#stops++; for (const e of this.#scripts) e.cancel(); }

  // ---- Reloads (spec 175, D-211)

  /**
   * Runs a reload that changes what blocks use: at once, or when the main turns that run now have ended, and once no agent's block runs. Gives those that it
   * waits for. A second one that waits for main takes the place of the first.
   */
  reloadWhenIdle(body: () => Promise<void>): string[] {
    const turns = this.#mainTurns > 0, waitsFor = [...new Set([...turns ? ["main"] : [], ...this.#blocks.inside])];
    if (turns) this.#pendingReload = body; else this.#startReload(body);
    return waitsFor;
  }
  #startReload(body: () => Promise<void>): void {
    // The body reports its own failure.
    void this.#asSession(() => this.#reloads.run(() => this.#blocks.alone(async () => { if (!this.#closing) await body(); }))).catch(() => {});
  }
  /** Ends when no reload runs any more. */
  reloaded(): Promise<void> { return this.#reloads.run(() => {}); }

  // ---- The end

  /** Stops the main agent's turn and every subagent for good: the program is ending, as its time is up or for another reason. */
  async stopWork(outOfTime = false): Promise<void> {
    if (outOfTime) this.loop.outOfTime = true;
    this.loop.cancel();
    await this.subagents?.stopAll();
  }
  /** Closes the session once; a second caller waits until the first has. */
  close(): Promise<void> { return this.#closing ??= this.#close(); }
  async #close(): Promise<void> {
    const { log, bodies, proxy, temp, runner, reviewing } = this.#made, failed: unknown[] = [];
    /** The rest still goes when one fails. */
    const close = async (step: () => unknown): Promise<void> => { try { await step(); } catch (e) { failed.push(e); } };
    this.#pendingReload = null;
    this.#made.links.close();
    this.branch.close();
    this.loop.cancel();
    this.stopCommands();
    // At once, as each turn that goes on costs money; its end is awaited below.
    const subagents = close(() => this.subagents?.close());
    await close(() => this.plugins?.close());
    // A reload under way ends before the servers and the log it reports to are gone. What it waits for ends when the servers close, so not for long.
    if (!await within(SYSTEM, END_MS, this.reloaded())) this.publish("extensions.reloaded", { by: "closing", prompt: false, changes: [],
      error: "the session closed during a reload" });
    await subagents;
    // The turn's own last events and its saved state.
    await within(SYSTEM, END_MS, this.loop.idle());
    // Background processes, before their proxy and temp folder go (spec 092).
    await close(() => this.builds.close());
    await close(() => reviewing.now?.helper?.close());
    await close(() => this.hooks.close());
    await close(() => this.lsp.close());
    await close(() => this.mcp.close());
    this.loop.engine.close();
    for (const p of this.#providers) await close(() => p.close());
    // A switch under way asks its server about the context window, which ended with its provider; what it says of that comes before the log goes.
    await within(SYSTEM, END_MS, this.#switches.run(() => {}));
    // So does what is said of commands that were loading.
    await within(SYSTEM, END_MS, this.#commandLoads.run(() => {}));
    await close(() => Promise.all([runner.end(), this.dictationRunner.end()]));
    await close(() => { stopProxy(proxy.address); return proxy.close(); });
    await close(() => temp.close());
    await close(() => bodies.close());
    await close(() => log.close());
    if (failed.length > 0) throw failed[0];
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}
const fails = (why: string): never => { throw new Error(why); };

/** The instructions.loaded and .changed events' fields. */
export const instructionsEvent = (l: InstructionFiles.Loaded): Fields => ({ listed: l.listed, files: l.files.map(f => f.name), missing: l.missing,
  refused: l.refused.map(({ path, reason }) => ({ path, reason })) });
/** Spec 144: the one line a switch prints: instructions: CLAUDE.md → docs/LOCAL-MODEL.md. */
export const instructionsLine = (before: readonly string[], after: readonly string[]): string =>
  `instructions: ${before.join(", ") || "none"} → ${after.join(", ") || "none"}`;
/**
 * What code gets that is only loaded to be checked, before the user has seen it: every change is refused, no hook runs, and there are no tools, servers or
 * planning. Its other calls go through the gate of the caller that asked to save it, never the session's.
 */
const quiet = ({ files, bus, origin, search, git = null, http = null }: ApiServices, gate: PermissionGate, why: string): ApiServices => ({
  files, bus, origin, search, git, http,
  gate: { precheck: op => gate.precheck?.(op) ?? null, decide: async op => changesState(op.kind) ? deny(why) : gate.decide(op) },
});
