// GitHub and GitHub Enterprise Server (specs 114, 172, 200): api.github.com for github.com, and https://HOST/api/v3 for a host
// that the user names github in git.hosts. Checks are the head commit's check runs and its statuses; the review is each
// reviewer's latest one.
import { write } from "../events/json.ts";
import { asBool, asInt, asText, at, basic, cut, forgeRepo, items, NEW_TOKEN, pushFirst, str, twoNames, under, fullName, type Forge,
  type ForgeRepo } from "./forge.ts";
import { webHost } from "./gitremote.ts";
import type { CheckState, Listed } from "./pullview.ts";
import { isBlank, strip } from "../events/paths.ts";

const HOST = "github.com";
export const API = "https://api.github.com", API_VERSION = "2022-11-28";
const ACCEPT = [["Accept", "application/vnd.github+json"], ["X-GitHub-Api-Version", API_VERSION]] as const;
const repoPath = (r: ForgeRepo): string => `/repos/${r.path[0]}/${r.path[1]}`;

const listed = (pr: unknown): Listed => ({
  number: asInt(at(pr, "number")), title: str(at(pr, "title")), url: str(at(pr, "html_url")),
  // One in a list has no merged, only merged_at.
  state: asText(at(pr, "state")) === "open" ? "open" : asBool(at(pr, "merged")) || typeof at(pr, "merged_at") === "string" ? "merged" : "closed",
  draft: asBool(at(pr, "draft")), head: str(at(pr, "head", "ref")), base: str(at(pr, "base", "ref")), author: str(at(pr, "user", "login")),
    updatedAt: str(at(pr, "updated_at")),
});
/** A check run's state, from its status and conclusion. */
export function run(r: unknown): CheckState {
  if (asText(at(r, "status")) !== "completed") return "pending";
  const c = asText(at(r, "conclusion"));
  return c === "success" || c === "neutral" ? "passed" : c === "skipped" || c === "stale" ? "skipped" : "failed";
}
/** The last page's number in a Link header, such as <URL?per_page=100&page=3>; rel="last", or -1. */
export function lastPage(link: string | null): number {
  if (link === null || link.length > 4096) return -1;
  for (const part of link.split(",")) {
    const open = part.indexOf("<"), close = part.indexOf(">", open + 1);
    if (open < 0 || close < 0 || !part.slice(close + 1).replaceAll(" ", "").includes(';rel="last"')) continue;
    const page = part.slice(open + 1, close).split("?").slice(1).join("?").split("&").find(kv => /^page=[0-9]{1,6}$/.test(kv));
    if (page !== undefined) return Number(page.slice(5));
  }
  return -1;
}

export const GITHUB: Forge = {
  kind: "github", product: "GitHub", noun: "pull request", mark: "#", hosts: [HOST], noDrafts: null,
  permissions: "Pull requests: read and write",
  tokenNeeds: "A fine-grained GitHub token needs Pull requests: read and write, and Contents: read and write (for the push before it) on the repository.",
  gitAuthorization: token => basic("x-access-token", token),
  auth: token => ["Authorization", "Bearer " + token],
  repository(remote) {
    if (!twoNames(remote.path, /^[A-Za-z0-9_.-]{1,100}$/)) throw new RangeError(`pull requests need a https://${webHost(remote)}/OWNER/REPO remote`);
    return forgeRepo(webHost(remote), remote.path);
  },
  api: r => r.host === HOST ? API : `https://${r.host}/api/v3`,
  request: (api, r, p) => ({
    method: "POST", url: under(api, repoPath(r) + "/pulls"), headers: [...ACCEPT, ["Content-Type", "application/json"]],
    body: write({ title: p.title, head: p.head, base: p.base, draft: p.draft, body: p.body ?? undefined }),
  }),
  opened: (status, a, p) => status !== 201 ? null : { number: asInt(at(a, "number")), url: asText(at(a, "html_url")), draft: asBool(at(a, "draft"), p.draft) },
  refused({ status, answer, raw, repo, proposal: { head, base }, source }) {
    const message = asText(at(answer, "message")), r = fullName(repo);
    const text = [isBlank(message) ? cut(raw) : message, ...items(at(answer, "errors"))
      .map(e => asText(at(e, "message"), strip(asText(at(e, "field")) + " " + asText(at(e, "code"))))).filter(m => !isBlank(m))].join("; ");
    const hint = status === 401 ? ` (${source}${NEW_TOKEN}`
      : status === 403 ? ` (${source} can't open pull requests on ${r}: a fine-grained token needs Pull requests: read and write and Contents: read on ${r},`
        + ` a classic token the repo scope.`
        + ` The user (not the agent) changes the token's access on GitHub, or maps another token to ${repo.host}/${r} in git.credentials in`
        + ` ~/.jharness/settings.json and restarts JHarness)`
      : status === 404 ? ` (no repository ${r} the token can see)`
      : status !== 422 ? ""
      : text.includes("already exists") ? ` (a pull request from ${head} to ${base} is already open)`
      : text.includes("No commits between") ? ` (${head} has no commits that ${base} lacks)`
      : /head|Head/.test(text) ? ` (${pushFirst(head)})` : "";
    return `GitHub refused the pull request (HTTP ${status}): ${text}${hint}`;
  },
  reason: messageOf,
  readHeaders: ACCEPT,
  list: (r, max) => `${repoPath(r)}/pulls?state=open&sort=created&direction=desc&per_page=${max}`,
  listed: a => items(a).map(listed),
  view: (r, number) => `${repoPath(r)}/pulls/${number}`,
  viewed(pr, v) {
    v.pull = listed(pr);
    v.sha = at(pr, "head", "sha");
    v.body = str(at(pr, "body"));
    const m = at(pr, "mergeable");
    v.mergeable = typeof m === "boolean" ? m : null;
    for (const u of items(at(pr, "requested_reviewers"))) v.requested(str(at(u, "login")));
  },
  more(r, v) {
    const p = repoPath(r), reviews = { name: "reviews", path: `${p}/pulls/${v.pull.number}/reviews?per_page=100` };
    if (v.sha === null) { v.noHead(); return [reviews]; }
    return [{ name: "checks", path: `${p}/commits/${v.sha}/check-runs?per_page=100` }, { name: "statuses", path: `${p}/commits/${v.sha}/status?per_page=100` },
      reviews];
  },
  read(call, a, v) {
    if (call === "checks") {
      const runs = items(at(a, "check_runs"));
      for (const r of runs) v.check(str(at(r, "name")), run(r), str(at(r, "html_url")));
      if (asInt(at(a, "total_count")) > runs.length) v.checksTruncated = true;
    } else if (call === "statuses") {
      const all = items(at(a, "statuses"));
      if (asInt(at(a, "total_count")) > all.length) v.checksTruncated = true;
      for (const s of all) {
        const state = asText(at(s, "state"));
        v.check(str(at(s, "context")), state === "success" ? "passed" : state === "pending" ? "pending" : "failed", str(at(s, "target_url")));
      }
    } else for (const r of items(a)) {
      const who = str(at(r, "user", "login")), state = asText(at(r, "state"));
      if (state === "APPROVED") v.reviewer(who, "approved");
      else if (state === "CHANGES_REQUESTED") v.reviewer(who, "changes_requested");
      else if (state === "DISMISSED") v.reviewer(who, "commented");
      else if (state === "COMMENTED") v.commented(who);
    }
  },
  /** Reviews come oldest first: after a full first page the last page holds the newest. Pages between are skipped. */
  next(done, a, link, v) {
    if (done.name !== "reviews" || done.path.includes("&page=") || items(a).length < 100) return null;
    const last = lastPage(link);
    // A full page and no last page named: there may be more.
    v.reviewTruncated = last < 0 || last > 2;
    return last < 2 ? null : { name: "reviews", path: `${done.path}&page=${last}` };
  },
};
/** The answer's message, or the body cut short. */
export function messageOf(a: unknown, raw: string): string {
  const m = asText(at(a, "message"));
  return cut(isBlank(m) ? raw : m);
}
