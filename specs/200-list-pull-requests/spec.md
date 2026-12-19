# Spec 200 — Listing and viewing pull requests

Status: Draft · Phase: After v0.1 · Created: 2026-12-18

## Summary

`api.git` can open a pull request on every forge adapter (specs 114, 172, 173) but can't read one back. Two read-only ops close that gap on the same adapters: `prList` lists the repository's open pull requests, and `prView` shows one pull request's state, checks and review status. They use the adapter for the remote's host, the git host's token from `git.credentials`, the session's HTTP client (the egress proxy and its rules) and answers read up to `http.maxResponseBytes`. The result has git's shape (spec 135) plus the pull request fields, the same on every host.

## Roadmap items

- Listing and viewing pull requests from `api.git` on every forge adapter (GitHub, GitHub Enterprise Server, GitLab, Gitea/Forgejo, Bitbucket Cloud and Data Center): open pull requests for the repository and one pull request's state, checks and review status, with fake-server and contract tests (spec 200)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I ask the agent which pull requests are open, and it lists them from the repository's host, whatever host that is | Roadmap |
| — | After the agent opens a pull request, it reads back whether CI passed and whether a reviewer approved or asked for changes, then fixes what failed | Roadmap |
| — | My token for the host is used for reading too, and still goes only to that host's API, never into a log, an event or the agent's view | D-208, D-228 |

## Design

| Part | Choice |
| --- | --- |
| Calls | `api.git({op: "prList", remote?, max?})`: open pull requests, newest first, `max` 1 to 50 (default 20). `api.git({op: "prView", number, remote?})`: one pull request, open or not. Both take `timeoutMs` as every git op does |
| Repository | From the remote's push URL through `Forges`, as `pr` finds it (https, ssh and scp-like; a self-hosted host only from the user's `git.hosts`) |
| Permission | Git reads (`git-read`): no question in any mode, allowed in plan mode, refused offline; the network rules still decide the API host |
| Token | The git host's `git.credentials` key, as for `pr`; sent only to the adapter's API for that host, checked before each request. Without a key the request goes without one (public repositories read without a token); a 401, 403 or 404 then says how to map one |
| List result | `{pullRequests: [{number, title, url, state, draft, head, base, author, updatedAt}], count, truncated, repository, provider, host}` and git's `exitCode` 0, `output`, `timedOut`, `durationMs` |
| View result | `{number, title, url, state ("open", "closed", "merged"), draft, head, base, author, updatedAt, headSha, body, mergeable (true, false or null), checks: {state, total, passed, failed, pending, skipped, runs: [{name, state, url}], truncated}, review: {state, approvals, changesRequested, reviewers: [{name, state}], truncated}, notes, repository, provider, host}` and git's fields |
| States | Checks: `passing`, `failing`, `pending`, `none`, `unknown` (a source refused and no failure known); each run `passed`, `failed`, `pending` or `skipped`. Review: `changes_requested`, `unknown` (the reviews call refused), `approved`, `pending` (reviewers asked, none decided), `none`; each reviewer `approved`, `changes_requested`, `commented` or `pending` |
| Follow-up calls | A view reads the pull request first; checks and reviews are separate calls on most hosts. A refused follow-up call doesn't fail the view: its part says `unknown` and `notes` gives the host's reason |
| Limits | One deadline (`timeoutMs`) for the whole call, every body and follow-up included; each answer read up to `http.maxResponseBytes` (an answer over it fails the call; a create answer for `pr` is read up to 16 MB, so an opened pull request is always reported); at most 50 pull requests and 100 check runs and reviewers; titles 256, body 4,000, names 200 characters |
| Events | `git.pr_listed` (`provider`, `host`, `repository`, `count`, `truncated`) and `git.pr_viewed` (`provider`, `host`, `repository`, `number`, `state`, `checks`, `review`), host-stamped; `api.call` as for every call; `git.credentials_needed` on a refused token |

### Per host

| Host | List | View | Checks | Review |
| --- | --- | --- | --- | --- |
| GitHub, Enterprise Server | `GET /repos/O/R/pulls?state=open` | `GET /repos/O/R/pulls/N` | `GET /repos/O/R/commits/SHA/check-runs` and `…/status` | `GET /repos/O/R/pulls/N/reviews`, `requested_reviewers` |
| GitLab | `GET /projects/ID/merge_requests?state=opened` | `GET /projects/ID/merge_requests/IID` | `head_pipeline` (its status is the overall state), then `GET /projects/ID/pipelines/PID/jobs` | `GET /projects/ID/merge_requests/IID/reviewers` |
| Gitea, Forgejo | `GET /repos/O/R/pulls?state=open` | `GET /repos/O/R/pulls/N` | `GET /repos/O/R/commits/SHA/status` | `GET /repos/O/R/pulls/N/reviews`, `requested_reviewers` |
| Bitbucket Cloud | `GET /repositories/W/R/pullrequests?state=OPEN` | `GET /repositories/W/R/pullrequests/ID` | `GET …/pullrequests/ID/statuses` | `participants` |
| Bitbucket Data Center | `GET /rest/api/latest/projects/P/repos/R/pull-requests?state=OPEN` | `GET …/pull-requests/ID` and `…/merge` | `GET /rest/build-status/latest/commits/SHA` | `reviewers` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `prList` returns the open pull requests (GitLab merge requests) of the remote's repository on each of the six adapters, up to `max` (1–50, default 20), with `number`, `title`, `url`, `state`, `draft`, `head`, `base`, `author` and `updatedAt`; `truncated` is true when the page was full. Any other field, a `max` outside the range or a non-integer is refused before anything is sent. |
| AC-02 | `prView` returns one pull request's `state` (`open`, `closed` or `merged`), `draft`, branches, `headSha`, `body` (cut to 4,000 characters), `mergeable` and its checks and review status as in the design, mapped from each host's own states. `number` must be a whole number from 1. |
| AC-03 | A follow-up call (checks, reviews, mergeability) that the host refuses leaves the view standing: that part's `state` is `unknown` and `notes` names the host's reason. A refusal of the pull request itself throws, naming the product, the status and the reason, with the 401/403 and 404 hints of `pr`. |
| AC-04 | Tokens: a mapped token must be printable ASCII without spaces or control characters, or start-up stops naming its secret; any error building or sending a request is redacted. The git host's key's token is sent only to the adapter's API for that host (Bitbucket Cloud's `api.bitbucket.org`, GitHub's `api.github.com`, the git host itself for the others), checked before each request; redirects aren't followed; no token appears in a result, error, event or log. Without a mapped key the request carries no token. A 401 or 403 emits `git.credentials_needed`. |
| AC-05 | Values taken from an answer and used in a later request's path (a commit SHA, a pipeline id) are checked first (hex SHA, positive integer); one that isn't is not sent, and that part says `unknown`. |
| AC-06 | Bounds: each answer is read up to `http.maxResponseBytes`; one over it fails the call with a message naming the setting. Lists hold at most 50 pull requests, 100 check runs and 100 reviewers, with `truncated` set when cut (`checks.truncated`, `review.truncated`). One deadline covers the whole call, the bodies and follow-ups included; the follow-ups it leaves no time for are notes and `timedOut` is true. The `output` lines are one line per item, every field cut and whitespace folded; the whole result is redacted once. Every request goes through the session's client (the egress proxy and its rules); each call's client is shut down after it. |
| AC-07 | Both ops are git reads: no question in `ask`, `accept-edits` or `auto`, allowed in plan mode, refused in offline mode and in a session without network. Each successful call emits `git.pr_listed` or `git.pr_viewed` with a host-stamped envelope; both are in `EventTypes` and `contracts/events/events.schema.json`. |
| AC-08 | Contract tests: every new call has an operation in `contracts/forges/<forge>/contract.json` (new folders `gitlab` and `gitea`), written from the product's public API description with the URL and the day; `ForgeContractTest` checks the path, query, headers and auth header sent and the adapter's reading of each fixture, and the fakes the adapter tests use answer only in shapes the contracts allow. |
| AC-09 | Fake-server tests per adapter for list and view (states, checks, reviews, a refused follow-up, a refused token, an oversized answer, a bad SHA), `GitOperations` field and offline tests, and a session test that runs both ops through `api.git` and checks the events and that the token stays out of the log. |
| AC-10 | Docs: `api.d.ts` and `docs/api.md`, `guide.md`, the user guide's git section and `docs/contract-tests.md` describe the ops, their result and the token rule. |

## Out of scope

- Closed or merged pull requests in the list, filters (author, label, branch) and more than one page.
- Comments, diffs, files and commits of a pull request.
- Changing a pull request: merge, close, approve, comment, request reviewers, re-run checks.
- Required-check and branch-protection rules: whether the host would let it merge beyond `mergeable`.
- GitLab approval rules (`approvals_required`): the review status comes from the reviewers' own states.

## Open questions

| ID | Question | Default meanwhile |
| --- | --- | --- |
| Q-1 | Op names: `prList` and `prView`, or `prs` and a `number` on `pr`? | `prList` and `prView`: `pr` stays a write, the new ops are reads, and each op has one permission kind |
| Q-2 | Permission: plain git reads, or ask before reading a host's API? | Git reads, as `fetch` is: reading changes nothing, and the network rules still decide whether the API host is reached |
| Q-3 | Without a mapped token: refuse, or send without one? | Send without one, so public repositories work; a 401, 403 or 404 says how to map a key |
| Q-4 | Titles, bodies, check names and reviewer names are written by other people and reach the model. Mark them? | Returned as data in the JSON result, as `api.http` and `api.fetch` answers are; no extra marking |

## Dependencies and assumptions

- Specs 114, 135, 172 and 173 (D-148, D-170, D-208, D-228): the adapters, the token rules and the result shape. D-204 and spec 168: the contract tests. D-054: `http.maxResponseBytes`.
- Assumption: GitHub fine-grained tokens read check runs and commit statuses with the repository's read permissions; if a host refuses one, AC-03 keeps the view.
- Assumption: Bitbucket Data Center's build statuses stay at `/rest/build-status/latest` (its OpenAPI description 10.0), on the same host as the API, so the token's host doesn't change.
