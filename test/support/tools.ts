import { EventBus, type Event } from "../../src/events/bus.ts";
import * as Timeouts from "../../src/config/timeouts.ts";
import type { Fields } from "../../src/events/json.ts";
import { BuildOperations, type BuildOptions } from "../../src/process/buildoperations.ts";
import type { ChildSandbox } from "../../src/process/childsandbox.ts";
import { Executable } from "../../src/process/executables.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { ProcessRunner, type ProcessResult } from "../../src/process/runner.ts";
import { parse, type Source, type ToolDefinition } from "../../src/process/tooldefinition.ts";
import { defaults, type ToolDefinitions } from "../../src/process/tooldefinitions.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { boxOf } from "./git.ts";
import { dir, temp } from "./help.ts";
import { failure, main } from "./sandbox.ts";

/** A definition from an object, as in a file. */
export const defined = (d: object, name = "t", source: Source = "user", hash = "h"): ToolDefinition =>
  parse(name, JSON.stringify(d), source, name + ".json", hash);
export const definitions = (...ds: ToolDefinition[]): ToolDefinitions => ({ tools: new Map(ds.map(d => [d.name, d])), errors: new Map(), project: [] });
/** Tools found on PATH, though they aren't there: name to path. */
export const found = (all: Record<string, string>): Map<string, Executable> => new Map(Object.entries(all).map(([n, p]) => [n, new Executable(n, p)]));

export interface ToolSetup extends Partial<Omit<BuildOptions, "runner" | "workspace">> {
  readonly ws?: string;
  readonly sandbox?: ChildSandbox;
  readonly events?: Event[];
}
export interface Tools {
  readonly ops: BuildOperations;
  readonly runner: ProcessRunner;
  readonly ws: string;
  readonly home: string;
  /** The message a check of the request ends in. */
  fails(tool: string, req: Fields): Promise<string>;
}
export async function tools({ ws = dir(temp(), "ws"), home = dir(temp(), "home"), sandbox, events = [], ...o }: ToolSetup = {}): Promise<Tools> {
  const bus = new EventBus("s-tools");
  bus.subscribe(e => { events.push(e); });
  const runner = new ProcessRunner(bus, () => main, 30_000, sandbox ?? await boxOf(ws));
  const ops = new BuildOperations({ runner, workspace: new Workspace(ws), timeouts: Timeouts.DEFAULTS, trusted: true, tools: defaults(), onPath: new Map(),
    home, ...o });
  return {
    ops, runner, ws, home,
    fails: async (tool, req) => {
      const e = await failure(() => ops.check(tool, req));
      if (!(e instanceof OperationException)) throw e;
      return e.message;
    },
  };
}
export const ended = (exitCode: number, output: string, more: Partial<ProcessResult> = {}): ProcessResult =>
  ({ exitCode, output, truncated: false, full: output, fullTruncated: false, timedOut: false, durationMs: 5, unlisted: [], ...more });
