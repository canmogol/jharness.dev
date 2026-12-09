# Plan 120 — One answer per question across the terminal and the browser

Spec: `spec.md` · Status: Draft · Created: 2026-12-09

## Approach

- **A claim per question.** `TerminalPrompter.Claim(answer, by)`. A held or let-go question keeps its claim on its ticket; the question the terminal is asking now keeps it in `claimed`. Both are set only under the `held` lock, and only when empty.
- **The terminal claims too.** `question(op)` returns the typed answer, or null when the read ended without a line (the browser woke it, or Ctrl+C). `askNow` then claims under the lock. If the browser claimed first, its answer is used and the terminal prints `Answered in the browser: …`; otherwise the terminal's answer is used (Ctrl+C counts as no). Before, the browser's answer was passed in a field that a finished terminal read could overtake.
- **Late answers are told.** Ended questions keep their claim in a small map (the last 64). A late `answer(id, a, by)` then throws `IllegalStateException("Already answered in the terminal: yes.")`, which `SessionViewer` already maps to `409`. `BrowserControl` logs `web.control` `answer` `late`.
- **Subagents.** `SubagentRunner.answerWith` returns why it can't take the answer, under the `attention` lock it already used: answered in the browser (and how), being asked in the terminal, or no question. `lastAnswered` remembers how the last held question ended. `Session.answerSubagent` returns that reason; `Session.subagentAnswerRefusal` explains a question that has already left the list.
- **Who answered.** `dev.jharness.security.AnsweredBy` is a thread-local the prompter sets on the asking thread before `ask` returns. `PermissionEngine` copies it into `Decision.by`, `HostApi` puts `by` on `permission.decided`, and `PlanState` puts it on `plan.decided`. A thread-local works because the prompter is wrapped (`Unattended.guard`, subagent waits), and the question is always asked and answered on the agent's own thread.
- **Never blocking.** `answer` takes only the `held` lock, never the prompter's own lock, which `askNow` holds while the terminal reads.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency, process or server | Yes |
| II Host owns side effects | Answers still go through the prompter and the permission engine | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network change; no new listener | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Changes how approvals are answered: the answer used is now always the one the user was told was used; nothing is approved without an answer | Yes |
| VIII Events | `by` on `permission.decided` and `plan.decided`; `web.control` `late` for a refused late answer | Yes |
| IX Native first | No new API beyond `ThreadLocal` and collections | Yes |
| X Tested | `AnswerOnceTest` (failing first), `TuiBrowserControlTest`, `TerminalPrompterWebTest` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Claim | `jharness-cli/.../TerminalPrompter.java` |
| Late answers, events | `jharness-cli/.../BrowserControl.java`, `LogFormat.java` |
| Subagents | `jharness-agent/.../SubagentRunner.java`, `Session.java` |
| Who answered | `jharness-security/.../AnsweredBy.java`, `Decision.java`, `PermissionEngine.java`; `jharness-sandbox/.../HostApi.java`; `jharness-agent/.../PlanState.java` |
| Tests | `jharness-cli/src/test/.../AnswerOnceTest.java`, `TuiBrowserControlTest.java` |

## Alternatives

| Option | Why not |
| --- | --- |
| An HTTPS listener on the LAN with a local CA or a self-signed certificate (the first draft of this spec) | The user: Tailscale with MagicDNS and HTTPS certificates is enough; no listener |
| Carrying `by` in `Prompter.Answer` | An enum shared by every prompter and wrapper; a thread-local needs no change to them |
| Refusing browser answers while the terminal is asking | Answering in the browser the question the terminal shows is the point of D-130 |

## Checks

- [x] The new tests fail on the old code (three of four; the never-blocks check passes on both)
- [x] All tests pass on the JVM
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| The browser's claim interrupts a terminal read that already returned | The interrupt is cleared in `askNow`'s `finally`, as before |
| A thread-local left set leaks `by` to the next question | `PermissionEngine` and `PlanState` clear it before asking and take it after |
