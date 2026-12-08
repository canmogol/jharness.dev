# Spec 114 — Branches and pull requests

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

Asked to "switch to a new branch, commit, push and open a PR for master", the agent could commit and push but found no way to make a branch or a pull request. Two new `api.git` operations close the gap:

```js
api.git({op: "switch", branch: "docs-move", create: true});
api.git({op: "add", paths: ["docs"]});
api.git({op: "commit", message: "Move the docs"});
api.git({op: "push", ref: "docs-move", setUpstream: true});
api.git({op: "pr", title: "Move the docs", body: "…", base: "master"});
```

`pr` opens a GitHub pull request through GitHub's REST API, with the token the user already maps to `github.com` for push.

## Roadmap items

- git: create and switch branches, and open GitHub pull requests (D-148, spec 114)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I can ask the agent to put its work on a new branch, push it and open a pull request | User, 2026-12-08 ("give the agent these abilities: create a branch, commit changes, push. Also … create a PR?"; chose "Built-in GitHub op") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `{op:"switch", branch, create?}` runs `git switch [-c] BRANCH`. The name is a plain branch name (no `-` start, no `..`, no refspec characters). Without `create` the branch must exist; git refuses when local changes would be lost, and the error says so. It asks as a git write, like `commit`. |
| AC-02 | `{op:"pr", title, body?, base, head?, draft?, remote?}` opens a pull request on GitHub: `head` defaults to the current branch, `remote` to `origin`, whose push URL must be `https://github.com/OWNER/REPO(.git)`. It returns `{number, url}`. |
| AC-03 | `pr` asks every time in `ask` and `accept-edits` unless a saved rule allows it, showing the repository, `head → base` and the title; plan mode denies it; offline mode refuses it. It is a git write (`git-write`, op `pr`) for rules and the reviewer. |
| AC-04 | The request goes to `api.github.com` only, through the egress proxy and its rules, with the token mapped to `github.com` in `git.credentials`. Without a mapped token it fails before asking, saying how to add one. The token never reaches the agent, its output, events or logs. |
| AC-05 | GitHub's errors come back readable: a pull request that already exists, no commits between the branches, a branch not pushed, a token without access. |
| AC-06 | Events: `switch` emits `api.call` and the `process.*` events like other git ops; `pr` emits `api.call` and `github.pr_created` (repository, number, url, base, head). |
| AC-08 | `add` and `restore` with `staged` may name `.jharness/`; denied files and mounts stay refused. `restore` of the worktree, `switch` and `pull` are refused when they would change a file under `.jharness/`, before anything changes. Amends D-041. |
| AC-07 | `api.d.ts`, the examples, the user guide, D-148, Q159 and the roadmap say so; the system prompt's api types list both ops. |

## Out of scope

- GitHub Enterprise and other hosts (GitLab, Bitbucket).
- Merging, reviewing, commenting on or closing pull requests; deleting branches.
- `gh` and MCP servers (the user chose the built-in op).

## Dependencies and assumptions

- Typed git operations and their hardening (D-008, D-052, D-055); the egress proxy and `HttpClients` (D-025); per-host git tokens from user settings (D-055).

## Open questions

None.
