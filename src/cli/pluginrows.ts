// The plugins' rows under the input (spec 128, D-167), `NAME · line`, by name, at most ui.pluginRows; when more have a line, the last row says so. A low window
// shows one, a very low one none, and there are none while the terminal asks a question. No key does anything with them.
import { oneLine } from "../agent/javatext.ts";
import type { Event } from "../events/bus.ts";
import { strip } from "../events/paths.ts";
import { asBool, asText } from "../net/jsonfields.ts";

export interface PluginRow { readonly name: string; readonly text: string; readonly tone: "normal" | "error" | "dim" }

export class PluginRows {
  readonly #lines = new Map<string, PluginRow>();
  #asking = 0;
  constructor(private readonly max: number) {}
  /** The lines that plugins showed while the session opened, before these rows followed the events. */
  seed(shown: Iterable<readonly [plugin: string, line: string]>): void {
    for (const [name, text] of shown) if (text !== "" && !this.#lines.has(name)) this.#lines.set(name, { name, text, tone: "normal" });
  }
  /** Takes an event in; true when the rows show something else. */
  onEvent({ type, body: b }: Event): boolean {
    const name = asText(b["plugin"]), set = (text: string, tone: PluginRow["tone"]): boolean => {
      const before = this.#lines.get(name);
      this.#lines.set(name, { name, text, tone });
      return before?.text !== text || before.tone !== tone;
    };
    switch (type) {
      case "plugins.display": { const line = asText(b["line"]); return line === "" ? this.#lines.delete(name) : set(line, "normal"); }
      case "plugins.failed": set("failed: " + asText(b["error"]), "error"); return true;
      case "plugins.unloaded": return this.#lines.delete(name);
      case "plugins.toggled":
        if (asBool(b["on"], true)) this.#lines.delete(name); else set("off" + (b["by"] === "host" ? ": " + asText(b["reason"]) : ""), "dim");
        return true;
      default: return false;
    }
  }
  asking(now: boolean): void { this.#asking = Math.max(0, this.#asking + (now ? 1 : -1)); }
  render(rows: number, width: number): PluginRow[] {
    const room = rows < 10 ? 0 : rows < 16 ? Math.min(1, this.max) : this.max;
    if (room === 0 || this.#asking > 0) return [];
    const all = [...this.#lines.values()].sort((a, b) => a.name < b.name ? -1 : 1), more = all.length - room + 1;
    const shown = all.length <= room ? all : [...all.slice(0, room - 1), { name: "", text: `+${more} more · /plugins`, tone: "dim" } as const];
    return shown.map(r => {
      const left = Math.max(10, width - 1) - (r.name === "" ? 0 : r.name.length + 3), t = oneLine(strip(r.text));
      return { ...r, text: t.length > left ? t.slice(0, Math.max(0, left - 1)) + "…" : t };
    });
  }
}
