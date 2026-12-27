// GitLab, gitlab.com and self-managed (specs 172, 200). A project's id in the API is its URL-encoded path, so subgroups work. The
// token goes in PRIVATE-TOKEN, which personal, group and project access tokens all take. Checks are the jobs of the merge
// request's head pipeline; the review is each reviewer's state (GitLab's approval rules aren't read).
import { write } from "../events/json.ts";
import { asBool, asInt, asText, at, basic, cut, fields, forgeRepo, fullName, idOf, items, NEW_TOKEN, plainText, pushFirst, str, together, under, type Forge,
  type ForgeRepo, type Proposal } from "./forge.ts";
import { webHost } from "./gitremote.ts";
import type { CheckState, Listed, ReviewState } from "./pullview.ts";

/** GitLab nests subgroups 20 deep. */
export const MAX_DEPTH = 21;
const id = (r: ForgeRepo): string => encodeURIComponent(fullName(r)), project = (r: ForgeRepo): string => "/projects/" + id(r);

/** The API has no draft field on create: a draft is a title with one of GitLab's prefixes, which is added unless it is there. */
export const titleOf = ({ title, draft }: Pick<Proposal, "title" | "draft">): string => draft && !/^(draft:|\[draft\]|\(draft\))/i.test(title) ? "Draft: "
  + title : title;
/** GitLab's message is a text, a list, or an object of field to list; error is a text. */
export function wordsOf(a: unknown, raw: string): string {
  const m = at(a, "message"), error = at(a, "error"), more = at(a, "error_description");
  const text = typeof m === "string" ? m : together(Array.isArray(m) ? m.map(plainText) : fields(m));
  return cut(text !== "" ? text : typeof error === "string" ? error + (typeof more === "string" ? ": " + more : "") || raw : raw);
}
const isDraft = (mr: unknown, otherwise = false): boolean => asBool(at(mr, at(mr, "draft") !== undefined ? "draft" : "work_in_progress"), otherwise);
const listed = (mr: unknown): Listed => {
  const state = asText(at(mr, "state"));
  return {
    number: asInt(at(mr, "iid")), title: str(at(mr, "title")), url: str(at(mr, "web_url")), state: state === "opened" ? "open" : state === "merged" ? "merged"
      : "closed", draft: isDraft(mr),
    head: str(at(mr, "source_branch")), base: str(at(mr, "target_branch")), author: str(at(mr, "author", "username")), updatedAt: str(at(mr, "updated_at")),
  };
};
export function job(j: unknown): CheckState {
  switch (asText(at(j, "status"))) {
    case "success": return "passed";
    case "failed": return asBool(at(j, "allow_failure")) ? "skipped" : "failed";
    case "canceled": return "failed";
    case "skipped": case "manual": return "skipped";
    default: return "pending";
  }
}
const REVIEWS: Record<string, ReviewState> = { approved: "approved", requested_changes: "changes_requested", reviewed: "commented" };

export const GITLAB: Forge = {
  kind: "gitlab", product: "GitLab", noun: "merge request", mark: "!", hosts: ["gitlab.com"], noDrafts: null,
  permissions: "the api scope and the Developer role",
  tokenNeeds: "A GitLab personal, group or project access token needs the api scope and at least the Developer role on the project (write_repository too for"
    + " the push before it).",
  gitAuthorization: token => basic("x-access-token", token),
  auth: token => ["PRIVATE-TOKEN", token],
  repository(remote) {
    const { path } = remote, host = webHost(remote);
    // A - alone is GitLab's separator for web pages, never a name.
    if (path.length < 2 || path.length > MAX_DEPTH || !path.every(p => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/.test(p) && !p.endsWith(".")))
      throw new RangeError(`merge requests need a https://${host}/GROUP/PROJECT remote (subgroups as GROUP/SUBGROUP/PROJECT)`);
    return forgeRepo(host, path);
  },
  api: r => `https://${r.host}/api/v4`,
  request: (api, r, p) => ({
    method: "POST", url: under(api, project(r) + "/merge_requests"), headers: [["Accept", "application/json"], ["Content-Type", "application/json"]],
    body: write({ source_branch: p.head, target_branch: p.base, title: titleOf(p), description: p.body ?? undefined }),
  }),
  opened: (status, a, p) => status !== 201 ? null : { number: asInt(at(a, "iid")), url: asText(at(a, "web_url")), draft: isDraft(a, p.draft) },
  refused({ status, answer, raw, repo, proposal: { head, base }, source }) {
    const text = wordsOf(answer, raw), lower = text.toLowerCase(), r = fullName(repo), open = ` (a merge request from ${head} to ${base} is already open)`;
    const hint = status === 401 ? ` (${source}${NEW_TOKEN}`
      : status === 403 ? ` (${source} can't open merge requests on ${r}: the token needs the api scope and at least the Developer role on the project. The`
        + ` user (not the agent) changes the token on GitLab, or maps`
        + ` another token to ${repo.host}/${repo.path[0]} in git.credentials in ~/.jharness/settings.json and restarts JHarness)`
      : status === 404 ? ` (no project ${r} the token can see on ${repo.host})`
      : status === 409 ? open
      : lower.includes("source_branch") || lower.includes("source branch") && lower.includes("not exist") ? ` (${pushFirst(head)})`
      : lower.includes("already exists") ? open : "";
    return `GitLab refused the merge request (HTTP ${status}): ${text}${hint}`;
  },
  reason: wordsOf,
  readHeaders: [["Accept", "application/json"]],
  encoded: id,
  list: (r, max) => `${project(r)}/merge_requests?state=opened&order_by=created_at&sort=desc&per_page=${max}`,
  listed: a => items(a).map(listed),
  view: (r, number) => `${project(r)}/merge_requests/${number}`,
  viewed(mr, v) {
    v.pull = listed(mr);
    v.sha = at(mr, "sha");
    v.body = str(at(mr, "description"));
    const conflicts = at(mr, "has_conflicts"), undecided = ["checking", "unchecked", "preparing",
      "approvals_syncing"].includes(asText(at(mr, "detailed_merge_status")));
    v.mergeable = undecided || typeof conflicts !== "boolean" ? null : !conflicts;
    v.pipeline = idOf(at(mr, "head_pipeline", "id"));
    const status = str(at(mr, "head_pipeline", "status"));
    if (status !== "") v.pipelineStatus = status;
    else {
      // No head pipeline (none ran, or the token can't see it) says nothing of the checks.
      v.checksUnknown = true;
      v.notes.push("GitLab names no head pipeline for this merge request");
    }
    for (const u of items(at(mr, "reviewers"))) v.requested(str(at(u, "username")));
  },
  more: (r, v) => [
    ...v.pipeline !== null ? [{ name: "jobs", path: `${project(r)}/pipelines/${v.pipeline}/jobs?per_page=100` }] : [],
    { name: "reviewers", path: `${project(r)}/merge_requests/${v.pull.number}/reviewers` },
  ],
  read(call, a, v) {
    const all = items(a);
    if (call === "jobs") {
      for (const j of all) v.check(str(at(j, "name")), job(j), str(at(j, "web_url")));
      if (all.length >= 100) v.checksTruncated = true;
    } else for (const r of all) v.reviewer(str(at(r, "user", "username")), REVIEWS[asText(at(r, "state"))] ?? "pending");
  },
};
