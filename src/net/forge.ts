// One git host product's pull request API (specs 172 and 200, D-208). forges.ts picks the adapter from the remote's host;
// forgeclient.ts sends what the adapter builds, through the session's proxy, and shapes the answer. An adapter knows only its own
// API: URL shapes, the API's address, the auth header, the bodies and the answers' words.
//
// The token is the git host's, picked by `target`. It is sent only to `api` and `readBase`, which an adapter derives from the git
// host by a fixed rule (the same host, or a fixed API host for a known one), never from a project, an answer or a redirect; the
// client refuses a request whose address isn't that API's.
import { asText } from "./jsonfields.ts";
import type { HostKind } from "../config/gitsettings.ts";
import type { Target } from "../config/gitcredentials.ts";
import { withoutSlashes, strip } from "../events/paths.ts";
import type { Header } from "./conn.ts";
import type { GitRemote } from "./gitremote.ts";
import type { HttpRequest } from "./httpclient.ts";
import type { Listed, PullView } from "./pullview.ts";

/** A repository on a git host, as an adapter found it in a remote's URL. */
export interface ForgeRepo {
  /** In lower case, with a port when its web server isn't on 443; whatever host the API is on, the token and git.hosts are keyed by it. */
  readonly host: string;
  /** OWNER, REPO; for GitLab GROUP, SUBGROUP..., PROJECT; for Bitbucket Data Center PROJECT, REPO without scm. */
  readonly path: readonly string[];
}
export function forgeRepo(host: string, path: readonly string[]): ForgeRepo {
  if (path.length < 2) throw new RangeError("a repository path has at least two parts");
  return { host, path };
}
export const fullName = (r: ForgeRepo): string => r.path.join("/");
/**
 * What git.credentials matches: HOST/OWNER/REPO for a two-part path, and HOST/GROUP (then HOST) for a longer one, so that a
 * subgroup's project never takes a sibling's token.
 */
export const target = ({ host, path }: ForgeRepo): Target => ({ host, owner: path[0]!, repo: path.length === 2 ? path[1]! : null });

/** The pull request to open; the names in it are checked before. */
export interface Proposal { readonly title: string; readonly body: string | null; readonly base: string; readonly head: string; readonly draft: boolean }
export interface Opened { readonly number: number; readonly url: string; readonly draft: boolean }
/** A refused request: the answer, as it is and as text, and what was asked. */
export interface Refusal { readonly status: number; readonly answer: unknown; readonly raw: string; readonly repo: ForgeRepo; readonly proposal: Proposal;
  readonly source: string }
/** One GET that follows a view: a name for `read`, and the path with its query under the read base. */
export interface Call { readonly name: string; readonly path: string }

export * from "./jsonfields.ts";

export interface Forge {
  /** As git.hosts names it. */
  readonly kind: HostKind;
  /** For messages: GitHub, GitLab. */
  readonly product: string;
  /** What the product calls it, and how it writes a number. */
  readonly noun: "pull request" | "merge request";
  readonly mark: "#" | "!";
  /** The hosts it serves without a git.hosts entry. */
  readonly hosts: readonly string[];
  /** The repository that a remote names; a RangeError names the remote shapes this product needs. */
  repository(remote: GitRemote): ForgeRepo;
  /** The API's base for this repository's host. */
  api(repo: ForgeRepo): string;
  /** Why a draft can't be opened and what to do instead; null when it can. */
  readonly noDrafts: string | null;
  /** What the result says when a draft was asked for and the server, too old for them, opened another. */
  readonly draftDropped?: string;
  /** The token's permissions, short, for a refused token. */
  readonly permissions: string;
  /** One sentence on what the token needs, for the message that says how to map one. */
  readonly tokenNeeds: string;
  /** The Authorization value that git sends with this host's token over https. */
  gitAuthorization(token: string): string;
  /** Where the token goes in a request. */
  auth(token: string): Header;
  /** The request that opens it, under `api`, without the token. */
  request(api: string, repo: ForgeRepo, p: Proposal): HttpRequest;
  /** What a successful answer says; null when `status` isn't this API's success. */
  opened(status: number, answer: unknown, p: Proposal): Opened | null;
  /** A refusal in words: the product's reason, with a hint for the usual cases. Names the token's key, never the token. */
  refused(r: Refusal): string;
  /** The product's words in an answer that refuses, or the body cut short. */
  reason(answer: unknown, raw: string): string;

  // --- Reading

  /** The base every read is under, on the same scheme, host and port as `api`; by default the same. */
  readBase?(repo: ForgeRepo): string;
  /** The Accept headers and the like of a read. */
  readonly readHeaders: readonly Header[];
  /** The one part with an escape in it that a read's path may have: GitLab's project. */
  encoded?(repo: ForgeRepo): string;
  /** The open ones, newest first, one page of `max`; and those in the answer. */
  list(repo: ForgeRepo, max: number): string;
  listed(answer: unknown): Listed[];
  /** One, and its answer read into `v`. */
  view(repo: ForgeRepo, number: number): string;
  viewed(answer: unknown, v: PullView): void;
  /** The calls for checks, reviews and mergeability, once `viewed` has run, and their answers. */
  more(repo: ForgeRepo, v: PullView): Call[];
  read(call: string, answer: unknown, v: PullView): void;
  /** A call to make after `done`, from its answer and its Link header, or null; only a page's number is taken from the header. */
  next?(done: Call, answer: unknown, link: string | null, v: PullView): Call | null;
}

/** `base` and `path`, joined with one slash; `path` starts with one. */
export const under = (base: string, path: string): string => withoutSlashes(base) + path;
export const basic = (user: string, token: string): string => "Basic " + Buffer.from(`${user}:${token}`).toString("base64");
/** A commit's SHA as hosts write it, else null: an answer's value never goes into a path unchecked. */
export const shaOf = (v: unknown): string | null => typeof v === "string" && /^[0-9a-f]{7,64}$/.test(v) ? v : null;
/** A positive id, else null. */
export const idOf = (v: unknown): number | null => typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
/** A body on one line, cut to a thousand characters. */
export function cut(s: string): string {
  const one = strip(s).replace(/[ \t\n\v\f\r]+/g, " ");
  return one.length <= 1000 ? one : one.slice(0, 1000) + "…";
}
/** A regular expression each part of a two-part path must match. */
export const twoNames = (path: readonly string[], name: RegExp): boolean => path.length === 2 && path.every(p => name.test(p));

// --- What the adapters say alike

export const NEW_TOKEN = " was refused: it may have expired or been revoked. The user (not the agent) puts a new token in"
  + " ~/.jharness/secrets (mode 0600) or the environment, then restarts JHarness, which reads secrets only at start)";
export const pushFirst = (head: string): string => `push ${head} first: api.git({op: "push", ref: "${head}", setUpstream: true})`;

/** The fields of a refusal that names them, such as {"title": ["is", "too long"]}: one text for each. */
export const fields = (v: unknown): string[] => typeof v !== "object" || v === null || Array.isArray(v) ? []
  : Object.entries(v).map(([k, x]) => [k, ...Array.isArray(x) ? x.map(plainText) : [plainText(x)]].join(" "));
/** An item of a refusal as text, as the original shows it. */
export const plainText = (v: unknown): string => asText(v, "null");
/** Texts with "; " between them, but none before the first that says something. */
export const together = (parts: readonly string[]): string => parts.reduce((all, p) => all + (all === "" ? "" : "; ") + p, "");
