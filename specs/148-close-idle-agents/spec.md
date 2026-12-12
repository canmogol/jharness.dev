# Spec 148 — Closing idle subagents

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

A finished subagent stays open so `api.messageAgent` can continue it, up to 16 idle ones. Nothing could close one before that. `api.stopAgent` now also closes an idle subagent, `api.agents()` says how long each has been idle, and the prompt tells the model when reuse pays and when a fresh agent is better. The user closes idle subagents with `/close` in the terminal and a **Close** button on the browser's agent cards.

## Roadmap items

- Closing idle subagents: `api.stopAgent` closes an idle one, `api.agents()` gives `idleMs`, `/close sub-N|idle` and a Close button on finished browser cards (D-183, spec 148)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The model closes subagents it won't need, and reuses an idle one only while that is cheaper than a fresh one | User, 2026-12-11 ("Is there a way for the model, an api method to close idle agents? … The model I'm working now always starts new agents, doesn't use the existing idle ones. Do the idle agents cost anything?") |
| — | I close idle subagents myself, in the terminal and the browser | User, 2026-12-11 ("Do the spec 148") |

## Costs

| | While idle | On a follow-up |
| --- | --- | --- |
| Model money | None | The whole conversation is resent; cheap while the provider's prompt cache holds it (about 5 minutes), then it can cost more than a fresh subagent |
| CPU | None | — |
| Memory | About 12–25 MB each (its isolate, `docs/p0-results.md`) | — |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `api.stopAgent(name)` on a running background subagent stops it as before, and it stays open. On an idle one (open, not running, not waiting) it closes it and returns `{agent, status, open: false}`. A foreground subagent can't be reached while it runs (the main agent waits for it); that is unchanged. |
| AC-02 | Closing frees the subagent's isolate and sets `open: false`; its status, steps and reply stay; it stays listed in `api.agents()`. `api.messageAgent` refuses it with "sub-N is closed (by stopAgent, the user, or when more than 16 finished subagents were open); spawn a new one"; `/switch` refuses it as before. |
| AC-03 | Closing a closed subagent is a no-op: `stopAgent` returns `message: "sub-N was already closed"`, and no event is emitted. |
| AC-04 | The agent can't close the subagent the user talks to (`the user is talking to sub-N (/switch); leave it to them`) nor one the user started with `/a-NAME` (`sub-N was started by the user (/a-NAME); leave it to them`). |
| AC-05 | `api.agents()` gives each idle subagent `idleMs`, the time since its last turn ended, next to `contextTokens`. Each close emits `subagent.closed {by, reason}` under the subagent's name, `by` being `agent`, `user` or `host` (the 16-open limit). `api.d.ts` says stopAgent "Stops a running background subagent, or closes an idle one" and lists `idleMs`; `docs/api.md` follows. |
| AC-06 | `/close sub-N` closes an idle subagent (`Closed sub-N.`); a running one is refused (`/stop sub-N stops it`), the one the user talks to too (`/switch main` first), a closed one says it was already closed. `/close idle` closes every idle one but the one the user talks to. `/close` alone lists the idle ones. A custom agent's name works as in `/stop`. |
| AC-07 | `/close` is in `/help`; Tab offers the idle subagents and `idle`. `/agents` has an OPEN column: `idle`, `closed`, or empty while running. |
| AC-08 | A close prints nothing on the terminal's main view (D-176): the user's own `/close` prints its feedback line; the agent's closes show in `/agents sub-N` and the log. The browser's log shows `closed by the user (…)` or `closed by the agent (…)` under the subagent, not on "main". |
| AC-09 | On the control link, a finished agent's card that is still open, and isn't the one the user talks to, has **Close** after Show; it posts `agent.close`, the same as `/close sub-N` (`▸ from the browser: /close sub-N`). A closed agent's card stays, with `closed` in its second row and no Close, as `/agents` lists it. |
| AC-10 | The system prompt says: reuse an idle subagent with `messageAgent` when its work is related and `idleMs` is under about 5 minutes (it keeps what it read; the cache is warm), else spawn a fresh one; close ones not needed with `stopAgent`. The prompt stays under 25,000 characters. |
| AC-11 | Plugins still can't call `stopAgent` (D-167). Tests: `CloseAgentsTest`, `TuiTest`, `ViewerAgentCardsTest`, `TuiBrowserControlTest`, `PluginSecurityTest`; `viewer-check.mjs` clicks Close on the finished card; `tui-tmux-check.py` runs `/close idle`. The user guide, manual checks, D-183, Q194 and the roadmap say so. |

## Out of scope

- A new `api.closeAgent` method.
- Removing closed subagents from the lists.
- Closing a running subagent in one step (stop, then close).
- Changing the 16-open limit.

## Dependencies and assumptions

- Background subagents (spec 027), talking to subagents (spec 032), follow-ups (spec 080), agent cards (spec 131), the main view rule (spec 141), plugins (spec 128).

## Open questions

None.
