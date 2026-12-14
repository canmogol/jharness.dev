# Spec 172 — Pull requests on more git hosts

Status: Draft · Phase: After v0.1 · Created: 2026-12-14

## Summary

`api.git({op: "pr"})` opens pull requests on GitHub only. It gains GitHub Enterprise Server, GitLab (gitlab.com and self-managed) and Gitea/Forgejo (codeberg.org and self-hosted), behind one small adapter interface (`Forge`) that also fits Bitbucket Cloud and Data Center (spec 173). The remote's host picks the adapter: built-in hosts need no setting; a self-hosted one is named in the user's `git.hosts`, host to kind. The agent's call, its result and GitHub's behaviour stay the same; tokens still come from `git.credentials`, keyed by the git host, and go only to that host's API through the egress proxy.

## Roadmap items

- Pull requests on GitHub Enterprise Server, GitLab (merge requests, subgroups, `Draft:` titles) and Gitea/Forgejo behind one adapter interface; self-hosted hosts named in the user's `git.hosts`; https, ssh and scp-like remotes (D-208, spec 172)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | My company's repositories are on GitHub Enterprise Server, GitLab or Gitea; the agent opens pull requests there as it does on GitHub | User, 2026-12-14 |
| — | I name my self-hosted host once in my own settings, and a project I open can't point my token anywhere else | User, 2026-12-14 |
| — | When something is missing, the error names the host's product and exactly what to set up | User, 2026-12-14 |
| — | Bitbucket comes next without reworking what's there | User, 2026-12-14 |

## Design

| Part | Choice |
| --- | --- |
| Adapter | `dev.jharness.net.forge.Forge`: kind, product, noun, built-in hosts, `repository(GitRemote)` (URL rules), `api(ForgeRepo)` (API base, may be another host), `drafts()`/`noDrafts()`, `permissions()`/`tokenNeeds()` (messages), `request(...)` (path, auth header, body), `opened(...)` (2xx → number, URL, draft), `refused(...)` (words and hints) |
| Shared client | `ForgeClient.open`: no token or an unsupported draft → no request; the request's scheme, host, port and path prefix must be the adapter's API, else nothing is sent; `HttpClients` client (egress proxy, no redirects); token redacted from errors; the result shape of spec 135 |
| Registry | `Forges`: built-ins `github.com` (github), `gitlab.com` (gitlab), `codeberg.org` (forgejo), plus `git.hosts`; a built-in host named as another kind stops start-up |
| Settings | `"git": {"hosts": {"git.acme.corp": "gitlab"}}`: host (lower case, a port if the web server isn't on 443) to `github`, `gitlab`, `gitea` or `forgejo`. User settings only: a project never sets `git` (D-055), trusted or not |
| Remotes | `GitRemote.parse`: `https://HOST[:PORT]/PATH`, `ssh://[USER@]HOST[:PORT]/PATH`, `[USER@]HOST:PATH`; plain path segments only; no http, file, local paths, queries, `%` or passwords. An https port is part of the host; an ssh port isn't (the API is on 443). ssh and scp-like remotes are read for `pr` only; git still runs over https only |
| Tokens | Picked by `ForgeRepo.target()`, the git host's spec 134 keys: `HOST/OWNER/REPO`, `HOST/OWNER`, `HOST`. GitLab subgroups (`g/s/p`) match `HOST/g` and `HOST`, never a sibling's `HOST/g/s`. A key for an API host (`api.github.com`) never counts |
| GitHub | Unchanged on github.com (`api.github.com`, Bearer, `X-GitHub-Api-Version`); Enterprise Server on `https://HOST/api/v3` with the same request; messages name the host |
| GitLab | `POST /api/v4/projects/:id/merge_requests`, `:id` the URL-encoded path; `PRIVATE-TOKEN`; `source_branch`, `target_branch`, `title`, `description`; `iid` → `number`, `web_url` → `url`, `draft` (or `work_in_progress`) → `draft`; output `opened merge request !N: …` |
| GitLab drafts | The create API has no draft field (checked 2026-12-14); `draft: true` adds `Draft: ` unless the title starts with `Draft:`, `[Draft]` or `(Draft)` |
| Gitea, Forgejo | `POST /api/v1/repos/OWNER/REPO/pulls`; `Authorization: token TOKEN`; `title`, `head`, `base`, `body`; `number`, `html_url`, `draft` |
| Gitea drafts | `CreatePullRequestOption` has no draft field in either API (gitea.com and codeberg.org swagger, 2026-12-14); a title with an instance prefix (`WIP:`, `[WIP]` by default) is work in progress. `draft: true` is refused before asking, with that advice |
| Errors | Each adapter maps its answers: 401 and 403 name the secret and key and what the token needs; 404, 409 (already open), 422 (push first), 423 (archived) say why; GitLab's `message` as a string, list or field map |
| Events | `github.pr_created` unchanged for github.com; `git.pr_created` (`provider`, `host`, `repository`, `number`, `url`, `base`, `head`) for every other host. `git.credentials_needed` names the product |
| Prompt | `GitLab merge request on git.acme.corp/platform/api: work → main: T`; built-in hosts show the path only, as before |
| `/extensions git` | Each key's row says where its pull requests go: `pull requests: api.github.com`, `merge requests: gitlab.com/api/v4` |

### Bitbucket (spec 173)

| Need | Where it fits |
| --- | --- |
| Cloud's API on `api.bitbucket.org/2.0` for `bitbucket.org` remotes | `api()` returns the fixed API host; the token stays keyed by `bitbucket.org`; `ForgeClient` checks the request against that API (`ForgeClientTest#anApiOnAnotherHostGetsOnlyItsGitHostsToken`) |
| Basic auth (account email and API token) or Bearer repository tokens | `request()` sets its own header; the email would come with the secret (such as `EMAIL:TOKEN`) or a new per-host setting, decided in 173 |
| Data Center remotes `https://HOST/scm/PROJECT/repo.git` and `ssh://git@HOST:7999/PROJECT/repo.git` | `repository()` drops `scm`; the ssh port is already ignored for the API host |
| `rest/api/latest/projects/{KEY}/repos/{repo}/pull-requests` with `fromRef`/`toRef` | `request()` builds the body; `opened()` maps `id` and `links.self[0].href` |
| New kinds | `bitbucket` (built-in `bitbucket.org`) and `bitbucket-server` in `GitSettings.KINDS` and `Forges.ADAPTERS` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | GitHub on github.com behaves as before (`GitHubPullsTest` and the spec 114/134 tests pass unchanged, but for one remote that is no longer unknown); a host named `github` in `git.hosts` opens pull requests through `https://HOST/api/v3` with the same request. |
| AC-02 | GitLab: a merge request on gitlab.com or a named host goes to `/api/v4/projects/ENCODED_PATH/merge_requests` with `PRIVATE-TOKEN`; subgroups work; `iid` and `web_url` become `number` and `url`; `draft: true` sends a `Draft:` title once. |
| AC-03 | Gitea and Forgejo: a pull request goes to `/api/v1/repos/OWNER/REPO/pulls` with `Authorization: token`; `draft: true` is refused before asking, saying what to do. |
| AC-04 | Errors name the product and what to configure: an unknown host says how to name it; a missing token names the key, secret, permissions and restart; 401, 403, 404, 409, 422 and 423 say why; no token in any message, result or log. |
| AC-05 | The agent's call and result are the same on every host: same fields, an `output` line, `exitCode` 0. |
| AC-06 | Remote URLs in https, ssh and scp-like form, with ports, subgroups, users and `.git`, are parsed; http, file, local paths, passwords, encoded or odd segments are refused. |
| AC-07 | A token goes only to its git host's adapter API: another host's key, an API host's key or a request built for another host never sends it, including when the API host differs from the git host; redirects aren't followed. |
| AC-08 | `git.hosts` is checked (host, kind, duplicates) and read from the user's settings only; a project can't set it, trusted or not; a built-in host named as another kind stops start-up. |
| AC-09 | The user guide, README, `guide.md`, `api.d.ts`/`docs/api.md`, the threat model, D-208, Q219 and the roadmap say so. |

## Out of scope

- Bitbucket Cloud and Data Center (spec 173).
- An API address that isn't derived from the host (GitLab under a relative URL such as `https://HOST/gitlab`).
- git over ssh: pushes still use https.
- Choosing reviewers, labels or assignees.

## Dependencies and assumptions

- Specs 114, 124, 134 and 135; no new library. `jharness-process` now depends on `jharness-net` at compile time (it was a test dependency) for the adapters.
