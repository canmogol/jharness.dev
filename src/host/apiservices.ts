// What the api needs of a session, and the small interfaces that the agent loop implements for it. A service that is null isn't there: the methods that
// need it say so.
import type { EventBus, Origin } from "../events/bus.ts";
import type { Fields } from "../events/json.ts";
import type { CodeEdits } from "../lsp/codeedits.ts";
import type { McpServers } from "../mcp/mcpservers.ts";
import type { HttpOperations } from "../net/httpoperations.ts";
import type { BuildOperations } from "../process/buildoperations.ts";
import type { GitOperations } from "../process/gitoperations.ts";
import type { Search } from "../process/search.ts";
import type { FilePolicy } from "../security/filepolicy.ts";
import type { Kind } from "../security/operation.ts";
import type { PermissionGate } from "../security/permissions.ts";
import type { Checkpoints } from "./checkpoints.ts";
import type { Planning } from "./planning.ts";

export interface ApiServices {
  readonly files: FilePolicy;
  readonly gate: PermissionGate;
  readonly bus: EventBus;
  /** Who runs, and in which turn; asked once for each call. */
  readonly origin: () => Origin;
  readonly search: Search;
  /** Null where no deny-listed link can come up unseen, or nobody keeps the list of where they lead. */
  readonly links?: Links | null;
  /** Null when git isn't installed. */
  readonly git?: GitOperations | null;
  /** Null when changes aren't saved for /undo. */
  readonly checkpoints?: Checkpoints | null;
  readonly builds?: BuildOperations | null;
  readonly http?: HttpOperations | null;
  /** Null inside a subagent, which starts no others (spec 026). */
  readonly subagents?: Subagents | null;
  /** Null where no hooks run, such as inside a hook (spec 034). */
  readonly hooks?: Hooks | null;
  readonly planning?: Planning | null;
  readonly mcp?: McpServers | null;
  /** Null where api.code isn't available, such as in hooks and plugins (spec 180). */
  readonly code?: CodeEdits | null;
  /** Spec 248: this agent's own results that were let go. Its loop sets it; plugins, hooks, commands and other agents don't have it. */
  readonly oldResults?: OldResults | null;
  /** How long the end of a run waits for a call that is `heard` out; 30 seconds when it isn't given. */
  readonly heardMs?: number;
}

/** Spec 254: keeps the file policy's list of what deny-listed links lead to. */
export interface Links {
  /** Whether something may have brought a link since the workspace was last searched for them. */
  readonly stale: boolean;
  /** Says so. */
  changed(): void;
  /** Waits until the list has all that is there by now, or until `signal` ends. */
  fresh(signal?: AbortSignal): Promise<void>;
}

/** Gives the whole text of one of the agent's results that a note stands for, or throws what to tell the agent. */
export interface OldResults { get(n: number): string }

/** How a call ended. */
export type Status = "ok" | "error" | "denied" | "blocked";
/**
 * JS hooks around every api call (spec 034, D-022, D-073). They only tighten: one can block a call before the permission gate sees it, never approve one.
 * The run's clock stands still while they run. When the run ends meanwhile, nobody waits for them any more; `Cancel.current()` tells them.
 */
export interface Hooks {
  /** Before the gate: null to go on, or why a hook blocked the call. */
  preTool(agent: string, api: string, kind: Kind, summary: string, detail: Fields): Promise<string | null>;
  /**
   * After the call ran, failed or was denied; hooks observe, and may leave a message for the step's result (spec 164).
   *
   * @param said the summary for a project's hooks, where it says too much of the user's own (spec 270)
   */
  postTool(agent: string, api: string, kind: Kind, summary: string, status: Status, result: string | null, error: string | null, said?: string): Promise<void>;
}

/**
 * Runs api.spawnAgent requests and answers api.models (spec 026). An error's message goes to the agent. The calls come as the caller: `Caller.current()` is its
 * name and `Cancel.current()` ends with its run, so an agent that goes on in the background must be started outside both.
 */
export interface Subagents {
  /** Runs a subagent on the request's task and returns the result as JSON. */
  spawn(request: Fields): Promise<string>;
  /** The model profiles a subagent may run with, as JSON. */
  models(): string | Promise<string>;
  /** This session's subagents, as a JSON array. */
  agents(): string | Promise<string>;
  /** Stops a running background subagent, or closes an idle one (spec 148). */
  stopAgent(name: string): Promise<string>;
  /** Spec 080: a new turn in an idle subagent's conversation. */
  message(request: Fields): Promise<string>;
}
