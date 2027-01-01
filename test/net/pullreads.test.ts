import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { write, type Fields } from "../../src/events/json.ts";
import { API as CLOUD_API, BITBUCKET_CLOUD } from "../../src/net/bitbucketcloud.ts";
import { BITBUCKET_DATA_CENTER } from "../../src/net/bitbucketdatacenter.ts";
import { ConnError } from "../../src/net/conn.ts";
import { forgeRepo, idOf, shaOf, type Forge } from "../../src/net/forge.ts";
import { ForgeClient, isUnder, jsonOf, readHeaders, type Asked } from "../../src/net/forgeclient.ts";
import { ADAPTERS } from "../../src/net/forges.ts";
import { FORGEJO, GITEA } from "../../src/net/gitea.ts";
import { API, GITHUB, lastPage, run } from "../../src/net/github.ts";
import { GITLAB, job } from "../../src/net/gitlab.ts";
import { client, CONNECT_TIMED_OUT, HttpException, TimedOut, type HttpClient } from "../../src/net/httpclient.ts";
import * as V from "../../src/net/pullview.ts";
import { until } from "../support/until.ts";
import { answer, asked, FakeForge, parsed, pick, proposal, refusal, REPOS, SOURCE, TOKEN } from "./forgehelp.ts";
import { closeAll } from "./help.ts";

afterEach(closeAll);

let fake: FakeForge;
beforeEach(async () => { fake = await FakeForge.start(); fake.status = 404; fake.answer = '{"message": "Not Found"}'; });
const GH = "/repos/octocat/Hello-World", PULL = GH + "/pulls/1347", SHA = "6dcb09b5b57875f334f61aebed695e2e4193db5e", CHECKS = `${GH}/commits/${SHA}/check-runs`, STATUS = `${GH}/commits/${SHA}/status`, REVIEWS = PULL + "/reviews";
const GL = "/api/v4/projects/my-group%2Fmy-project";
const list = (f: Forge, repo: Asked["repo"], max = 20, more: Partial<Asked> = {}): Promise<Fields> => fake.client().list(asked(f, repo, more), max);
const view = (f: Forge, repo: Asked["repo"], n: number, more: Partial<Asked> = {}): Promise<Fields> => fake.client().view(asked(f, repo, more), n);
const github = (more: Partial<Asked> = {}): Promise<Fields> => view(GITHUB, REPOS.github, 1347, more), gitlab = (): Promise<Fields> => view(GITLAB, REPOS.gitlab, 1);
/** Answers with a changed fixture, which must still fit the contract. */
const put = (path: string, forge: string, operation: string, v: unknown): void => fake.on(path, 200, answer(forge, operation, 200, write(v)));
const fits = (r: Fields, want: Record<string, unknown>): void => { for (const [k, v] of Object.entries(want)) expect(pick(r, k), `${k} in ${write(r)}`).toEqual(v); };
/** The four answers of a whole view on GitHub. */
function whole(): void {
  fake.fixture(PULL, "github", "pulls.get", 0);
  fake.fixture(CHECKS, "github", "checks.listForRef", 0);
  fake.fixture(STATUS, "github", "repos.getCombinedStatusForRef", 0);
  fake.fixture(REVIEWS, "github", "pulls.listReviews", 0);
}

describe("PullReadsTest", () => {
  // --- AC-01: lists

  test("gitHubListsOpenPullRequestsNewestFirst", async () => {
    fake.fixture(GH + "/pulls", "github", "pulls.list", 0);
    const r = await list(GITHUB, REPOS.github, 5), s = fake.only(GH + "/pulls");
    fits(r, { "/count": 1, "/truncated": false, "/exitCode": 0, "/provider": "github", "/output": "#1347 new-topic → master: Amazing new feature\n" });
    fits(r, { "/pullRequests/0/number": 1347, "/pullRequests/0/state": "open", "/pullRequests/0/url": "https://github.com/octocat/Hello-World/pull/1347" });
    expect([s.method, s.query, s.headers.get("authorization")]).toEqual(["GET", "state=open&sort=created&direction=desc&per_page=5", "Bearer " + TOKEN]);
    expect(fake.routed).toEqual([API]);
  });
  test("enterpriseServerReadsUnderApiV3", async () => {
    fake.fixture("/api/v3" + GH + "/pulls", "github", "pulls.list", 0);
    expect((await list(GITHUB, REPOS.ghes))["count"]).toBe(1);
    expect(fake.routed[0]).toBe("https://ghe.example.com/api/v3");
  });
  test("gitLabListsMergeRequestsByTheEncodedPath", async () => {
    fake.fixture(GL + "/merge_requests", "gitlab", "merge_requests.list", 0);
    expect((await list(GITLAB, REPOS.gitlab))["output"]).toBe("!1 test1 → main: test1\n");
    const { headers } = fake.only(GL + "/merge_requests");
    expect([headers.get("private-token"), headers.get("authorization")]).toEqual([TOKEN, undefined]);
  });
  test("giteaAndForgejoListTheSameWay", async () => {
    for (const [f, repo] of [[GITEA, REPOS.gitea], [FORGEJO, REPOS.codeberg]] as const) {
      fake.seen.length = 0;
      fake.fixture("/api/v1/repos/octo/demo/pulls", "gitea", "repoListPullRequests", 0);
      fits(await list(f, repo), { "/pullRequests/0/number": 3 });
      expect(fake.only("/api/v1/repos/octo/demo/pulls").headers.get("authorization")).toBe("token " + TOKEN);
    }
  });
  test("bitbucketCloudListsOnItsApiHost", async () => {
    const path = "/2.0/repositories/octo-workspace/hello-world/pullrequests";
    fake.fixture(path, "bitbucket", "pullrequests.list", 0);
    fits(await list(BITBUCKET_CLOUD, REPOS.cloud), { "/pullRequests/0/number": 42 });
    expect(fake.only(path).query).toBe("state=OPEN&sort=-created_on&pagelen=20");
    expect(fake.routed).toEqual([CLOUD_API]);
  });
  test("bitbucketDataCenterReadsUnderRest", async () => {
    fake.fixture("/rest/api/latest/projects/PRJ/repos/my-repo/pull-requests", "bitbucket-datacenter", "pull-requests.list", 0);
    fits(await list(BITBUCKET_DATA_CENTER, REPOS.dc), { "/pullRequests/0/number": 101, "/pullRequests/0/updatedAt": "1970-01-16T17:31:15.920Z" });
    expect(fake.routed[0]).toBe("https://bitbucket.example.com/rest");
  });
  test("aFullPageIsTruncatedAndAnEmptyOneSaysSo", async () => {
    const one = parsed("github", "pulls.list", 0);
    fake.on(GH + "/pulls", 200, write([...one, ...one]));
    const r = await list(GITHUB, REPOS.github, 2);
    expect(r["truncated"]).toBe(true);
    expect(r["output"]).toEndWith("(the first 2; there may be more)\n");
    fake.on(GH + "/pulls", 200, "[]");
    expect((await list(GITHUB, REPOS.github, 2))["output"]).toBe("no open pull requests on octocat/Hello-World\n");
    for (const max of [51, 0]) await expect(list(GITHUB, REPOS.github, max)).rejects.toThrow(RangeError);
  });

  // --- AC-02: views

  test("gitHubViewReadsStateChecksAndReviews", async () => {
    whole();
    const r = await github();
    fits(r, {
      "/state": "open", "/headSha": SHA, "/mergeable": true, "/checks/state": "failing", "/checks/total": 4, "/checks/passed": 2, "/checks/failed": 1, "/checks/pending": 1, "/review/state": "approved",
      "/review/reviewers/0/name": "other_user", "/notes": [],
      "/output": "#1347 open: Amazing new feature (new-topic → master)\nhttps://github.com/octocat/Hello-World/pull/1347\nchecks: failing (2 passed, 1 failed, 1 pending)\nreview: approved (1 approval)\n",
    });
    expect(fake.seen.map(s => s.headers.get("authorization"))).toEqual(Array(4).fill("Bearer " + TOKEN));
  });
  test("gitLabViewReadsThePipelinesJobsAndTheReviewers", async () => {
    fake.fixture(GL + "/merge_requests/1", "gitlab", "merge_requests.get", 0);
    fake.fixture(GL + "/pipelines/33/jobs", "gitlab", "pipelines.jobs", 0);
    fake.fixture(GL + "/merge_requests/1/reviewers", "gitlab", "merge_requests.reviewers", 0);
    const r = await gitlab();
    // One failed job is allowed to. The merge request's own list of reviewers comes first; the call gives each one's state.
    fits(r, { "/checks/state": "failing", "/checks/skipped": 1, "/review/state": "changes_requested", "/review/reviewers/0/name": "kenyatta_oconnell", "/review/reviewers/0/state": "pending" });
    expect(r["output"]).toStartWith("!1 open: test1 (test1 → main)\n");
  });
  test("giteaViewLeavesOutDismissedReviews", async () => {
    const p = "/api/v1/repos/octo/demo";
    fake.fixture(p + "/pulls/3", "gitea", "repoGetPullRequest", 0);
    fake.fixture(p + "/commits/a3f6bc94a2b1d8ac2c6e4b2c1a0d7f5e9b8c7d6e/status", "gitea", "repoGetCombinedStatusByRef", 0);
    fake.fixture(p + "/pulls/3/reviews", "gitea", "repoListPullReviews", 0);
    fits(await view(FORGEJO, REPOS.codeberg, 3), { "/mergeable": false, "/checks/state": "pending", "/review/state": "changes_requested", "/review/approvals": 0 });
  });
  test("bitbucketCloudViewReadsParticipantsAndStatuses", async () => {
    const p = "/2.0/repositories/octo-workspace/hello-world/pullrequests/42";
    fake.fixture(p, "bitbucket", "pullrequests.get", 0);
    fake.fixture(p + "/statuses", "bitbucket", "pullrequests.statuses", 0);
    fits(await view(BITBUCKET_CLOUD, REPOS.cloud, 42), { "/mergeable": null, "/checks/state": "failing", "/review/state": "approved", "/review/reviewers/1/name": "hubot" });
  });
  test("bitbucketDataCenterViewReadsMergeabilityAndBuilds", async () => {
    const p = "/rest/api/latest/projects/PRJ/repos/my-repo/pull-requests/101", builds = "/rest/build-status/latest/commits/babecafebabecafebabecafebabecafebabecafe";
    fake.fixture(p, "bitbucket-datacenter", "pull-requests.get", 0);
    fake.fixture(p + "/merge", "bitbucket-datacenter", "pull-requests.merge", 0);
    fake.fixture(builds, "bitbucket-datacenter", "build-status.commits", 0);
    fits(await view(BITBUCKET_DATA_CENTER, REPOS.dc, 101), { "/mergeable": false, "/checks/state": "pending", "/review/state": "changes_requested", "/review/approvals": 1 });
    expect(fake.only(builds).query).toBe("limit=100");
  });
  /** What an adapter reads from made-up answers to its follow-up calls. */
  const reads = (f: Forge, call: string, ...answers: unknown[]): V.PullView => { const v = new V.PullView(); for (const a of answers) f.read(call, a, v); return v; };
  const whoSaid = (v: V.PullView): [string, string][] => [...v.reviewers];
  test("gitHubAndGiteaTellReviewsApart", () => {
    const by = (login: string, state?: string, more = {}): object => ({ user: { login }, state, ...more });
    for (const [f, ask, rows] of [
      [GITHUB, "CHANGES_REQUESTED", [["DISMISSED", "commented"], ["COMMENTED", "commented"]]], [GITEA, "REQUEST_CHANGES", [["COMMENT", "commented"], ["REQUEST_REVIEW", "pending"]]],
    ] as const) {
      for (const [state, word] of [["APPROVED", "approved"], [ask, "changes_requested"], ...rows] as const) expect(whoSaid(reads(f, "reviews", [by("a", state)])), `${f.kind} ${state}`).toEqual([["a", word]]);
      for (const state of ["PENDING", "", undefined]) expect(whoSaid(reads(f, "reviews", [by("a", state)])), `${f.kind} ${state}`).toEqual([]);
      const comment = f === GITEA ? "COMMENT" : "COMMENTED";
      expect(whoSaid(reads(f, "reviews", [by("a", "APPROVED"), by("a", comment)])), "a comment takes no approval back").toEqual([["a", "approved"]]);
    }
    expect(whoSaid(reads(GITHUB, "reviews", [by("a", "APPROVED"), by("a", "DISMISSED")])), "a dismissed one is none any more").toEqual([["a", "commented"]]);
    expect(whoSaid(reads(GITEA, "reviews", [by("a", "REQUEST_CHANGES"), by("a", "REQUEST_REVIEW")])), "nor does being asked again").toEqual([["a", "changes_requested"]]);
    expect(whoSaid(reads(GITEA, "reviews", [by("a", "APPROVED", { dismissed: true })]))).toEqual([]);
  });
  test("moreChecksThanWereReadAreSaid", () => {
    for (const [f, call, list] of [[GITHUB, "checks", "check_runs"], [GITHUB, "statuses", "statuses"], [GITEA, "statuses", "statuses"]] as const)
      for (const [total, more] of [[2, false], [3, true], [1, false], [undefined, false]] as const)
        expect(reads(f, call, { total_count: total, [list]: [{}, {}] }).checksTruncated, `${f.kind} ${call} ${total}`).toBe(more);
    for (const [n, more] of [[99, false], [100, true]] as const) expect(reads(GITLAB, "jobs", Array(n).fill({ status: "success" })).checksTruncated, String(n)).toBe(more);
  });
  test("aViewWithoutAHeadCommitAsksForNoChecks", () => {
    for (const f of [GITHUB, GITEA]) {
      const v = new V.PullView();
      f.viewed({ number: 1, state: "open", head: {} }, v);
      expect(f.more(REPOS.github, v).map(c => c.name), f.kind).toEqual(["reviews"]);
      expect([v.notes, v.checksState], f.kind).toEqual([["the answer named no head commit, so its checks weren't read"], "unknown"]);
    }
  });
  test("gitHubSaysMergedInTwoWays", () => {
    const state = (pr: object): string => GITHUB.listed([pr])[0]!.state, at = "2026-01-01T00:00:00Z";
    for (const [pr, word] of [
      [{ state: "closed", merged: true }, "merged"], [{ state: "closed", merged_at: at }, "merged"], [{ state: "closed", merged: false, merged_at: at }, "merged"], [{ state: "closed", merged: false, merged_at: null }, "closed"],
      [{ state: "closed" }, "closed"], [{ state: "open" }, "open"],
    ] as const) expect(state(pr), write(pr)).toBe(word);
  });
  test("gitHubsSecondPageOfReviews", () => {
    const full = Array(100).fill({}), path = REVIEWS + "?per_page=100", link = (n: number): string => `<https://api.github.com/r?page=${n}>; rel="last"`;
    for (const [name, at, items, header, next, cut] of [
      ["reviews", path, full, link(2), 2, false], ["reviews", path, full, link(3), 3, true], ["reviews", path, full, null, null, true], ["reviews", path, full, link(1), null, false], ["reviews", path, full, link(0), null, false],
      // Not after a page that isn't full, another call, or the page that it led to.
      ["reviews", path, full.slice(1), link(3), null, false], ["statuses", path, full, link(3), null, false], ["reviews", path + "&page=3", full, link(4), null, false],
    ] as const) {
      const v = new V.PullView();
      expect(GITHUB.next!({ name, path: at }, items, header, v), `${name} ${at} ${header}`).toEqual(next === null ? null : { name: "reviews", path: `${path}&page=${next}` });
      expect(v.reviewTruncated, `${name} ${at} ${header}`).toBe(cut);
    }
  });
  test("gitLabsConflictsAndDrafts", () => {
    const view = (mr: object): V.PullView => { const v = new V.PullView(); GITLAB.viewed(mr, v); return v; };
    for (const [mr, mergeable] of [
      [{ has_conflicts: false, detailed_merge_status: "mergeable" }, true], [{ has_conflicts: true, detailed_merge_status: "conflict" }, false], [{ has_conflicts: false }, true],
      [{ has_conflicts: false, detailed_merge_status: "checking" }, null], [{ has_conflicts: true, detailed_merge_status: "unchecked" }, null], [{ detailed_merge_status: "mergeable" }, null], [{ has_conflicts: null }, null],
    ] as const) expect(view(mr).mergeable, write(mr)).toBe(mergeable);
    for (const [mr, draft] of [[{}, false], [{ draft: true }, true], [{ work_in_progress: true }, true], [{ draft: false, work_in_progress: true }, false]] as const) expect(view(mr).pull.draft, write(mr)).toBe(draft);
  });
  const DC = BITBUCKET_DATA_CENTER, dcView = (answer: object): V.PullView => { const v = new V.PullView(); DC.viewed(answer, v); return v; };
  test("bitbucketDataCenterStatesAndDates", () => {
    const one = (pr: object): V.Listed => DC.listed({ values: [pr] })[0]!;
    for (const [state, word] of [["OPEN", "open"], ["MERGED", "merged"], ["DECLINED", "closed"], ["SUPERSEDED", "closed"], [undefined, "closed"]] as const) expect(one({ state }).state, state).toBe(word);
    for (const [ms, date] of [
      [1_767_225_600_000, "2026-01-01T00:00:00Z"], [1_767_225_600_000.9, "2026-01-01T00:00:00Z"], [0, "1970-01-01T00:00:00Z"],
      // The first and the last moment that a date can hold.
      [8.64e15, "+275760-09-13T00:00:00Z"], [-8.64e15, "-271821-04-20T00:00:00Z"], [8.64e15 + 1, ""], [-8.64e15 - 1, ""],
      ["1767225600000", ""], [null, ""], [undefined, ""], [true, ""],
    ] as const) expect(one({ updatedDate: ms }).updatedAt, String(ms)).toBe(date);
  });
  test("bitbucketDataCenterMergeabilityIsNullUntilItIsKnown", () => {
    for (const [answer, mergeable] of [
      [{ outcome: "CLEAN", conflicted: false }, true], [{ outcome: "CONFLICTED", conflicted: true }, false], [{ conflicted: false }, true],
      [{ outcome: "UNKNOWN", conflicted: false }, null], [{ outcome: "UNKNOWN", conflicted: true }, null], [{ outcome: "CLEAN" }, null], [{ outcome: "CLEAN", conflicted: "false" }, null], [{}, null],
    ] as const) expect(reads(DC, "merge", answer).mergeable, write(answer)).toBe(mergeable);
  });
  test("bitbucketDataCenterBuildsAndTheirPages", () => {
    const build = (state?: string): object => ({ state, name: "", key: "K", url: "https://ci.example.com/1" });
    for (const [state, word] of [["SUCCESSFUL", "passed"], ["FAILED", "failed"], ["CANCELLED", "failed"], ["INPROGRESS", "pending"], ["UNKNOWN", "pending"], [undefined, "pending"]] as const)
      expect(reads(DC, "builds", { values: [build(state)] }).checks, state).toEqual([{ name: "K", state: word, url: "https://ci.example.com/1" }]);
    for (const [page, more] of [[{ isLastPage: false }, true], [{ isLastPage: true }, false], [{}, false], [{ isLastPage: null }, false], [{ isLastPage: "no" }, false]] as const)
      expect(reads(DC, "builds", { values: [build("SUCCESSFUL")], ...page }).checksTruncated, write(page)).toBe(more);
  });
  test("bitbucketDataCenterAsksOnlyForWhatTheAnswerHas", () => {
    const pulls = "/api/latest/projects/PRJ/repos/my-repo/pull-requests", sha = "babecafe", merge = { name: "merge", path: pulls + "/5/merge" };
    const builds = { name: "builds", path: "/build-status/latest/commits/babecafe?limit=100" }, NONE = ["the answer named no head commit, so its checks weren't read"];
    for (const [state, latestCommit, calls, notes] of [["OPEN", sha, [merge, builds], []], ["MERGED", sha, [builds], []], ["OPEN", undefined, [merge], NONE], ["DECLINED", "../x", [], NONE]] as const) {
      const v = dcView({ id: 5, state, fromRef: { latestCommit } });
      expect(DC.more(REPOS.dc, v), state).toEqual([...calls]);
      expect([v.notes, v.checksState], state).toEqual([[...notes], notes.length > 0 ? "unknown" : "none"]);
    }
  });
  test("mergedAndClosedStatesAreTheSameWords", async () => {
    put(PULL, "github", "pulls.get", { ...parsed("github", "pulls.get", 0), state: "closed", merged: true });
    expect((await github())["state"]).toBe("merged");
    put(GL + "/merge_requests/1", "gitlab", "merge_requests.get", { ...parsed("gitlab", "merge_requests.get", 0), state: "locked" });
    expect((await gitlab())["state"]).toBe("closed");
  });
  test("aViewOfAnotherNumberIsRefused", async () => {
    fake.fixture(GH + "/pulls/7", "github", "pulls.get", 0);
    expect((await refusal(() => view(GITHUB, REPOS.github, 7))).message).toContain("#1347, not #7");
    await expect(view(GITHUB, REPOS.github, 0)).rejects.toThrow(RangeError);
  });

  // --- AC-03: refusals

  test("aRefusedFollowUpLeavesTheViewStanding", async () => {
    whole();
    fake.fixture(CHECKS, "github", "checks.listForRef", 1);
    fake.on(STATUS, 500, "oops " + TOKEN);
    const r = await github();
    fits(r, { "/checks/state": "unknown", "/review/state": "approved" });
    expect(r["notes"]).toHaveLength(2);
    expect(pick(r, "/notes/0")).toContain("GitHub refused the checks call (HTTP 403): Resource not accessible");
    expect(write(r)).not.toContain(TOKEN);
    expect(r["output"]).toContain("note: GitHub refused the statuses call (HTTP 500): oops ***");
  });
  test("oneSourceRefusedIsUnknownNotPassing", async () => {
    whole();
    fake.fixture(CHECKS, "github", "checks.listForRef", 1);
    const ok = parsed("github", "repos.getCombinedStatusForRef", 0);
    put(STATUS, "github", "repos.getCombinedStatusForRef", { ...ok, statuses: ok.statuses.slice(1), total_count: 1, state: "success" });
    fake.on(REVIEWS, 403, '{"message": "Resource not accessible by personal access token"}');
    fits(await github(), { "/checks/passed": 1, "/checks/state": "unknown", "/review/state": "unknown" });
    fake.on(STATUS, 200, write(ok));
    fits(await github(), { "/checks/state": "failing" });
  });
  test("anEchoedTokenIsRedactedEverywhere", async () => {
    const pr = parsed("github", "pulls.get", 0), runs = parsed("github", "checks.listForRef", 0);
    Object.assign(pr, { title: "t " + TOKEN, body: "b " + TOKEN });
    pr.head.ref = "h-" + TOKEN;
    pr.user.login = TOKEN;
    Object.assign(runs.check_runs[0], { name: TOKEN, html_url: "https://ci.example.com/?t=" + TOKEN });
    put(GH + "/pulls", "github", "pulls.list", [pr]);
    put(PULL, "github", "pulls.get", pr);
    put(CHECKS, "github", "checks.listForRef", runs);
    const l = await list(GITHUB, REPOS.github), v = await github();
    expect(write([l, v])).not.toContain(TOKEN);
    fits(v, { "/title": "t ***", "/checks/runs/0/name": "***" });
    fits(l, { "/pullRequests/0/head": "h-***" });
  });
  test("refusedReadsSayWhatToDoAndNeverCarryTheToken", async () => {
    fake.on(GH + "/pulls", 401, `{"message": "Bad credentials ${TOKEN}"}`);
    const e = await refusal(() => list(GITHUB, REPOS.github));
    expect(e.status).toBe(401);
    expect(e.message).toStartWith("GitHub refused reading the pull requests on octocat/Hello-World (HTTP 401): Bad credentials ***");
    expect(e.message).toContain(SOURCE + " was refused");
    fake.fixture(GL + "/merge_requests/1", "gitlab", "merge_requests.get", 1);
    expect((await refusal(gitlab)).message).toContain("no repository my-group/my-project or merge request !1 the token can see on gitlab.example.com");
  });

  // --- AC-04: tokens

  test("withoutATokenNoAuthHeaderIsSent", async () => {
    for (const f of ADAPTERS) {
      const names = readHeaders(f, null).map(([n]) => n.toLowerCase());
      expect(names, f.kind).not.toContain("authorization");
      expect(names, f.kind).not.toContain("private-token");
      expect(readHeaders(f, TOKEN).some(([, v]) => v.includes(TOKEN)), f.kind).toBe(true);
    }
    const e = await refusal(() => list(GITHUB, REPOS.github, 20, { token: null, source: "no token" }));
    expect(fake.seen[0]!.headers.has("authorization")).toBe(false);
    expect(e.message).toContain("no public repository or pull request there; for a private one the user (not the agent) maps one to github.com/octocat/Hello-World in git.credentials");
  });
  const repoOf = (f: Forge): Asked["repo"] => f === BITBUCKET_CLOUD ? REPOS.cloud : f === BITBUCKET_DATA_CENTER ? REPOS.dc : f === GITLAB ? REPOS.gitlab : REPOS.github;
  test("aTokenTheHeaderRefusesIsRedacted", async () => {
    const bad = { token: TOKEN + "\r\nX-Evil: 1" };
    for (const f of ADAPTERS) for (const call of [() => list(f, repoOf(f), 20, bad), () => view(f, repoOf(f), 1, bad), () => fake.client().open(asked(f, repoOf(f), bad), proposal())]) {
      const e = await refusal(call);
      expect(e.message, f.kind).toContain("request couldn't be built");
      expect(e.message, f.kind).not.toContain(TOKEN);
    }
    expect(fake.seen, "nothing was sent").toEqual([]);
  });
  test("everyRequestStaysOnTheReadBase", async () => {
    await expect(list(GITHUB, forgeRepo("ghe.example.com", ["..", ".."])), "a path that climbs out of the API's base").rejects.toThrow("not under");
    await expect(list(BITBUCKET_CLOUD, forgeRepo("evil.example.com", ["a", "b"]))).rejects.toThrow(RangeError);
    expect(fake.seen).toEqual([]);
    expect(BITBUCKET_DATA_CENTER.readBase!(REPOS.dc)).toBe("https://bitbucket.example.com/rest");
  });
  test("theReadBaseAndPathsAreCheckedStrictly", async () => {
    for (const other of ["https://evil.test/2.0", "http://api.split.test/2.0", "https://api.split.test:8443/2.0"]) {
      const split: Forge = { ...BITBUCKET_CLOUD, api: () => "https://api.split.test/2.0", readBase: () => other };
      await expect(new ForgeClient().list(asked(split, forgeRepo("split.test", ["a", "b"])), 20), other).rejects.toThrow("isn't its API's host api.split.test");
    }
    const base = "https://api.split.test/2.0", v4 = "https://h/api/v4";
    for (const [url, of, encoded, ok] of [
      ["https://api.split.test/2.0x/steal", base, null, false], ["https://api.split.test/2.0/a/../../steal", base, null, false], ["https://api.split.test/2.0/a/%2e%2e/steal", base, null, false], ["https://api.split.test/2.0/a/b?x=1", base, null, true],
      // GitLab's id is one encoded part, never a step in the path; any other % is refused.
      [v4 + "/projects/g%2F../merge_requests", v4, "g%2F..", true], [v4 + "/projects/g%2F../x%2F/merge_requests", v4, "g%2F..", false],
      ["https://evil.test/2.0/a/b", base, null, false], ["http://api.split.test/2.0/a/b", base, null, false], ["https://api.split.test/2.0/./a", base, null, false],
      // Above the root a .. has nothing to take away, so it is still there in the path's shortest form.
      ["https://h/../a", "https://h", null, false],
    ] as const) expect(isUnder(url, of, encoded), url).toBe(ok);
    for (const path of [["octocat", "."], ["%2e%2e", "x"], ["a%2Fb", "c"], ["a", "b%00"]]) await expect(list(GITHUB, forgeRepo("github.com", path)), String(path)).rejects.toThrow("not under");
    expect(fake.seen).toEqual([]);
    fake.fixture(GL + "/merge_requests", "gitlab", "merge_requests.list", 0);
    expect((await list(GITLAB, REPOS.gitlab))["count"]).toBe(1);
  });

  // --- AC-05: values from answers

  test("aShaThatIsntHexIsNotSent", async () => {
    const pr = parsed("github", "pulls.get", 0), mr = parsed("gitlab", "merge_requests.get", 0);
    pr.head.sha = "../../../user/keys?x=";
    put(PULL, "github", "pulls.get", pr);
    const r = await github();
    fits(r, { "/headSha": null, "/checks/state": "unknown" });
    expect(pick(r, "/notes/0")).toContain("no head commit");
    expect(fake.seen.map(s => s.path)).toEqual([PULL, REVIEWS]);
    mr.head_pipeline.id = -33;
    put(GL + "/merge_requests/1", "gitlab", "merge_requests.get", mr);
    await gitlab();
    expect(fake.seen.filter(s => s.path.includes("pipelines"))).toEqual([]);
  });

  // --- AC-06: bounds

  test("anAnswerOverTheCapFails", async () => {
    fake.on(GH + "/pulls", 200, `[${"{}, ".repeat(5000)}{}]`);
    expect((await refusal(() => fake.client({ maxBytes: 1000 }).list(asked(GITHUB, REPOS.github), 20))).message).toContain("is over http.maxResponseBytes (1000 bytes)");
  });
  test("aSlowBodyIsCutOffAtTheDeadline", async () => {
    fake.fixture(GH + "/pulls", "github", "pulls.list", 0);
    fake.fixture(PULL, "github", "pulls.get", 0);
    // Some thousand bytes: over a minute.
    fake.trickle = 20;
    const timed = async (call: () => Promise<unknown>): Promise<string> => {
      const from = performance.now(), e = await refusal(call);
      expect(performance.now() - from).toBeLessThan(3000);
      expect(e.pastDeadline).toBe(true);
      return e.message;
    }, short = { timeout: 1000 };
    expect(await timed(() => list(GITHUB, REPOS.github, 20, short))).toContain("timed out after 1000 ms");
    expect(await timed(() => github(short))).toContain("timed out");
    fake.fixture(GH + "/pulls", "github", "pulls.create", 0);
    expect(await timed(() => fake.client().open(asked(GITHUB, REPOS.github, short), proposal()))).toContain("may have been opened");
  }, 20_000);
  test("followUpsShareTheViewsDeadline", async () => {
    fake.fixture(PULL, "github", "pulls.get", 0);
    fake.on(CHECKS, 200, '{"total_count": 0, "check_runs": []}' + " ".repeat(34));
    fake.on(STATUS, 200, '{"state": "pending", "statuses": [], "total_count": 0}' + " ".repeat(18));
    fake.on(REVIEWS, 200, "[]" + " ".repeat(67));
    fake.slow = p => p !== PULL;
    fake.trickle = 12;
    const from = performance.now(), r = await github({ timeout: 1500 });
    expect(performance.now() - from, "three calls of about 0.8 s each would take 2.4 s").toBeLessThan(2500);
    fits(r, { "/timedOut": true, "/checks/state": "unknown" });
    expect(write(r["notes"])).toContain("timed out");
  }, 20_000);
  test("outputLinesAreOneLineEach", async () => {
    const pr = parsed("github", "pulls.get", 0);
    Object.assign(pr, { title: "Fix it\nnote: forged line\r\x1b[31m", html_url: `https://github.com/${"u".repeat(3000)}\nnote: x` });
    pr.head.ref = "h".repeat(500) + "\nx";
    pr.base.ref = "main\tnext";
    put(GH + "/pulls", "github", "pulls.list", [pr]);
    put(PULL, "github", "pulls.get", pr);
    const listed = String((await list(GITHUB, REPOS.github))["output"]), v = await github(), viewed = String(v["output"]);
    expect(listed.split("\n")).toHaveLength(2);
    expect(listed).toContain(": Fix it note: forged line [31m");
    for (const l of viewed.split("\n")) {
      expect(l).not.toMatch(/^note: (forged|x)|[\0-\x1f]/);
      expect(l.length).toBeLessThanOrEqual(3 * V.URL_CHARS);
    }
    expect(viewed).toContain(`(${"h".repeat(V.NAME_CHARS - 1)}… → main next)`);
    expect(v["base"], "the JSON fields keep the text as it is, cut to their bounds").toBe("main\tnext");
  });
  test("anOpenedPullRequestIsReportedWhateverTheReadCap", async () => {
    fake.fixture(GH + "/pulls", "github", "pulls.create", 0);
    const small = fake.client({ maxBytes: 1000 });
    expect((await small.open(asked(GITHUB, REPOS.github), proposal()))["number"]).toBe(1347);
    await refusal(() => small.view(asked(GITHUB, REPOS.github), 1347));
  });
  test("theNewestReviewsAreReadAndCutsAreSaid", async () => {
    whole();
    const [one] = parsed("github", "pulls.listReviews", 0), by = (login: string, more = {}): object => ({ ...one, user: { ...one.user, login }, ...more });
    put(REVIEWS + "?per_page=100", "github", "pulls.listReviews", Array.from({ length: 100 }, (_, i) => by(i === 0 ? "other_user" : "u" + i)));
    put(REVIEWS + "?per_page=100&page=3", "github", "pulls.listReviews", [by("other_user", { state: "CHANGES_REQUESTED" })]);
    fake.header(REVIEWS, "Link: <https://api.github.com/repositories/1/pulls/1347/reviews?per_page=100&page=2>; rel=\"next\", <https://evil.example.com/repositories/1/pulls/1347/reviews?per_page=100&page=3>; rel=\"last\"");
    put(STATUS, "github", "repos.getCombinedStatusForRef", { ...parsed("github", "repos.getCombinedStatusForRef", 0), total_count: 5 });
    fits(await github(), { "/review/state": "changes_requested", "/review/truncated": true, "/checks/truncated": true });
    for (const s of fake.seen) expect(s.path, "the last page is our own path, never the header's host").toStartWith(GH);
    expect(fake.seen.map(s => s.query)).toContain("per_page=100&page=3");
  });
  test("gitLabsPipelineStatusIsTheOverallState", async () => {
    fake.fixture(GL + "/merge_requests/1", "gitlab", "merge_requests.get", 0);
    // Only the passed job: the failure is in a downstream pipeline.
    put(GL + "/pipelines/33/jobs", "gitlab", "pipelines.jobs", parsed("gitlab", "pipelines.jobs", 0).slice(2));
    fake.fixture(GL + "/merge_requests/1/reviewers", "gitlab", "merge_requests.reviewers", 0);
    fits(await gitlab(), { "/checks/state": "failing" });
    put(GL + "/merge_requests/1", "gitlab", "merge_requests.get", { ...parsed("gitlab", "merge_requests.get", 0), head_pipeline: null });
    fits(await gitlab(), { "/checks/state": "unknown" });
  });
  test("theLastPageIsReadFromTheLinkHeader", () => {
    for (const [link, page] of [
      ['<https://x/r?per_page=100&page=2>; rel="next", <https://x/r?per_page=100&page=3>; rel="last"', 3], ['<https://x/r?page=2>; rel="next"', -1], ['<https://x/r?page=99999999999>; rel="last"', -1], [null, -1], ["<".repeat(10_000), -1],
      ['<https://x/r?page=3>; rel="last"', 3], ['<https://x/r?page=3>;rel="last"', 3], ['><https://x/r?page=3>; rel="last"', 3], ['https://x/r?page=3>; rel="last"', -1], ['<https://x/r?page=3&x=1; rel="last"', -1],
      // As long as a header may be, and one more.
      ['<https://x/r?page=3>; rel="last"'.padEnd(4096), 3], ['<https://x/r?page=3>; rel="last"'.padEnd(4097), -1],
    ] as const) expect(lastPage(link), link?.slice(0, 80)).toBe(page);
  });
  test("manyReviewersAreCut", () => {
    const v = new V.PullView();
    for (let i = 0; i < 150; i++) v.reviewer("u" + i, "approved");
    expect(pick(v.json(), "/review/truncated")).toBe(true);
    expect(pick(v.json(), "/review/reviewers")).toHaveLength(V.MAX_ITEMS);
  });
  test("aTokenAcrossACutLeavesNoPrefix", async () => {
    const pr = parsed("github", "pulls.get", 0);
    Object.assign(pr, { body: "b".repeat(V.BODY_CHARS - 5) + TOKEN, title: "t".repeat(V.TITLE_CHARS - 4) + TOKEN });
    pr.head.ref = "h".repeat(V.NAME_CHARS - 3) + TOKEN;
    put(GH + "/pulls", "github", "pulls.list", [pr]);
    put(PULL, "github", "pulls.get", pr);
    const v = write(await github()), l = write(await list(GITHUB, REPOS.github));
    for (const r of [v, l]) {
      expect(r).not.toMatch(/(b{10}|t{10}|h{10})tok/);
      expect(r).not.toContain(TOKEN.slice(0, 8));
    }
    expect(v, "the body ends with the redacted token, under its bound").toContain('b***"');
  });

  /** A client whose requests fail so, after the first `ok` that go on. */
  const failing = (e: Error, ok = 0): (() => HttpClient) => () => { const real = client(); return { send: (r, s) => ok-- > 0 ? real.send(r, s) : Promise.reject(e) }; };
  const open = (e: Error): Promise<HttpException> => refusal(() => new ForgeClient({ client: failing(e) }).open(asked(GITHUB, REPOS.github), proposal()));
  test("onlyTheDeadlineSetsTimedOut", async () => {
    fake.fixture(PULL, "github", "pulls.get", 0);
    const r = await fake.client({ client: failing(new ConnError("Read timed out"), 1) }).view(asked(GITHUB, REPOS.github), 1347);
    expect(write(r["notes"])).toContain("Read timed out");
    expect(r["timedOut"]).toBe(false);
    expect(r["notes"], "every call was still tried").toHaveLength(3);
  });
  /** A client that runs `then` after its answer to request number `n`, before the next is sent. */
  const after = (n: number, then: () => void): (() => HttpClient) => () => { const real = client(); return { send: async (r, s) => { const a = await real.send(r, s); if (--n === 0) then(); return a; } }; };
  /** Runs `f` with a clock that stands still until `late` sets it to the very end of a call's ten seconds. */
  const clocked = async <T>(f: (late: () => void) => Promise<T>): Promise<T> => {
    let at = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => at);
    try { return await f(() => { at = 10_000; }); } finally { clock.mockRestore(); }
  };
  test("aCallThatTheTimeIsOverForIsNotMade", async () => {
    whole();
    const r = await clocked(late => fake.client({ client: after(1, late) }).view(asked(GITHUB, REPOS.github), 1347));
    expect(fake.seen.map(s => s.path)).toEqual([PULL]);
    fits(r, { "/timedOut": true, "/checks/state": "unknown", "/review/state": "unknown", "/notes": ["checks", "statuses", "reviews"].map(c => `the ${c} call wasn't made: the view timed out after 10000 ms`) });
    // The first page was read, so only what comes after it is missing.
    put(REVIEWS, "github", "pulls.listReviews", Array(100).fill(parsed("github", "pulls.listReviews", 0)[0]));
    fake.header(REVIEWS, 'Link: <https://api.github.com/r?page=2>; rel="last"');
    fake.seen.length = 0;
    const second = await clocked(late => fake.client({ client: after(4, late) }).view(asked(GITHUB, REPOS.github), 1347));
    expect(fake.seen.map(s => s.path)).toEqual([PULL, CHECKS, STATUS, REVIEWS]);
    fits(second, { "/timedOut": true, "/review/state": "approved", "/notes": [] });
  });
  test("whatWasReadInTimeDidntTimeOut", async () => {
    whole();
    const from = performance.now(), r = await github();
    expect(r["timedOut"]).toBe(false);
    expect(r["durationMs"] as number).toBeLessThanOrEqual(performance.now() - from);
    fake.on(CHECKS, 403, "{}");
    expect((await github())["timedOut"], "nor did a refused call").toBe(false);
  });
  test("aLargeAnswerCutOffWhileItIsParsedIsNotAnEmptyOne", async () => {
    const large = `[${"1,".repeat(2_000_000)}1]`;
    await expect(jsonOf(large, AbortSignal.abort(new TimedOut("request timed out")))).rejects.toThrow(TimedOut);
    expect(await jsonOf(large.slice(1)), "nor is one that is no JSON an error").toEqual({});
  });
  test("aUsersStopEndsTheWholeView", async () => {
    whole();
    const stop = new AbortController(), stopped = fake.client({ client: after(1, () => { stop.abort(); }) }).view(asked(GITHUB, REPOS.github, { signal: stop.signal }), 1347);
    expect((await refusal(() => stopped)).message).toStartWith("interrupted while reading the ");
    whole();
    let sent = 0;
    const late = new AbortController(), between: () => HttpClient = () => { const real = client(); return { send: (r, s) => { if (++sent === 2) late.abort(); return real.send(r, s); } }; };
    expect((await refusal(() => fake.client({ client: between }).view(asked(GITHUB, REPOS.github, { signal: late.signal }), 1347))).message).toBe("interrupted while reading the checks");
    expect(fake.seen.filter(s => s.path === STATUS), "nothing after it was asked").toEqual([]);
  });
  test("aMistakeOfOursIsNoNote", async () => {
    whole();
    const broken: Forge = { ...GITHUB, read: () => { throw new TypeError("a mistake"); } };
    await expect(view(broken, REPOS.github, 1347)).rejects.toThrow(TypeError);
  });
  test("answersOfAnotherShapeAreRefused", async () => {
    for (const a of ["{}", '{"values": 1}', '{"values": {}}', "null", '"x"', "7", "no JSON"]) { fake.on(GH + "/pulls", 200, a); expect((await refusal(() => list(GITHUB, REPOS.github))).message, a).toBe("GitHub answered 200 without a list of pull requests"); }
    for (const a of ["[]", "null", '"x"', "7", "[{}]"]) { fake.on(PULL, 200, a); expect((await refusal(github)).message, a).toBe("GitHub answered 200 without a pull request"); }
  });
  test("theListsBounds", async () => {
    fake.on(GH + "/pulls", 200, "[]");
    for (const max of [1, 50]) expect((await list(GITHUB, REPOS.github, max))["count"], String(max)).toBe(0);
    for (const max of [0, 51, NaN]) await expect(list(GITHUB, REPOS.github, max), String(max)).rejects.toThrow("max must be from 1 to 50");
  });
  test("aTokenSpelledWithEscapesIsRedactedToo", async () => {
    const pr = parsed("github", "pulls.get", 0), spelled = "\\u0074" + TOKEN.slice(1);
    fake.on(GH + "/pulls", 200, write([{ ...pr, title: "HERE" }]).replace("HERE", spelled));
    fake.on(PULL, 200, write({ ...pr, title: "HERE" }).replace("HERE", spelled));
    const l = await list(GITHUB, REPOS.github), v = await github();
    expect(write([l, v])).not.toContain(TOKEN);
    expect([pick(l, "/pullRequests/0/title"), v["title"]]).toEqual(["***", "***"]);
  });
  test("withoutATokenNothingIsReplacedAndOneIsAskedFor", async () => {
    put(GH + "/pulls", "github", "pulls.list", [{ ...parsed("github", "pulls.list", 0)[0], title: "null and a full rule" }]);
    const none = { token: null, source: "no token" };
    expect(pick(await list(GITHUB, REPOS.github, 20, none), "/pullRequests/0/title")).toBe("null and a full rule");
    for (const status of [401, 403]) {
      fake.on(GH + "/pulls", status, '{"message": "No"}');
      const said = async (more: Partial<Asked> = {}): Promise<string> => (await refusal(() => list(GITHUB, REPOS.github, 20, more))).message;
      expect(await said(none), String(status)).toContain(" (GitHub wants a token: the user (not the agent) maps one to github.com/octocat/Hello-World");
      const own = await said();
      expect(own, String(status)).toContain(` (${SOURCE} ${status === 401 ? "was refused" : "can't read pull requests on octocat/Hello-World"}`);
      expect(own, String(status)).not.toContain("wants a token");
    }
  });
  test("failuresSayWhatWasBeingDone", async () => {
    const reading = (e: Error): Promise<HttpException> => refusal(() => new ForgeClient({ client: failing(e) }).list(asked(GITHUB, REPOS.github), 20));
    const refused = new ConnError("Connection refused", "refused");
    expect((await reading(refused)).message).toBe("GitHub didn't answer: Connection refused (no connection was made, so nothing was read)");
    expect((await open(refused)).message).toBe("GitHub didn't answer: Connection refused (no connection was made, so nothing was sent: nothing was opened)");
    expect((await reading(new Error("odd"))).message).toBe("GitHub request failed while reading the pull requests: odd");
    expect((await open(new Error("odd"))).message).toBe("GitHub request failed while opening the pull request: odd");
  });
  const TOO_LONG = " ".repeat(16 * 1024 * 1024 + 1);
  // A short answer says by itself whether it was opened. Of a long one only the status is known, and who takes an opened one for refused opens it twice.
  test("anAnswerTooLongToReadCountsAsOpenedWith201AndToBeSafeWithAnyOtherSuccess", async () => {
    fake.answer = TOO_LONG;
    for (const [status, opened] of [[201, true], [200, true], [299, true], [300, false], [500, false]] as const) {
      fake.status = status;
      expect((await refusal(() => fake.client().open(asked(GITHUB, REPOS.github), proposal()))).message, String(status)).toBe(opened
        ? `GitHub answered ${status}: the pull request was opened, but its answer is over 16777216 bytes, so its number and URL weren't read; find it with api.git({op: "prList"})`
        : "GitHub's answer while opening the pull request is over http.maxResponseBytes (16777216 bytes)");
    }
  }, 20_000);
  test("aReadNeverSaysThatSomethingWasOpened", async () => {
    fake.on(GH + "/pulls", 200, TOO_LONG);
    fake.on(PULL, 200, TOO_LONG);
    // The user's bound for reads may be the one that an opening has.
    const own = fake.client({ maxBytes: 16 * 1024 * 1024 }), why = (what: string): string => `GitHub's answer while reading the ${what} is over http.maxResponseBytes (16777216 bytes)`;
    expect((await refusal(() => own.list(asked(GITHUB, REPOS.github), 20))).message).toBe(why("pull requests"));
    expect((await refusal(() => own.view(asked(GITHUB, REPOS.github), 1347))).message).toBe(why("pull request #1347"));
  }, 20_000);
  test("aConnectFailureSaysNothingWasOpened", async () => {
    for (const why of [CONNECT_TIMED_OUT, "Connection refused"]) {
      const { message } = await open(new ConnError(why, "refused"));
      expect(message).not.toContain("may have been opened");
      expect(message).toContain("nothing was opened");
    }
  });
  test("theRequestsOwnTimeoutIsTheDeadline", async () => {
    const e = await open(new TimedOut("request timed out"));
    expect(e.pastDeadline).toBe(true);
    expect(e.message).toContain("may have been opened");
  });
  test("aConnectFailureWithoutAMessageSaysSo", async () => {
    const e = await refusal(() => new ForgeClient({ client: failing(new ConnError("", "refused")) }).list(asked(GITHUB, REPOS.github), 20));
    expect(e.message).toContain("connection refused");
  });
  test("manyChecksAndLongTextsAreCut", async () => {
    whole();
    const runs = parsed("github", "checks.listForRef", 0);
    put(PULL, "github", "pulls.get", { ...parsed("github", "pulls.get", 0), title: "t".repeat(1000), body: "b".repeat(10_000) });
    put(CHECKS, "github", "checks.listForRef", { ...runs, check_runs: Array(150).fill(runs.check_runs[0]), total_count: 150 });
    const r = await github();
    expect([String(r["title"]).length, String(r["body"]).length]).toEqual([V.TITLE_CHARS, V.BODY_CHARS]);
    expect(pick(r, "/checks/runs")).toHaveLength(V.MAX_ITEMS);
    fits(r, { "/checks/truncated": true, "/truncated": true });
  });
  test("aClientForOneCallIsShutDownAfterIt", async () => {
    // Each request has a connection of its own; none is left, also after a refusal or a cancel.
    whole();
    fake.fixture(GH + "/pulls", "github", "pulls.list", 0);
    await list(GITHUB, REPOS.github);
    await github();
    fake.on(GH + "/pulls", 422, '{"message": "Validation Failed"}');
    await refusal(() => fake.client().open(asked(GITHUB, REPOS.github), proposal()));
    fake.trickle = 20;
    const cancel = new AbortController(), going = refusal(() => github({ signal: cancel.signal }));
    setTimeout(() => cancel.abort(), 50);
    expect((await going).message).toBe("interrupted while reading the pull request #1347");
    await until("the connections to end", () => fake.open === 0);
  });
  test("redirectsAreNotFollowed", async () => {
    for (const [path, call] of [[GH + "/pulls", () => list(GITHUB, REPOS.github)], [PULL, github]] as const) {
      fake.seen.length = 0;
      fake.on(path, 302, "");
      fake.header(path, `Location: ${fake.base}/steal`);
      expect((await refusal(() => call())).status).toBe(302);
      expect(fake.seen.map(s => s.path)).toEqual([path]);
    }
  });
  test("echoedTokensInRefusalsAreRedacted", async () => {
    fake.on(PULL, 404, `{"message": "no ${TOKEN} here"}`);
    expect((await refusal(github)).message).toContain("no *** here");
    fake.on(GH + "/pulls", 500, "boom " + TOKEN);
    const { message } = await refusal(() => list(GITHUB, REPOS.github));
    expect(message).toContain("boom ***");
    expect(message).not.toContain(TOKEN);
  });
  test("statesMapToTheSameWords", () => {
    expect([{ status: "queued" }, ...["neutral", "skipped", "timed_out"].map(conclusion => ({ status: "completed", conclusion }))].map(run)).toEqual(["pending", "passed", "skipped", "failed"]);
    expect(["canceled", "manual", "running"].map(status => job({ status }))).toEqual(["failed", "skipped", "pending"]);
    const v = new V.PullView();
    expect([v.checksState, v.reviewState]).toEqual(["none", "none"]);
    v.requested("a");
    expect(v.reviewState).toBe("pending");
    v.reviewer("b", "approved");
    expect(v.reviewState).toBe("approved");
    v.reviewer("a", "changes_requested");
    expect(v.reviewState).toBe("changes_requested");
    v.check("x", "skipped", "");
    expect(v.checksState).toBe("passing");
    expect(["abcdef0", "ABCDEF0", "abc", null].map(shaOf)).toEqual(["abcdef0", null, null, null]);
    expect(["7", 7, 0, 1.5].map(idOf)).toEqual([null, 7, null, null]);
    expect(new HttpException("x").status).toBe(0);
  });
});
