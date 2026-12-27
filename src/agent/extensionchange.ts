// Spec 175 (D-211): one extension that differs between disk and what the session runs, or what a reload did with it.
import { capital } from "./javatext.ts";

export interface ExtensionChange {
  /** plugins, mcp, tools, hooks, instructions, commands or statusline. */
  readonly kind: string;
  readonly name: string;
  /** user or project; empty when the kind has none. */
  readonly scope: string;
  readonly what: "added" | "changed" | "removed" | "broken" | "untrusted" | "unconfirmed" | "start-only";
  /** Why it is broken or what holds it back; empty otherwise. */
  readonly detail: string;
}
const SINGULAR: Readonly<Record<string, string>> = {
  plugins: "plugin", mcp: "MCP server", tools: "tool", hooks: "hook", instructions: "instruction file", commands: "command", statusline: "status line script",
};
/** The kind's word for one: plugin, MCP server. */
export const singular = (kind: string): string => Object.hasOwn(SINGULAR, kind) ? SINGULAR[kind]! : kind;
/** The command that picks it up. */
export const command = (kind: string): string => kind === "plugins" ? "/plugins reload" : "/extensions reload";
const who = (c: ExtensionChange): string => `${singular(c.kind)} ${c.name}${c.scope === "" ? "" : ` (${c.scope})`}`;
/** Plugins and MCP servers run, so a reload restarts them. */
const runs = (c: ExtensionChange): boolean => c.kind === "plugins" || c.kind === "mcp";

/** Before a reload: what is on disk but not running, and what picks it up. */
export function pending(c: ExtensionChange): string {
  const cmd = command(c.kind), w = who(c), W = capital(w);
  switch (c.what) {
    case "added": return `New ${w} added after start, not loaded yet; ${cmd} loads it.`;
    case "changed": return `Changed ${w} since it loaded; ${cmd}${runs(c) ? " restarts it." : " loads it again."}`;
    case "removed": return `Removed ${w} from disk, still running; ${cmd} stops it.`;
    case "broken": return `${W} can't load: ${c.detail}. Fix it, then ${cmd}.`;
    case "untrusted": return W + " isn't loaded: this project isn't trusted.";
    case "unconfirmed": return W + " is new or changed since you confirmed the project's tools; restart jharness here to review it.";
    case "start-only": return `${W} changed since start; ${singular(c.kind)}s load only at start, so restart jharness to use it.`;
  }
}
/** After a reload: what it did. */
export function done(c: ExtensionChange): string {
  const w = who(c);
  switch (c.what) {
    case "added": return `new ${w}, loaded`;
    case "changed": return `changed ${w}${runs(c) ? ", restarted" : ", loaded again"}`;
    case "removed": return `removed ${w}, stopped`;
    case "broken": return `${w} didn't load: ${c.detail}`;
    case "untrusted": return w + " not loaded: this project isn't trusted";
    case "unconfirmed": return w + " not loaded: new or changed since you confirmed the project's tools; restart jharness here to review it";
    case "start-only": return `${w} changed; ${singular(c.kind)}s load only at start: restart jharness to use it`;
  }
}
