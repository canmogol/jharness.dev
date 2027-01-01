import type { Fields } from "../events/json.ts";

export type { Fields };

/**
 * What an api call does. build: a Maven, Gradle or npm run (spec 013), which runs the project's own build code. network: a
 * connection through the egress proxy that no rule decided (spec 011). http: a GET or HEAD, or an api.fetch (spec 016), which
 * the network rules alone decide; http-write: a POST, PUT, PATCH or DELETE. agent: an api.spawnAgent (spec 026), whose own calls
 * are decided one by one. session: the agent's own state (spec 036): its todo list, or a plan it proposes. mcp: a tool call
 * (spec 037); the server may do anything, so it asks. delete: an api.deleteFolder (spec 056), asked even in accept-edits mode.
 * config: a change to the user's JHarness setup (spec 069), always asked.
 */
export const KINDS = [
  "read", "write", "git-read", "git-write", "emit", "build", "network", "http", "http-write", "agent", "session", "mcp", "delete", "config",
] as const;
export type Kind = typeof KINDS[number];

const CHANGES: ReadonlySet<Kind> = new Set<Kind>(["write", "git-write", "build", "http-write", "mcp", "delete", "config"]);
/** True for kinds that change state and need approval by default (D-010). */
export const changesState = (k: Kind): boolean => CHANGES.has(k);

/** An api call waiting for a permission decision. */
export interface Operation {
  /** The method, e.g. writeFile or git. */
  readonly api: string;
  readonly kind: Kind;
  /** One line for a person, e.g. "write src/App.java (1,204 bytes)". */
  readonly summary: string;
  /** Structured detail for events and approval prompts. */
  readonly detail: Fields | null;
}
/**
 * Whether the question takes only yes or no, never "always": a change to the user's setup (spec 069), a plan (spec 036), or a
 * plugin's call (spec 128, D-167), whose saved rule would also allow the agent.
 */
export const yesNoOnly = (op: Operation): boolean =>
  op.kind === "config" || op.api === "proposePlan" || op.detail?.["yesNoOnly"] === true;
/** What stands for the summary wherever an agent or a plugin reads it: where the summary says more than they may know, its `told`. */
export const told = ({ summary, detail }: Pick<Operation, "summary" | "detail">): string => { const t = detail?.["told"]; return typeof t === "string" ? t : summary; };
/** The summary for an event, and beside it what plugins get in its place. */
export const summaries = (op: Pick<Operation, "summary" | "detail">): Fields => ({ summary: op.summary, ...told(op) !== op.summary && { told: told(op) } });
