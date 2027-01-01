# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this repo is

JHarness: an open-source terminal coding agent in TypeScript on Bun, whose model acts only by writing JavaScript that runs in a locked process. The repo is planned with spec-driven development. **The docs in this repo are the source of truth**; nothing outside it (chat notes, older design docs) overrides them.

Until 0.0.6 JHarness was a Java program (branch `java`, tag `v0.0.6`; D-310). Specs up to 239, and most decisions before D-300, were written for it: what they say of behaviour holds, what they say of classes and modules is history.

## Read first

| File | Why |
| --- | --- |
| `product/constitution.md` | Rules every change must follow. Read before planning or coding. |
| `product/decisions.md` | Accepted decisions (`D-NNN`) and the questions behind them. Don't contradict them. |
| `product/architecture.md` | Which folder holds what, what may import what, and the rules of the one thread. |
| `product/roadmap.md` | Phases, items and gates. |
| `product/tech-stack.md` | Technologies and default limits. |
| `product/mission.md`, `product/user-stories.md` | Scope and stories. |
| `specs/NNN-<slug>/` | The feature being worked on: `spec.md`, `plan.md`, `tasks.md`. |

## Set up

```sh
scripts/setup.sh          # the pinned Bun, and 0.0.6's source for the comparisons
. ./env.sh                # puts that Bun on PATH, in every shell
bun check && ./build.sh   # programs into bin/here
scripts/capped.sh bun test ./test/security    # one folder; the whole suite in parts, side by side
python3 scripts/eval.py --replay bin/here/jharness
```

- Keep the checkout outside `/tmp`: the sandbox replaces `/tmp`, and tests fail there.
- Run suites, comparisons and experiments through `scripts/capped.sh [SIZE] COMMAND...`, which gives them a memory limit of their own (4 GB unless you say otherwise). A run without one once used up the machine's memory.
- Keep everything you generate under `work/` in your own worktree. Leave no processes behind, and end only your own.

## How work is done

- Every feature goes through the p-spec plugin (`p-spec@claude-basics`):
  1. `/p-spec:p-spec-next-feature` starts or resumes a feature: `NNN-<slug>` branch and `specs/NNN-<slug>/`.
  2. Work through `tasks.md` in order; tick each task `- [x]` when it's done. Every task names the acceptance criteria (`AC-NN`) it proves.
  3. `/p-spec:p-spec-finish-feature` checks the spec, ticks the roadmap items, commits and opens a PR.
  4. Claude merges the PR when it's green (D-186), then `/p-spec:p-spec-changelog` updates `CHANGELOG.md` in a PR of its own.
- No production code without a spec (constitution Article XI). Spike code is thrown away or rewritten under a later spec.
- Fill in the constitution check in every `plan.md`. If a design would fail a row, raise it with the user instead of writing it.
- When an answer settles something architectural, add it to `product/decisions.md` (index row, `## D-NNN` section, Q&A row, `Last updated`) after the user confirms. Never change an accepted decision silently.
- Work on branches and open PRs to `master`. Don't push to `master` directly; Claude merges green PRs (D-186).

## Commits and PRs

- On feature branches (`NNN-<slug>` and other non-default branches), Claude may commit and push the branch to GitHub without asking each time, and open PRs to `master`. This overrides the general "never commit or push unless asked" rule for this repo.
- Never commit on `master` or `main`, and never push to them.
- Claude merges a PR (`gh pr merge --merge`) once every CI check passes, GitHub reports it mergeable (conflict-free against current master; no need to merge master in first), its tasks and local checks are done (terminal and browser work is checked on both Linux and macOS), the adversarial review's findings are fixed or answered (`docs/testing/adversarial-review.md`) and any PR it depends on is merged; other open PRs get master merged in only when they conflict (D-186, D-215, D-224).
- End the message of a commit that Claude wrote with `Co-Authored-By: Claude <noreply@anthropic.com>` (user, 2027-01-01). Commits, PRs and docs may name Claude where it helps a reader; never link to a Claude session.
- Short imperative subjects (`Check a tool's arguments before it runs`). Spec-finishing commits: `Finish NNN: <Title>`.

## Code rules

- TypeScript strict, erasable syntax, no packages at run time. ES modules with `.ts` in imports. Two spaces, lines up to 160 characters, double quotes, semicolons.
- `fetch`, sockets and `Bun.serve` only in `src/net`, `src/web` and the proxy bridge in `src/process`; processes only through the process runner in `src/process` and the engine in `src/engine`. Never a shell, never a command string.
- Files and folders come from `events/files.ts`, `events/paths.ts` and `events/safefs.ts`; the workspace is only touched through the file policy.
- A comment says why, makes sense on its own, and is short. Add a spec or decision number only when it explains why the code is as it is; no review labels (`review R5-F1 of PR #348`): write the reason instead.
- Security rules have tests. A security bug gets a test that fails first.
- Agent JavaScript reaches the world only through the `api` facade; only strings and JSON cross to the engine's process. Limit values come from the settings; never remove a limit.
- All network traffic goes through the host egress proxy.
- Every new action emits a JSON event with a host-stamped envelope.
- Never read or write the real `~/.jharness` in a test: always pass a temporary home.

## Comparing with 0.0.6

`compare/` gives 0.0.6's own Java classes and ours the same random input. Use it when a change touches what it covers (globs, rules, settings, diffs, git's output, the terminal) and shouldn't alter behaviour. **Prove that a comparison can fail** (plant a bug and see it reported) before you trust a zero. `test/not-ported.md` lists the Java tests without a counterpart, with the reasons.

## Traps already found

- `os.homedir()` follows `$HOME`. Use `userInfo().homedir`, which asks the user database. So `HOME=…` before a run of JHarness, 0.0.6's or ours, doesn't keep it out of the user's real `~/.jharness`: always give `--home FOLDER` and `--cwd FOLDER`. Java 0.0.6 also needs `-Duser.home=FOLDER`: with `--replay` it reads the keys in the real home despite `--home`, and a run that names a real model then reaches it. Every model in a test or a comparison points at 127.0.0.1.
- A lone surrogate in a file name reaches the disk as U+FFFD. `events/paths.ts` refuses it.
- Java's `isBlank`, `strip`, `split` and case folding differ from `trim`, `split` and `toLowerCase`. `split(",")` in Java drops empty strings at the end.
- Java compares strings by UTF-16 unit, as `<` does here; `localeCompare` is something else.
- Class intersections (`v` flag) take 30 ms to compile. Use a lookahead.
- `JSON.parse` keeps the last of two equal keys, as Jackson does, but rejects text after the value, has no depth limit and turns big integers into doubles. Use `events/json.ts`: `parse` and `write` for values, `parseExact` where a number's text or the order of names matters.
- A plain object takes `__proto__` as a key. For names from outside use a `Map` or `Object.create(null)`.
- `Bun.spawn` inherits the environment unless `env` is given. Always give it.
- Bun reads `.env` and `bunfig.toml` from the current folder when it runs a script. Built programs have that off; tests that start `bun` in a folder must know it.
- Agent code sees whole seconds only (`src/engine/worker/realm.js`), so its `while (Date.now() - t < 700) {}` runs for 0 to 1,000 ms. In a test the test ends the wait: `runsUntilLetGo` or `runsUntil` (`test/support/agentwaits.ts`).
- A promise nobody awaits ends the program when it rejects. Await it, or catch it with a reason.

## Test docs

Test docs live in `docs/testing/`; `docs/testing/README.md` indexes every test type. A spec that adds a kind of test, a CI job or a `scripts/*-check*` script adds its row there (the `lint` job's testing docs check fails otherwise).

## Writing docs

Short and specific: tables for comparisons, numbered lists for steps, one idea per bullet. Keep the
existing formats of `product/` files and spec files.
