# Plan 200 — Listing and viewing pull requests

Spec: `spec.md` · Status: Draft · Created: 2026-12-18

## Approach

- `jharness-net`, `dev.jharness.net.forge`:
  - `PullReader` (new): one product's read calls. Its read base (the adapter's API by default; Data Center's `https://HOST/rest`, still the git host), the GET headers with the token's header, the list and view paths, the follow-up calls a view needs, and how to read each answer into `Listed` or `PullView`.
  - `PullView` (new): the view being built, with the shared mapping of check and reviewer states and the result's JSON and `output`.
  - Readers for each adapter: `GitHubReader` (github.com and Enterprise Server), `GitLabReader`, `GiteaReader` (Gitea and Forgejo), `BitbucketCloudReader`, `BitbucketDataCenterReader`; `Forge.reader()` returns the adapter's.
  - `ForgeClient.list` and `ForgeClient.view`: one client per call, shut down after it when it is the session's; each request checked against the read base (`sameOrigin`, as `open` does); answers read through a capped stream up to `http.maxResponseBytes`; refusals in the product's words with the token redacted. `open` reads through the same cap.
  - `HttpOperations.forges()` passes the cap and client ownership.
- `jharness-process`: `GitOperations` gains `prList` and `prView` in `FIELDS` (reads: not in `WRITES`), their field checks, `pullTarget(req)` (remote, adapter, repository; offline refused), `token(ForgeRepo)` and `tokenSource(ForgeRepo)`, the summary lines; `run` refuses them as it refuses `pr`.
- `jharness-sandbox`: `HostApi.git` sends both ops to `pullRead`, which runs them through `call` (git read), emits `git.pr_listed` or `git.pr_viewed`, and `git.credentials_needed` on a 401 or 403. `api.d.ts` and `docs/api.md`.
- `jharness-events`: the two event types in `EventTypes`; `contracts/events/events.schema.json`.
- `contracts/forges/`: list, view and follow-up operations in `github`, `bitbucket` and `bitbucket-datacenter`; new `gitlab` and `gitea` folders. `ForgeContractTest` learns GET operations (no body, a `query`, any auth header) and JSON-pointer expectations.
- Docs: user guide git section, `guide.md`, `docs/contract-tests.md`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Same binary; no library, reflection or resource added | Yes |
| II Host owns side effects | The host builds and sends every request; the agent only names the op, remote, number and max; both ops go through `call` and permissions | Yes |
| III Untrusted | No isolate change; no limit removed | Yes |
| IV No shell | No new process: `git remote get-url` through `ProcessRunner`, as `pr` | Yes |
| V Proxy | Every request through `HttpOperations.forges()` (the session's `HttpClients` client, the egress proxy, no redirects); no new client or socket | Yes |
| VI Strings | JSON in, a JSON string out | Yes |
| VII Safe by default | Reads only, so git-read permission as `fetch`. Tokens from the user's settings, keyed by the git host, sent only to the adapter's read base on that host (checked per request); answers' values checked before use in a path; secrets never in results, events or logs; no limit changed | Yes |
| VIII Events | `git.pr_listed` and `git.pr_viewed`, host-stamped, plus `api.call` and `git.credentials_needed` | Yes |
| IX Native first | JDK and Jackson tree APIs only; native build in CI | Yes |
| X Tested | Fake-server tests per adapter, contract tests, git and session tests; the security rules in the table below each have a test | Yes |
| XI Spec first | This spec; every task names its criteria | Yes |

## Design

### Calls per host

Paths are under the read base.

| Host | Read base | Auth header | List | View | Follow-ups |
| --- | --- | --- | --- | --- | --- |
| GitHub | `https://api.github.com`, `https://HOST/api/v3` | `Authorization: Bearer` | `/repos/O/R/pulls?state=open&per_page=M` | `/repos/O/R/pulls/N` | `/repos/O/R/commits/SHA/check-runs?per_page=100`, `/repos/O/R/commits/SHA/status?per_page=100`, `/repos/O/R/pulls/N/reviews?per_page=100` |
| GitLab | `https://HOST/api/v4` | `PRIVATE-TOKEN` | `/projects/ID/merge_requests?state=opened&order_by=created_at&sort=desc&per_page=M` | `/projects/ID/merge_requests/IID` | `/projects/ID/pipelines/PID/jobs?per_page=100` (with a head pipeline), `/projects/ID/merge_requests/IID/reviewers` |
| Gitea, Forgejo | `https://HOST/api/v1` | `Authorization: token` | `/repos/O/R/pulls?state=open&sort=newest&limit=M` | `/repos/O/R/pulls/N` | `/repos/O/R/commits/SHA/status?limit=50`, `/repos/O/R/pulls/N/reviews?limit=50` |
| Bitbucket Cloud | `https://api.bitbucket.org/2.0` | `Authorization: Bearer` | `/repositories/W/R/pullrequests?state=OPEN&pagelen=M` | `/repositories/W/R/pullrequests/ID` | `/repositories/W/R/pullrequests/ID/statuses?pagelen=100` |
| Bitbucket Data Center | `https://HOST/rest` | `Authorization: Bearer` | `/api/latest/projects/P/repos/R/pull-requests?state=OPEN&limit=M` | `/api/latest/projects/P/repos/R/pull-requests/ID` | `/api/latest/projects/P/repos/R/pull-requests/ID/merge`, `/build-status/latest/commits/SHA?limit=100` |

### States

| Host | Pull request | Check run → `passed` / `failed` / `pending` / `skipped` | Reviewer → `approved` / `changes_requested` / `commented` / `pending` |
| --- | --- | --- | --- |
| GitHub | `merged` true → merged; `state` | check run: not `completed` → pending; `success`, `neutral` → passed; `skipped`, `stale` → skipped; other conclusions → failed. Status: `success` → passed, `pending` → pending, `error`, `failure` → failed | latest review per user: `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED` (only if none before), `DISMISSED` → commented; `requested_reviewers` → pending |
| GitLab | `opened` → open, `merged`, `closed` and `locked` → closed | job `success` → passed; `failed` → failed (skipped with `allow_failure`); `canceled` → failed; `skipped`, `manual` → skipped; others → pending | `approved`, `requested_changes` → changes_requested, `reviewed` → commented, others → pending |
| Gitea, Forgejo | `merged` true → merged; `state` | `success`, `warning` → passed; `error`, `failure` → failed; `skipped` → skipped; `pending` → pending | `APPROVED`, `REQUEST_CHANGES`, `COMMENT` → commented, `REQUEST_REVIEW` → pending; dismissed reviews skipped; `requested_reviewers` → pending |
| Bitbucket Cloud | `OPEN`, `MERGED`, `DECLINED` and `SUPERSEDED` → closed | `SUCCESSFUL` → passed, `INPROGRESS` → pending, `FAILED`, `STOPPED` → failed | participant `state` `approved`, `changes_requested`; a reviewer without one → pending |
| Bitbucket Data Center | `OPEN`, `MERGED`, `DECLINED` → closed | `SUCCESSFUL` → passed, `INPROGRESS` → pending, `FAILED`, `CANCELLED` → failed, `UNKNOWN` → pending | `APPROVED`, `NEEDS_WORK` → changes_requested, `UNAPPROVED` → pending |

- Checks overall (review F1): `failing` if any run failed, else `unknown` if a source was refused or timed out, else `pending` if any is pending, else `passing` with at least one run, else `none`. On GitLab the head pipeline's status decides (review F8: downstream pipelines and manual jobs count); no head pipeline is `unknown`.
- Review overall: `changes_requested` if any reviewer's state is, else `unknown` if the reviews call was refused, else `approved` with at least one approval, else `pending` with any reviewer, else `none`. GitHub reads the first page of reviews and, when it is full, the last page (newest); `review.truncated` says pages were skipped.
- `mergeable` means "no conflicts" where the host says: GitHub and Gitea `mergeable`; GitLab `has_conflicts` (null while `detailed_merge_status` is `checking`, `unchecked`, `preparing` or `approvals_syncing`); Data Center's `/merge` `conflicted` (null for `UNKNOWN`); Bitbucket Cloud null.

### Limits

| Limit | Value |
| --- | --- |
| Each answer | `http.maxResponseBytes` (default 10 MB); over it, the call fails naming the setting. `pr`'s create answer: 16 MB (review F7; lowered in the re-review) |
| Time | One deadline from `timeoutMs` for the whole call: headers, bodies and every follow-up (review F2) |
| `max` | 1 to 50, default 20 (Bitbucket Cloud pages hold at most 50) |
| Check runs, reviewers | 100 each in the result; `checks.truncated` set when the host has more |
| Text | title 256, body 4,000, names and branches 200, URLs 2,048 characters |

### Security rules and their tests

| Rule | Test |
| --- | --- |
| The token goes only to the adapter's read base on the git host | `PullReadsTest#everyRequestStaysOnTheReadBase`, `ForgeContractTest#theRequestFitsTheContract` |
| No token in results, errors, events or logs | `PullReadsTest#refusedReadsSayWhatToDoAndNeverCarryTheToken`, `PullReadsTest#aRefusedFollowUpLeavesTheViewStanding`, `GitPullReadsSessionTest#readsDontAskAndTheTokenStaysOutOfTheLog` |
| An answer's value is checked before it goes into a path | `PullReadsTest#aShaThatIsntHexIsNotSent` |
| Answers are bounded in size and time | `PullReadsTest#anAnswerOverTheCapFails`, `#aSlowBodyIsCutOffAtTheDeadline`, `#followUpsShareTheViewsDeadline` |
| A token that can't be a header never starts a session; request errors are redacted | `GitTokensTest#aTokenThatCantBeAHeaderStopsStartUp`, `PullReadsTest#aTokenTheHeaderRefusesIsRedacted` |
| An echoed token is redacted from the whole result | `PullReadsTest#anEchoedTokenIsRedactedEverywhere`, `#echoedTokensInRefusalsAreRedacted`, `GitPullReadsSessionTest#anEchoedTokenStaysOutOfTheResultAndTheLog` |
| Read bases and paths are checked strictly; redirects aren't followed | `PullReadsTest#theReadBaseAndPathsAreCheckedStrictly`, `#redirectsAreNotFollowed` |
| Offline mode refuses reads | `GitPullReadsTest#offlineRefusesReads`, `GitPullReadsSessionTest#offlineModeRefusesBoth` |
| Reads don't ask (git reads) | `GitPullReadsTest#readsAreGitReadsAndNotRunByGit`, `GitPullReadsSessionTest#readsDontAskAndTheTokenStaysOutOfTheLog` |
| Code and fakes fit the contracts | `ForgeContractTest` |
