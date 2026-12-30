// The action reviewer behind a System One server (spec 038, D-031): any server that speaks POST /v1/systemone. Another status than
// 200, a timeout, a server that can't be reached and an answer without a usable noul are failures, which follow onError.
import type { ReviewerSettings } from "../config/reviewersettings.ts";
import type { BodyLog } from "../events/bodylog.ts";
import { NONE } from "../events/bodylog.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { parse } from "../events/json.ts";
import type { Header } from "./conn.ts";
import { cut, DecisionReviewer, Failure, MAX_REQUEST_CHARS } from "./decisionreviewer.ts";
import { client, CONNECT_TIMED_OUT, limited, TimedOut, type HttpRequest } from "./httpclient.ts";
import { at } from "./jsonfields.ts";

/** Far more than an answer's few hundred bytes, and little enough to be read in one go. */
const MAX_ANSWER = 64 * 1024;
interface Options {
  readonly settings: ReviewerSettings;
  /** The bearer token, or null for a server without one. */
  readonly apiKey: string | null;
  readonly bus: EventBus;
  readonly origin: () => Origin;
  readonly workspace: string;
  readonly requests?: ReadonlyMap<string, string>;
  /** With --log-model-bodies (spec 206), where each request and answer is logged, without the key. */
  readonly bodies?: () => BodyLog | null;
}
export function systemOneReviewer({ settings, apiKey, bus, origin, workspace, requests, bodies }: Options): DecisionReviewer {
  // Made here, so that its connections are the session's own, whichever agent's action is reviewed.
  const http = client(), { timeout } = settings;
  const headers: Header[] = [["Content-Type", "application/json"], ["Accept", "application/json"], ...apiKey === null ? []
    : [["Authorization", "Bearer " + apiKey] as const]];
  return new DecisionReviewer(settings, {
    summary: op => op.summary, sendsDetail: true,
    texts: (main, task) => [cut(main, MAX_REQUEST_CHARS), task === null ? null : cut(task, MAX_REQUEST_CHARS)],
    async send(body) {
      const r: HttpRequest = { method: "POST", url: settings.url!, headers, body };
      const log = await bodies?.()?.request({ agent: origin().agent, profile: "reviewer", attempt: 1, method: r.method, url: r.url, headers, body,
        secrets: apiKey === null ? [] : [apiKey] }) ?? NONE;
      let status: number, text: string;
      try {
        [status, text] = await limited(timeout, undefined, async signal => {
          const a = await http.send(r, signal);
          log.received(a.status, a.headers);
          const { bytes } = await a.body.take(MAX_ANSWER);
          log.bytes(bytes);
          return [a.status, bytes.toString("utf8")];
        });
      } catch (e) {
        const why = failure(e as Error, timeout);
        await log.ended("error", why);
        throw new Failure(why);
      }
      await log.ended("complete");
      if (status !== 200) throw new Failure(`HTTP ${status}${detailOf(text)}`);
      try { return parse(text); } catch { throw new Failure("its answer is not JSON"); }
    },
  }, bus, origin, workspace, requests);
}
/** Why a request failed: a timeout says so, one while connecting too; anything else names the cause. */
export const failure = (e: Error, timeout: number): string => e instanceof TimedOut || e.message === CONNECT_TIMED_OUT ? `no answer within ${timeout} ms`
  : `cannot reach it: ${e.message || e.name}`;
/** The error's detail, when the answer has one as text; else the status alone says enough. */
function detailOf(text: string): string {
  try {
    const d = at(parse(text), "detail");
    return typeof d === "string" ? ": " + cut(d, 200) : "";
  } catch { return ""; }
}
