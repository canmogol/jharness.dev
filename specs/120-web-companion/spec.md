# Spec 120 — One answer per question across the terminal and the browser

Status: Draft · Phase: After v0.1 · Created: 2026-12-09

## Summary

The control link (D-130 to D-132) and phones paired through Tailscale (D-133) answer the same questions as the terminal. D-130 says the first answer wins, but there was a gap:

| Case | Before | After |
| --- | --- | --- |
| The browser answers the question the terminal is asking, and the user's line in the terminal arrives before the terminal stops reading | The browser is told "Answered.", but the terminal's line is used | The browser's answer stands; the terminal says `Answered in the browser: writeFile: no` |
| The browser answers after the terminal did | `question 1 isn't waiting any more` | `409` with `Already answered in the terminal: yes.` |
| Two browsers (or a laptop and a paired phone) answer at once | One wins; the other gets `question 1 isn't waiting any more` | One wins; the other gets `Already answered in the browser: yes.` |
| A subagent's held question is answered twice | `sub-1 isn't waiting for an answer.` | `Already answered in the browser: yes.` |
| The log | Says what was decided, not who decided | `permission.decided` and `plan.decided` carry `by`: `terminal` or `browser` |

Remote access stays on D-133's Tailscale path, unchanged. The user decided against an HTTPS listener, a local CA and a self-signed certificate, because Tailscale with MagicDNS and HTTPS certificates is enough (D-154).

## Roadmap items

- One answer per question across the terminal and the browser (D-154, spec 120)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When I answer a question on my phone, my answer is the one used, or I'm told who answered first and how | Roadmap item "Web companion UI…" (D-053); user, 2026-12-09: "Ship the fix." |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Every waiting question (an approval, a command file, a plan, a network question) is answered through one claim under the prompter's lock. The first claim wins, whether it comes from the terminal or the browser (the control link or a Tailscale-paired device). Later claims change nothing. A line typed in the terminal after the browser's claim is not used. |
| AC-02 | A late browser answer is refused with `409`, saying who answered and how (`Already answered in the terminal: yes.`, `Already answered in the browser: no.`, or `That question was stopped.`). When the terminal's answer comes too late, it prints `Answered in the browser: API: ANSWER`. A subagent's held question behaves the same way (`Already answered in the browser: yes.`). |
| AC-03 | `permission.decided` and `plan.decided` gain `by` (`terminal` or `browser`) when a person answered. Rules, modes and unattended denials have no `by`. `jharness log` shows it. A late answer logs `web.control` with outcome `late`. |
| AC-04 | A claim never waits for the terminal or takes the main prompt: a browser answer returns at once while the terminal is asking a question, and held questions stay held (D-088, D-132). |
| AC-05 | Regression tests are written first and fail on the old code: terminal after browser, browser after terminal, two browsers. A fourth test checks that a claim never blocks. |
| AC-06 | D-154, Q165, the roadmap and the user guide describe the change. |

## Out of scope

- A LAN listener, TLS in JHarness, a local CA and self-signed certificates: rejected (D-154). Remote access is Tailscale's job (D-133).
- What a paired device may do: unchanged from D-133.
- The egress proxy's `network.*` events: unchanged. Its questions still get one claim through the prompter.

## Dependencies and assumptions

- Specs 097–100 (control link, panels, subagents in the browser, Tailscale pairing).

## Open questions

None. The user settled them on 2026-12-09: no listener, no CA; ship the fix.
