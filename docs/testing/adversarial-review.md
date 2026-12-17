# Adversarial review

Every pull request that changes code gets an independent review before it merges (D-224). The reviewer is a fresh
agent that didn't write the change and hasn't seen the author's notes: it reads the change as an attacker or a later
maintainer would, and tries to show what's wrong with it.

## When, and how deep

| The change touches | Depth |
| --- | --- |
| The OS sandbox, the egress proxy, `ProcessRunner`, permission questions, secrets, install and release integrity, the isolate boundary | Deep |
| Other code, tests, scripts, CI workflows, the build | Normal |
| Only docs, findings files or `CHANGELOG.md` | None |

A deep review also asks the questions the threat model asks of that area. A pull request that mixes both takes the
deeper review.

## What the reviewer reads

- The pull request's diff and description, and the repository at its head commit, in a checkout of its own.
- `product/constitution.md`, `product/decisions.md`, `product/tech-stack.md`, the spec's `spec.md`, `plan.md` and
  `tasks.md`, `docs/testing/threat-model.md`.
- Not the author's working notes, reports or scratch files: the review is only worth something if it doesn't start
  from the author's conclusions.

## What it looks for, in order

1. **Security.** Anything that weakens the sandbox, the proxy, the argument rules for processes, permission
   questions, secrets handling, install integrity or the isolate boundary (only strings and JSON cross it). It
   assumes a hostile project, a hostile model and a hostile MCP server.
2. **Correctness.** Logic errors, races, leaks, wrong error handling, differences between Linux and macOS, cases
   the tests don't reach.
3. **Rules.** Anything the constitution or an accepted decision forbids: a new action without its event, a dependency
   not checked under Native Image, a limit removed or hard-coded.
4. **Tests.** Tests that pass without proving their claim (asserting on the fake rather than the behaviour), a fixed
   bug without a regression test, timing that can flake.
5. **Records.** Docs, decisions, roadmap or threat-model rows that the code doesn't back.

Style and wording are left alone unless they make a doc wrong.

## Every finding is verified

A candidate finding counts only when the reviewer has confirmed it at the head commit: the lines quoted, a concrete
input or sequence that shows the failure, and a test or small script run where that's practical. What it can't make
concrete it drops. "No findings" is a valid result.

The reviewer never pushes, commits, edits the branch or posts on the pull request.

## The report

| ID | Severity | File:line | Problem | How it was confirmed |
| --- | --- | --- | --- | --- |

- **High:** a security hole, data loss, or a wrong result users will hit.
- **Medium:** a real bug with limited reach, or a test that doesn't prove its claim.
- **Low:** minor.

It ends with the commit it reviewed and the depth.

## After the review

1. The author fixes each finding on the branch (a regression test first for a bug), or answers it with a one-line
   reason when it isn't one.
2. The pull request's description gets a **Review** section: the commit and depth reviewed, and per finding its
   ID, severity, one line, and "fixed in <commit>" or the reason it stands.
3. A change after the review that touches what the review covered gets reviewed again at the same depth.
4. Only then may the pull request merge (D-186, as amended by D-224).

The findings stay in the description and the commits, never as review comments on the pull request: those would be
posted from the account of the person who owns the repository.
