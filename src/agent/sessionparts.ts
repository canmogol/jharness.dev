// What subagents and plugins get of the session, and what the session needs of them. Their runners are made through the two factories in the session's options.
import type { AgentEngine, RunResult } from "../engine/agentengine.ts";
import type { Settings } from "../config/settings.ts";
import type { Secrets } from "../config/secrets.ts";
import type { ProfileName } from "../config/sandboxsettings.ts";
import type { EventBus } from "../events/bus.ts";
import type { HostClock } from "../events/clock.ts";
import type { ApiServices, Subagents } from "../host/apiservices.ts";
import type { ModelProvider, OnDelta } from "../llm/modelprovider.ts";
import type { Operation } from "../security/operation.ts";
import type { Answer, PermissionEngine, Prompter, Reply } from "../security/permissions.ts";
import type { AgentDefinition } from "./agentdefinition.ts";
import type { AgentLoop } from "./agentloop.ts";
import type { ExtensionChange } from "./extensionchange.ts";
import type { Places } from "./extensionfiles.ts";
import type { FolderInstructions } from "./folderinstructions.ts";
import type { FunctionLibrary } from "./functionlibrary.ts";
import type { PlanState } from "./planstate.ts";
import type { Plugin } from "./pluginlibrary.ts";
import type { SkillLibrary } from "./skilllibrary.ts";
import type { TurnCounter } from "./turncounter.ts";
import type { TurnResult } from "./turnstop.ts";
import type { DefinitionDeny } from "./denieddefinitions.ts";
import type { Held } from "./heldquestions.ts";

/** The session as its subagents and plugins see it. */
export interface SessionParts extends Places {
  readonly settings: Settings;
  /** The deny lists that decide which definitions load. */
  readonly definitionDeny: DefinitionDeny;
  readonly secrets: Secrets;
  readonly bus: EventBus;
  /** The main agent's; a subagent's follows it. */
  readonly turns: TurnCounter;
  /** Null in a session with a fixed gate. */
  readonly permissions: PermissionEngine | null;
  /** Whether a person can answer a held question. */
  readonly interactive: boolean;
  readonly clock: HostClock;
  readonly plans: PlanState;
  readonly functions: FunctionLibrary;
  readonly skills: SkillLibrary;
  /** Null when folder instructions are off. */
  readonly folders: FolderInstructions | null;
  /** The custom agent that main runs as, whose tools bind its subagents too. */
  readonly agent: AgentDefinition | null;
  /** The model profile now, which /model changes; null in a session that was given a provider (a replay). */
  readonly profile: string | null;
  /** The main agent's services and loop. Not there yet while a runner is made: ask for them when a subagent starts. */
  readonly services: ApiServices;
  readonly loop: AgentLoop;
  /** What plugins' calls go through (spec 128): the session's own gate, not what a custom agent narrowed, with hooks, planning and MCP. */
  readonly pluginServices: ApiServices;

  /** An engine with a sandbox profile's limits; the caller closes it. Its runs' events go to `bus`, the session's unless one is given. */
  engine(agent: string, turns: TurnCounter, profile: ProfileName, o?: { readonly bus?: EventBus; readonly spare?: boolean }): AgentEngine;
  /** A client of its own for a model profile, whose events carry that agent's name; the caller closes it. */
  provider(profile: string, turns: TurnCounter): ModelProvider;
  /** Spec 144: the instruction files of a profile, which a subagent keeps. */
  instructionFiles(profile: string | null): readonly string[];
  /** Whether /extensions reload brought another address, model or key for the profile that this client of `provider` was made from (spec 267). */
  outdated(p: ModelProvider): boolean;
  /** The blocks of the system prompt for a subagent on a model profile, as they are now. */
  prompt(profile: string | null, agent: AgentDefinition | null): Promise<readonly string[]>;
  /** For each agent's `loop.around`: has the saved functions read before each block, and keeps blocks and reloads apart. `who` is the agent, "main" unless given. */
  around(block: () => Promise<RunResult>, who?: string): Promise<RunResult>;
}

/** Agents whose questions may be held until the user has time for them: background subagents and plugins. */
export interface Holding {
  /** Whether it is one of them. */
  owns(agent: string): boolean;
  /** A question that the egress proxy asks for this agent's connection; `settled` says whether another answer has allowed it by now. */
  networkQuestion(agent: string, op: Operation, real: Prompter, settled?: () => boolean): Promise<Reply>;
  /** Each held question in full, by agent, oldest first (spec 099). */
  heldQuestions(): Map<string, Held>;
  /** The agents that hold one, those whose question is being asked now too (spec 054). */
  held(): string[];
  /** /answer NAME: asks its held question now, and ends once it was answered; false when it holds none. */
  answer(agent: string): Promise<boolean>;
  /** The browser's answer to the question `id` of heldQuestions: null when it was taken, else why not (spec 120). */
  answerWith(agent: string, id: string, a: Answer): string | null;
  /** Why the browser's answer to that question can't be taken now, or null. */
  refusal(agent: string, id: string): string | null;
}

/** One subagent for /agents (specs 027, 131, 140). */
export interface SubagentInfo {
  readonly name: string;
  readonly task: string;
  readonly customAgent: string;
  readonly model: string;
  readonly modelId: string;
  readonly background: boolean;
  /** running, waiting, or how it ended. */
  readonly status: string;
  readonly steps: number;
  readonly durationMs: number;
  readonly open: boolean;
  readonly mode: string;
  readonly current: string;
  readonly replyLine: string;
}
export interface SessionSubagents extends Subagents, Holding {
  list(): SubagentInfo[];
  /** The api methods its custom agent allows, or null for all. */
  tools(agent: string): ReadonlySet<string> | null;
  /** The replies of background subagents that finished since the main agent's last turn, once each; "" for none. */
  drainFinished(): string;
  /** Whether one finished and its reply hasn't reached the main agent yet (spec 054). */
  readonly deliveryPending: boolean;
  /** Headless runs: ends when a reply is ready (true) or none is running (false). */
  awaitFinished(): Promise<boolean>;
  /** Called when a background subagent finishes. */
  onFinished: () => void;
  /** /a-NAME TASK (spec 072). Gives the subagent's name. */
  startForUser(agent: string, task: string): Promise<string>;
  /** A finished one's reply, or null while it runs. */
  reply(name: string): string | null;
  /** A message of the user's to an idle one (spec 032). */
  talk(name: string, message: string, onDelta?: OnDelta): Promise<TurnResult>;
  /** Esc while the user talks to it. */
  interrupt(name: string): void;
  /** The one the user switched to, or null. */
  attend(name: string | null): void;
  isOpen(name: string): boolean;
  /** The background ones still running, which /undo and /rewind wait for. */
  running(): string[];
  /** /stop NAME; false when none with that name runs. */
  stop(name: string): Promise<boolean>;
  stopAll(): Promise<string[]>;
  /** /close NAME, and /close idle (spec 148). */
  closeByUser(name: string, reason: string): string;
  closeIdleByUser(reason: string): string[];
  /** At the session's end: stops and closes all, and ends once none runs any more. */
  close(): Promise<void>;
}
export type SubagentsFactory = (s: SessionParts) => SessionSubagents;

/** One plugin for /plugins and the browser (spec 128). */
export interface PluginInfo {
  readonly name: string;
  readonly scope: string;
  readonly description: string;
  readonly status: string;
  readonly tools: readonly string[];
  readonly events: readonly string[];
  readonly runs: number;
  readonly allowed: number;
  readonly asked: number;
  readonly refused: number;
  readonly calls: readonly unknown[];
  readonly waiting: string;
  readonly line: string;
  readonly rows: readonly unknown[];
  readonly actions: readonly unknown[];
  readonly error: string;
}
/** How a plugin is after api.savePlugin (spec 268); `error` is why it isn't loaded, or what its first run failed with. */
export interface Started { readonly state: "started" | "starting" | "off" | "not loaded"; readonly error?: string }
export interface SessionPlugins extends Holding {
  list(): PluginInfo[];
  /** Folders that didn't load, by shown path, and why. */
  readonly errors: ReadonlyMap<string, string>;
  /** Spec 175: folders on disk that differ from what runs. */
  pending(): Promise<ExtensionChange[]>;
  reload(by: string): Promise<ExtensionChange[]>;
  /** The same for one plugin alone, and only when its files are these. */
  reloadOne(plugin: Plugin, by: string): Promise<Started>;
  /** The files of a plugin that is loaded, as they were then. */
  running(name: string): Plugin | null;
  /** The user picks an action: the text to put in the input for a `send` action, null for one that runs. */
  pick(name: string, action: string, by: string): string | null;
  toggle(name: string, on: boolean, by: string): void;
  /** Ends when every plugin has run what it was given (true), or after `ms`. */
  awaitIdle(ms: number): Promise<boolean>;
  close(): Promise<void>;
}
export type PluginsFactory = (s: SessionParts) => Promise<SessionPlugins>;
