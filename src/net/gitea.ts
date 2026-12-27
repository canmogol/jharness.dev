// Gitea and Forgejo, whose APIs are the same here (specs 172, 200). Their create has no draft field: a pull request is a draft
// when its title starts with one of the instance's own prefixes, so a draft is refused with that advice. Checks are the head
// commit's combined status (Actions report there too); the review is each reviewer's latest one, dismissed ones left out.
import { write } from "../events/json.ts";
import { asBool, asInt, asText, at, basic, forgeRepo, fullName, items, NEW_TOKEN, pushFirst, str, twoNames, under, type Forge,
  type ForgeRepo } from "./forge.ts";
import { messageOf } from "./github.ts";
import { webHost } from "./gitremote.ts";
import type { CheckState, Listed } from "./pullview.ts";

const repoPath = (r: ForgeRepo): string => `/repos/${r.path[0]}/${r.path[1]}`;
/** Gitea's usual limit for a page. */
const PAGE = 50;
const listed = (pr: unknown): Listed => ({
  number: asInt(at(pr, "number")), title: str(at(pr, "title")), url: str(at(pr, "html_url")), state: asBool(at(pr, "merged")) ? "merged"
    : asText(at(pr, "state")) === "open" ? "open" : "closed",
  draft: asBool(at(pr, "draft")), head: str(at(pr, "head", "ref")), base: str(at(pr, "base", "ref")), author: str(at(pr, "user", "login")),
    updatedAt: str(at(pr, "updated_at")),
});
const STATES: Record<string, CheckState> = { success: "passed", warning: "passed", skipped: "skipped", pending: "pending" };

const forge = (kind: "gitea" | "forgejo", product: string, hosts: readonly string[]): Forge => ({
  kind, product, noun: "pull request", mark: "#", hosts,
  noDrafts: product + "'s API has no draft pull requests: it shows one as work in progress when its title starts with one of the instance's prefixes (WIP: or"
    + " [WIP] by default). Open it without draft, with a title such as"
    + ' "WIP: …" if it isn\'t ready',
  permissions: "the write:repository scope",
  tokenNeeds: `A ${product} access token needs the write:repository scope.`,
  gitAuthorization: token => basic("x-access-token", token),
  auth: token => ["Authorization", "token " + token],
  repository(remote) {
    if (!twoNames(remote.path, /^[A-Za-z0-9_.-]{1,100}$/)) throw new RangeError(`pull requests need a https://${webHost(remote)}/OWNER/REPO remote`);
    return forgeRepo(webHost(remote), remote.path);
  },
  api: r => `https://${r.host}/api/v1`,
  request: (api, r, p) => ({
    method: "POST", url: under(api, repoPath(r) + "/pulls"), headers: [["Accept", "application/json"], ["Content-Type", "application/json"]],
    body: write({ title: p.title, head: p.head, base: p.base, body: p.body ?? undefined }),
  }),
  opened: (status, a) => status !== 201 ? null : { number: asInt(at(a, "number")), url: asText(at(a, "html_url")), draft: asBool(at(a, "draft")) },
  refused({ status, answer, raw, repo, proposal: { head, base }, source }) {
    const text = messageOf(answer, raw), lower = text.toLowerCase(), r = fullName(repo);
    const hint = status === 401 ? ` (${source}${NEW_TOKEN}`
      : status === 403 ? ` (${source} can't open pull requests on ${r}: the token needs the write:repository scope and write access to ${r}. The user (not`
        + ` the agent) changes the token on ${product}, or maps another`
        + ` token to ${repo.host}/${r} in git.credentials in ~/.jharness/settings.json and restarts JHarness)`
      : status === 404 ? lower.includes("branch") || lower.includes("head") ? ` (${pushFirst(head)})`
        : ` (no repository ${r} the token can see on ${repo.host}, or no branch ${head} there: push it first)`
      : status === 409 ? ` (a pull request from ${head} to ${base} is already open)`
      : status === 423 ? ` (${r} is archived)` : "";
    return `${product} refused the pull request (HTTP ${status}): ${text}${hint}`;
  },
  reason: messageOf,
  readHeaders: [["Accept", "application/json"]],
  list: (r, max) => `${repoPath(r)}/pulls?state=open&sort=newest&limit=${max}`,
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
    const reviews = { name: "reviews", path: `${repoPath(r)}/pulls/${v.pull.number}/reviews?limit=${PAGE}` };
    if (v.sha === null) { v.noHead(); return [reviews]; }
    return [{ name: "statuses", path: `${repoPath(r)}/commits/${v.sha}/status?limit=${PAGE}` }, reviews];
  },
  read(call, a, v) {
    if (call === "statuses") {
      const all = items(at(a, "statuses"));
      for (const s of all) v.check(str(at(s, "context")), STATES[asText(at(s, "status"))] ?? "failed", str(at(s, "target_url")));
      if (asInt(at(a, "total_count")) > all.length) v.checksTruncated = true;
    } else for (const r of items(a)) {
      if (asBool(at(r, "dismissed"))) continue;
      const who = str(at(r, "user", "login")), state = asText(at(r, "state"));
      if (state === "APPROVED") v.reviewer(who, "approved");
      else if (state === "REQUEST_CHANGES") v.reviewer(who, "changes_requested");
      else if (state === "COMMENT") v.commented(who);
      else if (state === "REQUEST_REVIEW") v.requested(who);
    }
  },
});
export const GITEA = forge("gitea", "Gitea", []);
/** Codeberg runs Forgejo. */
export const FORGEJO = forge("forgejo", "Forgejo", ["codeberg.org"]);
