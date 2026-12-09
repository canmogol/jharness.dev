# Spec 124 — git and diffs: pull requests per mode, git-style line counts, a refused GitHub host

Status: Draft · Phase: Context and release (v0.1) · Created: 2026-12-09

## Summary

Three release test round 2 findings in git and diffs:

| Finding | Before | After |
| --- | --- | --- |
| F-03 | The user guide and changelog said `pr` "asks every time"; in `auto` it opened a pull request with no question | Behaviour kept (spec 114 AC-03); the docs name the modes: it asks in `ask` and `accept-edits` unless a rule allows it, plan denies, offline refuses, `auto` doesn't ask |
| F-08 | The diff of a new one-line file `new\n` showed `@@ -0,0 +1,2 @@`, `+new` and an empty `+` line | `@@ -0,0 +1 @@` and `+new`, as `git diff` shows it |
| F-09 | A refused `api.github.com` failed with "GitHub didn't answer: Tunnel failed, got: 403" | "the proxy refused api.github.com: …; allow it with /network allow api.github.com …" |

## Roadmap items

- git and diffs: a pull request's per-mode questions documented as spec 114 has them, diffs count lines as git does, a refused `api.github.com` says how to allow it (release test round 2 findings F-03, F-08, F-09)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I know from the guide when the agent can open a pull request without asking me | Release test round 2 finding F-03 (spec 104, D-156) |
| — | A diff shows the lines the file has | Release test round 2 finding F-08 |
| — | When my network rules block GitHub, the error tells me so and how to allow it | Release test round 2 finding F-09 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `pr` asks in `ask` and `accept-edits` unless a saved rule allows it; plan mode denies it, even with a rule; `auto` allows it without asking. A test pins this per mode. The user guide, the changelog's 114 entry, spec 114's plan and D-148 say so; none says "asks every time" without naming the modes. |
| AC-02 | Diffs count lines as git does: a newline ends a line, so `new\n` is one added line (`@@ -0,0 +1 @@`); a one-line range is written without `,1`; a last line with no newline is followed by `\ No newline at end of file`, so `a` and `a\n` differ. A new empty file shows its header lines; unchanged text shows nothing. |
| AC-03 | When the proxy refuses the CONNECT tunnel to `api.github.com` (network rules or the user's answer), `pr` fails with a message that the proxy refused `api.github.com` and that `/network allow api.github.com` allows it. Other connection failures keep "GitHub didn't answer: …". The token never appears. |
| AC-04 | The roadmap, D-159, Q170 and the findings file say so; the roadmap's web companion item is ticked, naming D-130 to D-133 and D-154. |

## Out of scope

- Asking for `pr` in `auto` mode (the user kept spec 114's behaviour).
- The other round 2 findings.

## Dependencies and assumptions

- The JDK reports a refused CONNECT as `Tunnel failed, got: 403` (pinned by `ProxyWiringTest`).

## Open questions

None.
