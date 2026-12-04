# Spec 084 — Questions that wait for Enter, and CI runs once

Status: Done · Phase: After v0.1 · Created: 2026-12-03

## Summary

When the main agent asks while the user is on the main chat, the question takes the prompt at once (spec 067). To do that, the asking turn waits for the prompt to be reading, then ends the read. It waited at most 500 ms. On a slow or busy machine the prompt can start reading later, and then the question stayed hidden until the user pressed Enter. CI saw this twice on macOS, as `TuiLiveTest.aMainQuestionShowsAtOnceAndTheTypingComesBack` timing out: the test's keys waited 20 s for the question, gave up silently and typed the answer into the prompt instead.

The macOS CI job is also often cancelled before it starts: GitHub can't find a macOS arm64 runner within 15 minutes ("The job was not acquired by Runner of type hosted even after multiple attempts"). Each push to a feature branch with a pull request queues two runs of the same commit, one for the push and one for the pull request, so two macOS jobs at once. This spec makes a feature branch run once.

## Roadmap items

- A question takes the prompt however late the prompt starts reading; CI runs once per change (D-117)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When the agent asks, I see the question at once, even on a busy machine | Flaky CI test, 2026-12-03 |
| — | CI doesn't fail because GitHub had no macOS runner for a duplicate run | User request, 2026-12-03 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A main-agent question that should take the prompt keeps trying until it has taken it, was denied (Esc, the end of the session), or the user moved to a subagent's chat. A prompt that starts reading at any time after the question is woken. Each read is woken once. |
| AC-02 | In the live TUI tests, a wait in the typed keys that is still false after 20 s ends the input and fails the test, naming the wait and the keys typed before it. A test shows that a prompt starting to read 1 s after the question is woken; it fails on the code before this spec. |
| AC-03 | CI runs on pull requests, on pushes to `master` and by hand; a push to a feature branch no longer starts a second run. |
| AC-04 | Tests cover AC-01 and AC-02; the full build passes on Linux and macOS; docs: D-117, Q128, roadmap, the P3 gate note. |

## Out of scope

- **Switching the macOS runner to an older image** (`macos-15`). We test on `macos-26`; whether the older pool is larger isn't published.
- **Re-running jobs GitHub never started, automatically.** Possible later if cancellations continue after AC-03.

## Dependencies and assumptions

- Specs 055 and 067; D-088, D-100.

## Open questions

None. The user chose the wake fix and running CI once on 2026-12-03 and accepted the recommended options while away.
