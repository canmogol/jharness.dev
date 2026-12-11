# Spec 134 — Git token setup: clear errors and per-owner and per-repository tokens

Status: Draft · Phase: After v0.1 · Created: 2026-12-10

## Summary

A user's session ran `api.git({op: "push"})`, which failed with git's "could not read Username" because no token was mapped. The agent searched `api.help("jharness")` for how to set one up, found nothing, and told the user JHarness doesn't explain it. The setup was only in the user guide. This spec makes the failure say how to fix it, puts token setup in the agent's help, and lets the user map a token per owner or per repository.

| Area | Before | After |
| --- | --- | --- |
| Push, fetch, pull or clone without a token | git's "could not read Username" only | The result's `hint` names the exact key, the secret file (0600) or environment, the token's permissions and the restart; the TUI shows a notice |
| A refused token | git's message only | The hint names the secret and key that gave the token, never the token |
| `pr` without a token | "needs a GitHub token: add `github.com`" before reading the remote | The message names `github.com/OWNER/REPO` and the other keys, the permissions and the restart |
| GitHub 401 and 403 | "check it hasn't expired", "needs pull request write access" | Name the secret and key, the fine-grained permissions and the restart |
| Agent help | No word on tokens | `api.help("jharness")` has a "Git tokens" part; `GitRequest` and `PullRequest` point to it |
| `git.credentials` keys | `HOST` only; its token went to every repository on the host | `HOST`, `HOST/OWNER` or `HOST/OWNER/REPO`; the most specific match wins; one token per run, scoped to the remote's URL |
| A remote URL with `user:password@` | Used as is, and echoed in the approval summary | Refused before git starts; never echoed |
| `/extensions` | No tokens | `/extensions git` lists keys and secret names |

## Roadmap items

- Git token setup: errors and help that say how to map a token, and tokens per owner or per repository (D-169)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When a push fails for want of a token, I'm told exactly which key to add, where the token goes and what it needs | User report, 2026-12-10 |
| — | When I ask the agent how to set up a token, it finds the answer in its own help | User report, 2026-12-10 |
| — | I can use a different token for one owner or one repository, and it never goes with another repository's request | User, 2026-12-10 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `git.credentials` keys are `HOST` (with an optional port), `HOST/OWNER` or `HOST/OWNER/REPO`. Settings keep them canonical: host and owner in lower case, the repository as written. A key with a scheme, a user name, a trailing `/`, an empty or `.`/`..` segment, a `%` or other character outside `[A-Za-z0-9_.-]`, more than three parts or a repository ending `.git` is a config error that names the key and the three forms. Two keys that differ only in the host's or owner's case are an error. Only the user's settings set them; a project's `git` is ignored, trusted or not. |
| AC-02 | A remote's URL picks the most specific key that covers it: `HOST/OWNER/REPO`, then `HOST/OWNER`, then `HOST`. Matching is exact per path segment, after the trailing `/` and `.git` are stripped. The host and owner ignore case; the repository doesn't. Port 443 is the default port. A path with fewer than two segments has no owner. A path with `%` or a segment that isn't a plain name matches host keys only. A repository key needs exactly two segments; an owner key covers deeper paths. |
| AC-03 | fetch, pull, push and clone send at most one token: the chosen key's, as an `extraHeader` scoped to the remote's own URL (the push URL for push, the fetch URL otherwise, the request's URL for clone). A token mapped to `HOST/a/x` never goes to `HOST/a/y`, `HOST/b/x` or another host. The URL is read for every call, so a remote changed mid-session uses its new key. Another remote, a submodule's URL and a redirect target get no other repository's token. A remote URL with a user name or password is refused before git starts, and the message doesn't show it. |
| AC-04 | `pr` uses the token chosen for `github.com/OWNER/REPO` by the same rule, sent only to `api.github.com` and only for that repository's pull request. Redirects aren't followed. |
| AC-05 | A failed fetch, pull, push or clone whose output says the server wanted credentials or refused them (could not read Username, Authentication failed, 401, 403, Permission denied, Repository not found) gets a `hint` in its result. With no key for the remote, the hint names the most specific key to add (and the owner and host keys), the settings file, the secret in `~/.jharness/secrets` (mode 0600) or the environment, the fine-grained permissions (Contents read and write for push, read otherwise; Pull requests read and write for `pr`) and the restart. With a key, it names the secret and key and the same fixes. `pr` with no key fails before asking with the same kind of message; GitHub's 401 and 403 name the secret, key, permissions and restart. No message, result, event or log carries a token or part of one. |
| AC-06 | A mapped secret that isn't set still stops start-up (spec 017); the message says to put it in `~/.jharness/secrets` (mode 0600) or the environment, or to remove the key. Settings and secrets are read only at start, and the messages say a restart is needed. |
| AC-07 | `api.help("jharness")` has a "Git tokens" part with the words token, credential and GitHub: the three steps, the key forms, the permissions and the restart. `GitRequest` and `PullRequest` in `api.d.ts` point to it; `GitResultJson` names `hint`. |
| AC-08 | A missing or refused token emits `git.credentials_needed` (`op`, `target`, `key`, `secret`, `refused`, `notice`): names only. The TUI prints the notice as an error line; `jharness log` counts it as a failure. `/extensions git` lists each key, its secret name and where it is sent, never a token. |
| AC-09 | Security tests, written first and failing before the code: a token for `a/x` never goes to `a/y` or `b/x`; the most specific key wins; a URL with userinfo is refused; a changed remote uses its new key; other remotes and submodules get nothing; redirects carry nothing; errors and logs carry no token; a trusted project can't set credentials (`REPO-15`). |
| AC-10 | The user guide's git section and settings row, `docs/security-suites.md`, D-169, Q180 and the roadmap say so. |

## Out of scope

- Reading settings or secrets again during a session.
- SSH remotes, credential helpers or tokens in remote URLs (D-055).
- GitHub Enterprise and other hosts' pull request APIs.
- A command that writes the settings or secrets for the user.

## Dependencies and assumptions

- git's `http.<url>.extraHeader` applies only to URLs at or below `<url>`, by path segment (git's `urlmatch`).
- GitHub treats the host and owner without regard to case.

## Open questions

None.
