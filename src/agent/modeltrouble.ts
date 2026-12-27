// Spec 171 (D-207): a failed model request in plain words, for the terminal, the browser and -p. It names the profile and the server (qwen3.5-9b-mlx at
// localhost:1234), says what happened per cause, and keeps the status or exception in parentheses for experts.
import type { Fields } from "../events/json.ts";
import { isBlank, strip } from "../events/paths.ts";
import { CHUNK } from "../events/slices.ts";
import { asBool, asInt, asText } from "../net/jsonfields.ts";
import { capital, cut, oneLine } from "./javatext.ts";

/** The reason of a request offline mode refused. */
export const OFFLINE = "offline";
/** The start of the reason of a request that the provider's safety filter refused; its stop reason follows. */
export const DECLINED = "declined: ";
/** The server's own words after the status, in a provider's message (… returned HTTP 404: no such model). */
const SAID = /returned HTTP [0-9]{3}: ([^]*?)(?: \(gave up after [0-9]+ attempts\))?(?=\u0085?$)/;

/** PROFILE at SERVER, or the one that is known; "the model" when neither is. */
export function who(profile: string | null, server: string | null): string {
  const p = isBlank(profile ?? "") ? null : profile, s = isBlank(server ?? "") ? null : server;
  return p !== null ? s !== null ? `${p} at ${s}` : p : s !== null ? "the model at " + s : "the model";
}
const STATUS: Readonly<Record<string, string>> = {
  429: "is rate limiting requests", 529: "is overloaded", 500: "had an internal error", 408: "timed out the request", 401: "refused the API key",
    403: "refused the API key",
  404: "doesn't know this model or address",
};
const CONNECTION: Readonly<Record<string, string>> = {
  ConnectException: "can't be reached; is the server running? (connection refused)",
  HttpConnectTimeoutException: "didn't accept a connection in time (HttpConnectTimeoutException)",
  HttpTimeoutException: "didn't answer within responseTimeout (HttpTimeoutException)",
};
/** What happened, after the name: isn't answering properly (HTTP 502). */
export function what(reason: string | null, message: string | null): string {
  const r = reason ?? "", after = (start: string): string | null => r.startsWith(start) ? r.slice(start.length) : null;
  const code = /^HTTP ([0-9]{3})$/.exec(r)?.[1];
  if (code !== undefined) {
    const words = said(message), n = Number(code);
    return `${STATUS[code] ?? (n >= 500 ? "isn't answering properly" : "refused the request")} (HTTP ` +
      `${n}${words === "" || n >= 500 || n === 429 ? "" : ": " + words})`;
  }
  const connection = after("connection: ");
  if (connection !== null) return Object.hasOwn(CONNECTION, connection) ? CONNECTION[connection]! : `can't be reached (${connection})`;
  // Spec 163: the egress proxy couldn't connect to the server.
  const unreachable = after("unreachable: ");
  if (unreachable !== null) return /^connection refused$/i.test(unreachable) ? CONNECTION["ConnectException"]! : `can't be reached (${unreachable})`;
  const declined = after(DECLINED);
  if (declined !== null) return `declined to answer (stop reason: ${declined})`;
  if (r === OFFLINE) return "isn't allowed in offline mode, which reaches only models on this machine or a private IP address, and hosts an allow rule names";
  if (r === "stalled") return "stopped sending for longer than responseTimeout (stream stalled)";
  if (r.startsWith("stream")) return `cut the reply off (${after("stream: ") ?? "stream error"})`;
  return r === "" ? "failed" : `failed (${r})`;
}
/** The server's words in a provider's message, cut to one short line; empty when there are none. Of a page that a server sent, its start is enough. */
export const said = (message: string | null): string => cut(oneLine(strip(SAID.exec(strip((message ?? "").slice(0, CHUNK)))?.[1] ?? "")), 80);

const name = (body: Fields): string => who(asText(body["profile"]), asText(body["server"]));
const happened = (body: Fields): string => what(asText(body["reason"]), asText(body["message"]));
/** The cause of a model.retry or model.error body: qwen at localhost:1234 isn't answering properly (HTTP 502). */
export const cause = (body: Fields): string => `${name(body)} ${happened(body)}`;
/** Spec 186: the cause's short form for a narrow waiting line, the name and the status only: qwen at localhost:1234 (HTTP 502). */
export const shortCause = (body: Fields): string => `${name(body)} (${status(body)})`;
/** The status for experts at the end of `what`, without its parentheses; `what` itself when it has none. */
export function status(body: Fields): string {
  const w = happened(body), open = w.lastIndexOf(" (");
  return w.endsWith(")") && open >= 0 ? w.slice(open + 2, -1) : w;
}
/** Seconds, rounded up: 2 s. */
export const seconds = (ms: number): string => `${Math.max(0, Math.trunc((ms + 999) / 1000))} s`;
/** A model.retry as one line: …; trying again in 2 s (attempt 3 of 5); a wait the server asked for says so. */
export const retryLine = (body: Fields): string =>
  `${cause(body)}; trying again in ${seconds(asInt(body["waitMs"]))}${asBool(body["fromServer"]) ? ", as it asks" : ""} (attempt ${asInt(body["attempt"])} ` +
    `of ${asInt(body["attempts"])})`;
/** A model.error that ended a turn, as a sentence. An error that no request caused (a missing key) is its own message. */
export function failed(body: Fields): string {
  if (!("reason" in body)) {
    const m = strip(asText(body["message"], "the model failed"));
    return m === "" ? "The model failed." : capital(m) + (m.endsWith(".") ? "" : ".");
  }
  const n = "attempts" in body ? asInt(body["attempts"]) : 1;
  return cause(body) + (n > 1 ? `, after ${n} attempts.` : ".");
}
