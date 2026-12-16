# Plan 173 — Bitbucket pull requests

Spec: `spec.md` · Status: Draft · Created: 2026-12-16

## Approach

- `jharness-net`: `BitbucketCloudForge` and `BitbucketDataCenterForge` in `dev.jharness.net.forge`, registered in `Forges.ADAPTERS`; `Forges.of` refuses `bitbucket` for any host but bitbucket.org. `Forge` gains two defaults: `gitAuthorization(token)` (the header git sends; `Basic x-access-token` as before) and `draftDropped()` (the line `ForgeClient` adds when a draft was asked and the answer isn't one).
- `jharness-config`: `GitSettings.KINDS` gains `bitbucket` and `bitbucket-datacenter`.
- `jharness-process`: `GitOperations.gitTarget(url)` reads an https URL's key through the host's adapter when it has one (Data Center's `/scm/PROJECT/REPO` is `HOST/PROJECT/REPO`); `networkConfig` sends the adapter's git header; `credentialHint` names the product's token needs; `unmapped()` reads two-word products (`Bitbucket Cloud`).
- `contracts/forges/bitbucket/` and `contracts/forges/bitbucket-datacenter/`; `ForgeContractTest` gets their runners and fills paths from each operation's `params`; `ForgeContracts` checks the fakes' answers.
- Docs: user guide (git section, troubleshooting, settings reference), README and `guide.md`, `api.d.ts` and `docs/api.md`, `docs/contract-tests.md`, threat model T-31.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Same binary; no library, reflection or resource added | Yes |
| II Host owns side effects | The host builds and sends every request; the agent's `pr` call is unchanged | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No new process: `git remote get-url` and push through `ProcessRunner` as before; ssh remotes are read, never run | Yes |
| V Proxy | Every request through `HttpOperations.forges()` (the session's `HttpClients` client, the egress proxy, no redirects); no new client or socket | Yes |
| VI Strings | No boundary change: JSON in and out | Yes |
| VII Safe by default | Tokens from the user's settings only, keyed by the git host, sent only to the adapter's fixed API (checked before sending) and git's own URL; a Data Center host only from the user's `git.hosts`; Cloud's API refuses any host but bitbucket.org; no limit changed | Yes |
| VIII Events | No new action; `api.call`, `git.pr_created` and `git.credentials_needed` as in spec 172, host-stamped | Yes |
| IX Native first | JDK and Jackson tree APIs only, as the other adapters; native build in CI | Yes |
| X Tested | Fake-server tests per product, contract tests, registry, settings, git and session tests; every security rule in the table below has a test | Yes |
| XI Spec first | This spec | Yes |

## Design

### Recognising a Bitbucket remote

| Remote | Kind | Repository | Key |
| --- | --- | --- | --- |
| `https://bitbucket.org/acme/menu.git` | `bitbucket` (built in) | `acme/menu` | `bitbucket.org/acme/menu`, `bitbucket.org/acme`, `bitbucket.org` |
| `git@bitbucket.org:acme/menu.git`, `ssh://git@bitbucket.org/acme/menu.git` | `bitbucket` | `acme/menu` | the same |
| `https://HOST/scm/PLAT/api.git` | `bitbucket-datacenter`, only if `git.hosts` names `HOST` | `PLAT/api` | `HOST/PLAT/api`, `HOST/PLAT`, `HOST` |
| `ssh://git@HOST:7999/PLAT/api.git`, `git@HOST:PLAT/api.git` | the same | `PLAT/api` | the same (an ssh port isn't the web port) |
| `https://HOST:8443/scm/~jane/notes.git` | named `HOST:8443` | `~jane/notes` | `HOST:8443/~jane/notes`, `HOST:8443/~jane`, `HOST:8443` |

- The host is never guessed from a project or a probe (D-208): a Data Center host is unknown until the user's `git.hosts` names it; project settings never set `git` (D-055).
- `bitbucket` names bitbucket.org only: Cloud's API is fixed, so another host named `bitbucket` would get that host's token on `api.bitbucket.org`. `Forges.of` refuses it, and `BitbucketCloudForge.api` refuses any other host.
- The kind is `bitbucket-datacenter`, not spec 172's working name `bitbucket-server`: Atlassian ended Server in 2024 and calls the product Data Center.
- A key's owner may be `~USER` (review R1): `GitCredentials.Key` takes a leading `~` on the owner only, and `gitTarget` reads a Data Center URL through the adapter when its only part that isn't a plain name is that leading `~` (review R2: every other path that isn't plain names still matches host keys only, as spec 134 says), so the keys the messages suggest parse and match for push and pull requests. `~jane` never matches a project named `jane`.
- Remotes with a user name (`https://USER@bitbucket.org/…`, Cloud's default clone URL) stay refused, as on every host (spec 134); the message gives the `git remote set-url` line.

### Tokens

| Product | Token | API header | git header | Found in the docs |
| --- | --- | --- | --- | --- |
| Cloud | API token with scopes (write:pullrequest:bitbucket; write:repository:bitbucket to push) | `Bearer TOKEN` | `Basic x-token-auth:TOKEN` | "Bearer authentication removes the need to provide the Atlassian email tied to the API token"; for git, "the static username x-bitbucket-api-token-auth or x-token-auth" (Using API tokens) |
| Cloud | Repository, project or workspace access token (pullrequest:write, repository:write) | `Bearer TOKEN` | `Basic x-token-auth:TOKEN` | Bearer and `x-token-auth` are the access tokens' documented forms |
| Cloud | App password | — | — | Gone: creation stopped 2025-09-09, and "integrations with app passwords will stop working entirely on June 9, 2026" (Atlassian blog); community posts give brownouts to 2026-07-28. Not supported |
| Data Center | Personal HTTP access token | `Bearer TOKEN` | `Bearer TOKEN` | Bearer for REST: the 7.14 and 7.17 docs. Bearer for git with a personal token: **not confirmed** (the current page shows git only with user name and token); `x-token-auth` is documented for project and repository tokens only |
| Data Center | Project or repository HTTP access token (Repository write) | `Bearer TOKEN` | `Bearer TOKEN` | "you can use Bearer Auth without the username", git with `http.extraHeader='Authorization: Bearer TOKEN'` (HTTP access tokens, 11.0) |

- No email or user name setting: Bearer needs neither, so the secret is the token alone, stored, keyed and redacted exactly as spec 134 and 172's tokens are.
- The token is in the `Authorization` header only: never in a URL, a body, a result, a message, a log or an event (tests below).

### API calls

| Call | Cloud | Data Center |
| --- | --- | --- |
| Create (used) | `POST /2.0/repositories/{workspace}/{repo_slug}/pullrequests` → 201 | `POST /rest/api/latest/projects/{projectKey}/repos/{repositorySlug}/pull-requests` → 201 |
| List (not used) | `GET /2.0/repositories/{workspace}/{repo_slug}/pullrequests?state=OPEN` | `GET …/pull-requests?state=OPEN&at=refs/heads/BRANCH&direction=OUTGOING&draft=…` |
| View (not used) | `GET /2.0/repositories/{workspace}/{repo_slug}/pullrequests/{pull_request_id}` | `GET …/pull-requests/{pullRequestId}` |
| Body | `title`, `source.branch.name`, `destination.branch.name`, `description`, `draft` | `title`, `description`, `fromRef`, `toRef` (`id: refs/heads/…`, `repository.slug`, `repository.project.key`), `draft` |
| Answer → result | `id` → `number`, `links.html.href` → `url`, `draft` | `id` → `number`, `links.self[0].href` → `url`, `draft` |
| Errors | `{"type": "error", "error": {"message", "detail", "fields"}}` (`fields` isn't in the OpenAPI description: **not confirmed**, read when present) | `{"errors": [{"context", "message", "exceptionName"}]}`; 409 for a duplicate (`DuplicatePullRequestException`), no changes (`EmptyPullRequestException`), the same branches or an archived repository; 401 also for a missing permission |

- `api.git` has only `pr` (create) on every host; list and view are written down for a later op that would cover every adapter, not added here.
- The result is spec 135's: `number`, `url`, `repository` (`WORKSPACE/REPO`, `PROJECT/REPO`), `base`, `head`, `draft`, `exitCode` 0, `output` (`opened pull request #5: URL (HEAD → BASE)`), `truncated`, `timedOut`, `durationMs`.
- `draft` is sent only when asked, so a Data Center before 8.18 gets the body it knows for ordinary pull requests.

### Drafts

| Product | Drafts | Source |
| --- | --- | --- |
| Cloud | Yes: `draft` in the create body ("boolean that specifies whether the pull request is a draft") | OpenAPI description |
| Data Center | From 8.18 (released 2024-02-06): `draft` in `RestPullRequest` | 8.18 release notes, 10.0 OpenAPI description |
| Data Center before 8.18 | Ignoring an unknown field or refusing it: **not confirmed**. Ignored: the result says `draft: false` and adds "opened it ready for review: draft pull requests need version 8.18 or later". Refused (a 400 naming draft): the error says the same and to open it without draft | — |

### Contracts and tests

| Contract | Written from |
| --- | --- |
| `contracts/forges/bitbucket/contract.json` | Cloud OpenAPI description (`dac-static.atlassian.com/cloud/bitbucket/swagger.v3.json`, version 2.0): request fields, `pullrequest`, `error`. The 201 fixture is built from the schema: the description has no example |
| `contracts/forges/bitbucket-datacenter/contract.json` | Data Center OpenAPI description 10.0 (9.6 the same for this call) and the 7.21 REST reference's examples. The 201 fixture is the reference's example with an https link and `draft` added; the OpenAPI types `links` without properties, the examples give `links.self[]` |

| Rule | Test |
| --- | --- |
| A token never in a URL, body, result or message | `BitbucketCloudForgeTest#opensThePullRequestOnTheApiHost`, `#refusedTokensSayHowToFixThem`; `BitbucketDataCenterForgeTest#opensThePullRequest`, `#refusedTokensSayHowToFixThem`; `GitBitbucketTest#pushHintsNameTheProduct` |
| No token in the log or events | `GitHostsSessionTest#aBitbucketPullRequestWithoutItsTokenSaysHow` |
| A project can't name a host or map a token | `GitHostsSettingsTest#aProjectNeverNamesABitbucketHost` |
| A Data Center host is never guessed | `BitbucketDataCenterForgeTest#theTokenStaysOnTheGitHost`, `GitBitbucketTest#bitbucketDataCenter` |
| Cloud's API gets bitbucket.org's token only | `BitbucketCloudForgeTest#theApiIsBitbucketOrgsOnly`, `ForgesTest#builtInHostsKeepTheirKind`, `GitBitbucketTest#bitbucketCloud` (an `api.bitbucket.org` key never counts) |
| git sends the host's header to its URL only | `GitBitbucketTest#gitSendsTheHostsHeader` |
| Paths that aren't plain names (`//`, long segments) match host keys only on every adapter's host | `GitBitbucketTest#pathsThatArentPlainMatchHostKeysOnly` |
| A personal repository's suggested keys parse and match, and another user's don't | `GitBitbucketTest#personalRepositoriesHaveKeysThatWork`, `GitHostsSettingsTest#personalProjectKeys` |
| Code and fakes fit the contracts | `ForgeContractTest`, `BitbucketDataCenterForgeTest#aFakeOutsideTheContractFails` |

| Piece | Where |
| --- | --- |
| Adapters, registry, client | `jharness-net/src/main/java/dev/jharness/net/forge/` |
| Settings | `jharness-config/src/main/java/dev/jharness/config/GitSettings.java` |
| Keys, git header, hints | `jharness-process/src/main/java/dev/jharness/process/GitOperations.java` |
| Contracts | `contracts/forges/bitbucket/`, `contracts/forges/bitbucket-datacenter/` |
| Tests | `BitbucketCloudForgeTest`, `BitbucketDataCenterForgeTest`, `ForgeContracts`, `ForgesTest`, `ForgeContractTest` (net); `GitHostsSettingsTest` (config); `GitBitbucketTest` (process); `GitHostsSessionTest` (agent) |

## Checks

- [x] `mvn -B -ntp -pl jharness-config,jharness-net,jharness-process,jharness-sandbox,jharness-agent,jharness-testkit -am test` on Linux
- [x] The changed modules' tests on macOS
- [x] `scripts/api-reference.sh` (docs/api.md from api.d.ts)
- [x] Mutation testing of `jharness-net` (with `-am`): 82 % (threshold 77 %)
- [ ] CI green

No TUI change: no manual terminal check is needed.

## Risks

| Risk | Response |
| --- | --- |
| Data Center doesn't take a personal token as Bearer for git | Pull requests are unaffected (Bearer for REST is documented); the push fails with a hint naming the key. A project or repository token works by the docs. Recorded as not confirmed |
| A Data Center before 8.18 refuses `draft` | Sent only when asked; the refusal says to open it without draft |
| Cloud's error shape differs from the description | Unknown shapes fall back to the body's first thousand characters |
| A user's Cloud remote has their user name in it | Refused with the `git remote set-url` line, as on every host |
