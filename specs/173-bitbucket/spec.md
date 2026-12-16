# Spec 173 — Bitbucket pull requests

Status: Draft · Phase: After v0.1 · Created: 2026-12-16

## Summary

`api.git({op: "pr"})` opens pull requests on Bitbucket Cloud (bitbucket.org, built in) and Bitbucket Data Center (a host the user names `bitbucket-datacenter` in `git.hosts`), as two new adapters on spec 172's `Forge` interface. Cloud's API is on another host, `api.bitbucket.org/2.0`, and gets the `bitbucket.org` key's token; Data Center's remotes are `/scm/` and ssh port 7999 ones, keyed by project and repository. Both take the token as a bearer token; git push gets it with the header each product takes. The agent's call and result are unchanged.

## Roadmap items

- Bitbucket Cloud and Data Center pull requests on the adapter interface: their URL forms (`/scm/`, SSH port 7999), Cloud API tokens and Data Center access tokens, drafts where the version has them; fake-server and contract tests (D-228, spec 173)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | My repositories are on bitbucket.org or my company's Bitbucket Data Center; the agent opens pull requests there as it does on GitHub | Roadmap, spec 172 |
| — | I map a Bitbucket token once, and it goes only to my Bitbucket's API and git URL, never into a URL, a log or an event | Roadmap, spec 172 |

## Design

| Part | Choice |
| --- | --- |
| Kinds | `bitbucket` (Cloud, built in for `bitbucket.org`; any other host named `bitbucket` stops start-up) and `bitbucket-datacenter` (named by the user only) in `GitSettings.KINDS` and `Forges.ADAPTERS` |
| Cloud remotes | `https://bitbucket.org/WORKSPACE/REPO[.git]`, `git@bitbucket.org:WORKSPACE/REPO.git`, `ssh://git@bitbucket.org/WORKSPACE/REPO.git` |
| Data Center remotes | `https://HOST[:PORT]/scm/PROJECT/REPO.git`, `ssh://git@HOST:7999/PROJECT/REPO.git`, `git@HOST:PROJECT/REPO.git`; the repository is `[PROJECT, REPO]` without `scm`; `~USER` personal projects work, with `HOST/~USER/REPO` and `HOST/~USER` keys; a context path (`/bitbucket/scm/…`) doesn't |
| Token keys | Cloud: `bitbucket.org/WORKSPACE/REPO`, `bitbucket.org/WORKSPACE`, `bitbucket.org`, never `api.bitbucket.org`. Data Center: `HOST/PROJECT/REPO`, `HOST/PROJECT`, `HOST`, for push as for pull requests; a key's owner may be `~USER` |
| Cloud API | `POST https://api.bitbucket.org/2.0/repositories/WORKSPACE/REPO/pullrequests`, `Authorization: Bearer TOKEN` (an API token needs no email with Bearer; access tokens take only Bearer); body `title`, `source.branch.name`, `destination.branch.name`, `description`, `draft` when asked; 201 → `id`, `links.html.href`, `draft` |
| Data Center API | `POST https://HOST/rest/api/latest/projects/PROJECT/repos/REPO/pull-requests`, `Authorization: Bearer TOKEN`; body `title`, `description`, `fromRef`/`toRef` (`refs/heads/…` with `repository.slug` and `project.key`), `draft` when asked; 201 → `id`, `links.self[0].href`, `draft` |
| Drafts | Cloud: yes. Data Center: from 8.18; an older server that ignores the field gives a result with `draft: false` and a line saying so; one that refuses it gets a hint |
| git over https | Cloud: `Basic x-token-auth:TOKEN`; Data Center: `Bearer TOKEN`; other hosts unchanged (`Basic x-access-token:TOKEN`) |
| Errors | Cloud's `error.message`, `detail` and `fields`; Data Center's `errors[].message` and `exceptionName`; 401, 403, 404, 409 and the usual 400s say why and what to set up; the token never in a message |
| Events | No new action: `api.call`, `git.pr_created` (`provider` `bitbucket` or `bitbucket-datacenter`) and `git.credentials_needed` naming the product, host-stamped as before |
| Contracts | `contracts/forges/bitbucket/` and `contracts/forges/bitbucket-datacenter/` from Atlassian's OpenAPI descriptions and REST reference; `ForgeContractTest` runs them; the fake-server tests' answers are checked against them |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Bitbucket remotes are recognised: bitbucket.org in its three forms without a setting; a Data Center host only when the user's `git.hosts` names it, from `/scm/`, port 7999 and scp-like remotes, with `scm` dropped; other shapes are refused, saying which work. |
| AC-02 | Bitbucket Cloud: the pull request goes to `api.bitbucket.org/2.0/repositories/WORKSPACE/REPO/pullrequests` with a bearer token and the documented body; `id` and `links.html.href` become `number` and `url`; `draft: true` sends `draft`. |
| AC-03 | Bitbucket Data Center: the pull request goes to `HOST/rest/api/latest/projects/PROJECT/repos/REPO/pull-requests` with a bearer token, `fromRef` and `toRef`; `id` and `links.self[0].href` become `number` and `url`; drafts are sent, and a server that drops one says so. |
| AC-04 | Errors name the product and what to set up: a missing token names the key, secret, scopes or permission and restart; 401, 403, 404, 409 and the usual 400s say why; a push that wants a token names Bitbucket's needs, not GitHub's. |
| AC-05 | The result has spec 135's shape on both, with the `output` line and `exitCode` 0. |
| AC-06 | Events: no new action; the failure before asking emits a host-stamped `git.credentials_needed` naming the product; no token in the log. |
| AC-07 | A token goes only to its git host's adapter: Cloud's API is bitbucket.org's only; an API host's key never counts; a project can't name a Bitbucket host or map its token, trusted or not; the token is never in a URL, a body, a result, a message or a log. |
| AC-08 | Contracts for both from the public docs; `ForgeContractTest` checks the request and the docs' answers; the fake-server tests' answers fit the contracts. |
| AC-09 | The user guide, README, `guide.md`, `api.d.ts`/`docs/api.md`, the contract and threat model docs, D-228, Q239 and the roadmap say so. |

## Out of scope

- Listing and viewing pull requests: `api.git` has only `pr` (create) on every host; list and view would be a new op for all adapters (calls written down in `plan.md`).
- A Data Center under a context path (`https://HOST/bitbucket`), as for GitLab in spec 172.
- A Data Center whose web server is on another port than 443 reached from an ssh remote (an ssh remote's port says nothing about the web port; use an https remote).
- Remotes with a user name in them (`https://USER@bitbucket.org/…`): refused as on every host; the message says how to remove it.
- Reviewers, close-source-branch and merge.

## Dependencies and assumptions

- Specs 114, 134, 135 and 172 (D-208); no new library or HTTP client.
- Facts from Atlassian's public pages, read 2026-12-16; those not confirmed are marked in `plan.md`.
