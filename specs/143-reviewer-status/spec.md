# Spec 143 — Reviewer timing and /reviewer

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

A user saw `▸ reviewer failed on editFile: no answer within 10000 ms; asking you` with the local reviewer and asked how to tell whether the reviewer works as expected. The log had no time or size per review, so a slow model couldn't be told from a busy machine, a queue or a big input. `review.verdict` and `review.failed` now carry `durationMs`, `inputChars` and, when the request waited, `waitedMs`. A new TUI command, `/reviewer`, shows the reviewer, its state, its settings and how this run's reviews went, with a plain hint when timeouts dominate. It reads the session log and sends nothing.

## Roadmap items

- Reviewer timing in `review.verdict` and `review.failed` (`durationMs`, `waitedMs`, `inputChars`) and a read-only `/reviewer` status (D-178, spec 143)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I can find out whether the reviewer works as expected, or what is wrong | User, 2026-12-11 ("How can I find whether the reviewer is working as expected? or if there is a problem.") |

## Event fields

| Field | In | Meaning |
| --- | --- | --- |
| `durationMs` | `review.verdict`, `review.failed` | From sending the request to its answer or failure, host-measured, less `waitedMs` |
| `inputChars` | `review.verdict`, `review.failed` | Characters of the request as sent: the user's request, the action's summary, its detail (a diff) for a server, and the question |
| `waitedMs` | `review.verdict`, `review.failed`, only when above 0 | The local model's wait before the helper got the request: for its load (up to 30 s) or the request before it (one at a time) |

## `/reviewer`

| Line | Content |
| --- | --- |
| Reviewer | `MODEL at URL` for a server; `Laya on this machine, STATE`: not downloaded, can't run (the reason), loading, ready (load time and memory), failed (the error) or stopped |
| Settings | Thresholds as the start-up line says them, rule checks on or off, `timeoutMs`, `onError` |
| Reviews | Count since start-up: allowed, asked, refused, failed; rule checks and skipped when any |
| Time | Median and slowest `durationMs`, the slowest's `inputChars`, the longest `waitedMs` |
| Last failure | The api and error |
| Hint | When timeouts are 3 or more or at least half the reviews: `T of N reviews timed out (10 s); the slowest took 14.2 s with 9,800 characters; consider a larger reviewer.timeoutMs.`; else when 3 or more failures: `F of N reviews failed, so each asked you; see the last failure above.` |
| Details | `jharness log last --type review. --type reviewer.` |

With the reviewer off it says so and how to turn it on.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `review.verdict` and `review.failed` carry `durationMs` and `inputChars` for a server and the local reviewer, timeouts included; `EventTypes` requires both and `jharness log` shows them with `waitedMs`. |
| AC-02 | A local review that waited for the model's load or the request before it carries `waitedMs`, and `durationMs` leaves that wait out; the model helper reports the wait once, on success or failure. |
| AC-03 | A pure function turns a session's events into the status: counts from the last `reviewer.ready`, the local model's state, median and slowest times, the last failure and the hint. |
| AC-04 | `/reviewer` prints it, is read-only (no request, no event), works during a turn, and is in `/help` and completion. |
| AC-05 | With the reviewer off, `/reviewer` says so and how to turn it on. |
| AC-06 | The user guide's reviewer section describes `/reviewer` and the fields, and its "Failures" bullet says how to check; `tui-tmux-check.py` runs `/reviewer` against a fake server with a timeout; the CI greps of review events still pass. D-178, Q189 and the roadmap say so. |

## Out of scope

- The browser view: its menu has no reviewer panel and the Session section is for control links only; `/reviewer` is in the TUI and the data in `jharness log`.
- Probing the reviewer (`/reviewer` never sends a request).
- Changing timeouts or thresholds from the command.

## Dependencies and assumptions

- The action reviewer (D-031), the local reviewer (D-108), calibration (D-109), rule checks (D-110), saved rules over the reviewer (spec 132).

## Open questions

None.
