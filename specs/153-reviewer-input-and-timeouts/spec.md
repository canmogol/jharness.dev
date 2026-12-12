# Spec 153 — Shorter reviewer input, no timeout cascade, a sandbox without the project

Status: Draft · Phase: After v0.1 · Created: 2026-12-12

## Summary

With the local reviewer (Laya), a user got many "reviewer failed on writeFile: no answer within 10000 ms; asking you", even for a 21-byte write and mostly on a subagent's reviews, then "reviewer.helper.failed: the model helper stopped: INFO: vectors-core: …". Three causes were confirmed. The review input was far too long: the user's latest message and a subagent's task went in at up to 8,000 characters each, and Laya's time grows faster than linearly with half of it on one thread, so anything over about 1,000 characters can't finish in 10 s. After a timeout the helper kept computing the abandoned request, so the next reviews, even small ones, timed out behind it (with `waitedMs` 0). And main's and subagents' reviews queue on one helper, which feeds the cascade.

This spec sizes Laya's input for about 3 s on the machine it runs on, measured by two calibration reviews after each load, cut to the start and end of the text; restarts the helper when a review times out; records how a helper stopped; keeps the user's real request during auto turns; fixes `/reviewer`'s summary after timeouts; and takes the project folder out of the helper's sandbox.

## Roadmap items

- Local reviewer: input sized for about 3 s per review on each machine (calibrated after each load), a restart instead of a timeout cascade, a helper stop that says how, and a helper sandbox without the project folder (D-189, spec 153)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A short write's review doesn't time out because my message or a subagent's task is long | User report, 2026-12-12 |
| — | One slow review doesn't make the next ones fail | User report, 2026-12-12 |
| — | When the model helper dies, the log says how | User report, 2026-12-12 |
| — | A review takes about 3 s on my machine, whatever it is | User, 2026-12-12 (agreed: "a 3-second target per local review, with per-machine calibration") |
| — | The model helper can't write my project | User, 2026-12-12 ("Restrict the helper's sandbox") |

## Design

| Part | Choice |
| --- | --- |
| Input budget | Laya gets as much request text (main: the user's latest message; a subagent: that message and its task together, half each, what one doesn't need going to the other) as fits about 3 s here: from 200 (the floor) to 1,000 characters (the ceiling). The floor holds before the calibration and where 3 s isn't reachable |
| The cut | A longer text keeps its start and its end around ` … (N characters left out) … `, never splitting a surrogate pair. The hosted reviewer is unchanged (8,000 each, its head kept): it shares `DecisionReviewer.request` but not the cost |
| Summary | Laya's richer summary (spec 119) is cut at 300 characters, down from 1,000; no case's summary is longer than 190 |
| Calibration | After each load (the first and every restart) the helper answers two fixed calibration requests: 30 and 400 characters of request text. The model's time `t(n) = a + k·n^1.5` through those two points gives the budget `n` with `t(n) = 3 s`; a short one over 3 s skips the longer one. Each runs only while no review waits, so a review that comes during calibration waits at most for the one running; a calibration review isn't a review and logs nothing but `reviewer.helper.calibrated {calibrationMs, shortMs, longMs, inputBudgetChars, reached, targetMs, fixedMs}`. One over 20 s restarts the helper, which then skips calibration and uses the floor |
| Timeout | `timeoutMs` stays 10,000 by default (500–60,000) as the safety net. A review that times out restarts the helper (`reviewer.helper.restarted {reason}`), so the abandoned request stops; the next review waits for the reload (about 2–8 s) and counts it in `waitedMs`. These restarts don't use `MAX_RESTARTS` (1), which stays for a helper that stops by itself. A helper-side deadline was rejected: the request already running still finishes |
| `waitedMs` | Unchanged meaning (D-178): the wait before the helper got the request, now for the load, a reload after a timeout, a calibration review or another agent's review. No request is ever written to a busy helper, so there's no hidden backlog |
| Helper stop | `reviewer.helper.failed` gets `exitCode`, `signal` (above 128: SIGKILL, SIGSEGV, …) and `stderr` (the last 5 lines, each at most 300 characters, 1,000 in all); its `error` says `the model helper stopped (exit code 137, killed by SIGKILL): …`. The process record is closed, so `process.completed` has the exit code |
| Auto turns | A `turn.started` with `auto: true` (spec 054) doesn't replace the request: reviews and rule checks keep the user's last real message |
| `/reviewer` | An `Input:` line (the budget, or the floor and why); `Last stop:` with its cause, kept after a restart; `Restarted N times after a review timed out`; timed-out reviews counted apart from the times (`slowest` is of reviews that finished); failures say what `onError` did (`2 failed and asked you`); the hint gives the timeout's limit (60,000) and says a timeout no longer delays the next review |
| Sandbox | The helper's grants have `noWorkspace`: bubblewrap binds no workspace and puts an empty read-only tmpfs in its place; Seatbelt has no write rule for it and denies reading it. If the helper or its weights lie inside the workspace (a build from source run there), the workspace stays readable and still not writable. Its writable folders: the kernel cache and the session's temp folder. Its working folder is already the models folder |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Laya's `userRequest`, and for a subagent `userRequest` and `agentTask` together, are at most the budget; a longer text keeps its start and end around ` … (N characters left out) … `, with N right; a text at or under it goes whole; no surrogate pair is split. |
| AC-02 | The hosted reviewer still gets each up to 8,000 characters. Laya's summary is cut at 300. |
| AC-03 | After a review times out, the next review gets its answer in its own time: the helper is restarted (`reviewer.helper.restarted`), the reload counts in `waitedMs`, and restarts after timeouts don't use the one restart kept for a stop. |
| AC-04 | A request is never written while the helper computes an earlier one; `waitedMs` covers every wait before the write. |
| AC-05 | A helper that stops reports `exitCode`, `signal` and its last stderr lines (bounded) in `reviewer.helper.failed`, and `process.completed` carries the exit code, once. |
| AC-06 | During an auto turn, reviews and rule checks use the user's last real message, not the placeholder. |
| AC-07 | The helper's sandbox has no writable workspace on Linux and macOS, and can't read it unless something the helper needs is inside; a real bubblewrap run with its grants can't write or read the workspace and can write its kernel cache and temp folder. |
| AC-08 | Each load is followed by two calibration requests; the budget is `ReviewBudget.of(short, long)`, from 200 to 1,000, with `reached` false when even 200 is over 3 s; `reviewer.helper.calibrated` records it; a restart calibrates again; `/reviewer` shows it. |
| AC-09 | A review that comes during calibration waits at most for the calibration request that runs; the next calibration request goes after it. |
| AC-10 | `/reviewer` counts timed-out reviews apart from the times, says what failures did, shows the last stop after a restart and the restarts after timeouts, and its hint names the 60,000 limit. |
| AC-11 | The user guide, `docs/local-reviewer.md` (measurements and the accuracy runs), D-189, Q200 and the roadmap say so. |

## Out of scope

- Cancelling a request inside the helper, or parallel attention in ModelJars (upstream).
- A per-agent helper (more memory per subagent); reviews still queue on one helper, each short now.
- Changing the hosted reviewer.

## Dependencies and assumptions

- Laya and `jharness-model-helper` as in spec 075; the helper binary is unchanged (the calibration requests are ordinary requests).
- Measurements on the Linux VPS (8 vCPUs, load 8–20 from other jobs: CPU-seconds and the helper's own `ms` are compared, not wall time) and the release test's three machines (x86-64 container, macOS arm64, Linux arm64 VM).

## Open questions

None.
