# Spec 257 — `/reviewer on|off`

Status: Done · Phase: Bun · Created: 2026-12-30

## Summary

The action reviewer is read from the settings when a session starts. Whoever finds that it asks too often has to leave, edit `settings.json` and resume. From this spec on `/reviewer off` and `/reviewer on` switch it for the running session, as `/checks off` does for the checks (user, 2026-12-30).

| Typed | What happens |
| --- | --- |
| `/reviewer off` | The model scores no change from the next one on, for the main agent and every subagent. The rule checks go on and ask |
| `/reviewer on` | It scores again from the next change on. In a session that opened with the reviewer disabled, it starts the one that the settings name |
| `/reviewer` | The state, as before, and that it is switched off when it is |

## Roadmap items

- `/reviewer on|off`: the reviewer's scores can be switched off and on during a session; the rule checks stay on (user, 2026-12-30)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When the reviewer asks about changes I want, I turn its scores off without leaving my session | User, 2026-12-30 |
| — | With the scores off, I am still asked before a CI file changes or something is pushed that I didn't ask for | User, 2026-12-30 |

## Design

**What `off` silences.** The model, and so its doubts, its refusals and its failures: a reviewer that is down, slow or not downloaded asks nothing while it is off. The rule checks run as before, and follow `"checks"` as before. The permission mode and the saved rules decide what they decided, so in `ask` mode each change still asks.

**Who can switch.** Only what the user types in the terminal. There is no `api` call, hook, plugin call or project setting for it, and the browser view leaves the command to the terminal.

**When it counts.** From the next change on, also in the middle of a turn. A review under way ends as it would have, with its question if it has one.

**How long.** For this session. The settings file isn't touched, and a resumed session follows the settings.

**A session that opened with the reviewer disabled.** `on` starts it when the settings name one: `"enabled": false` with `"model": "local"` or a `url`. It starts as at the opening: Laya's process, or the server's address allowed in the proxy and its key read. It knows the requests made before. Without one named, the answer says what to put into the settings.

**A local reviewer that can't score** is looked for again by `on`, also when its scores were on: one that wasn't downloaded when the session opened, or whose process failed, whether or not a review would start it once more. It starts as at the opening, once. When what was missing still is, nothing starts and nothing is told, so `/reviewer` keeps its counts. A review under way ends as it would have. When it still can't score, the answer to `on` is the line that says why.

**The local model's process** goes on while the scores are off, so that `on` works at once.

**Events.**

| Event | When | Shown |
| --- | --- | --- |
| `reviewer.toggled` (`on`, `by`, `checks`: whether the rule checks run) | Each switch; none when nothing changed | In the browser view at every choice of events, as a change of mode is |
| `review.skipped` with the reason `switched off` | Each change that the model would have scored | With `/events all` only: a line for each change is what the user turned off |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | After `/reviewer off` no change goes to the model, for the main agent and a subagent; one that it would ask about or refuse is decided by the mode and the saved rules; a reviewer that is down or not downloaded asks nothing |
| AC-02 | The rule checks still ask while it is off, and with `"checks": false` they don't |
| AC-03 | `off` allows nothing that the session without a reviewer would refuse or ask about: every mode and kind is decided the same |
| AC-04 | A switch during a turn counts from the next change on; a review under way ends as it would have |
| AC-05 | After `/reviewer on` the model scores again, with the same process of Laya's. One that was missing or failed is started anew, once; when that isn't possible the answer says why, and not that changes are scored |
| AC-06 | `on` in a session that opened with the reviewer disabled starts the one that the settings name, local or a server's: with the proxy's rule, the key, and the request of the turn under way. A missing key, or rules files that can't be read, are said and leave it off. With none named the answer says what to add |
| AC-07 | Each switch is an event, a switch that changes nothing isn't, and `review.skipped` tells each change that wasn't scored; `/reviewer` shows from the log that it is switched off |
| AC-08 | The answer to `off` says how to turn it on, that a resumed session follows the settings, and what the rule checks do; in auto mode one more line says that changes run without a question |
| AC-09 | A resumed session follows the settings again, and the settings file has the bytes it had |
| AC-10 | Help, Tab and the guide have both words; another word gets the usage |

## What remains

| Limit | Why |
| --- | --- |
| `on` uses the settings and secrets as they were when the session started | So does everything else but what `/extensions reload` reads |
| After `off` a server's address stays allowed in the proxy | A review under way may still need it, and it was allowed all along |
| For a server that the settings disabled, the first `on` reads the network rules files again, as `/network reload` does | Its address becomes a rule of the proxy's, and those are loaded together |
| A reviewer that starts anew counts its reviews in `/reviewer` from 0 | So it does in a resumed session; the log keeps them all |
| A session that opened with the reviewer disabled has rule checks from `on` on, and keeps them after `off` | They ask more, not less |

## Out of scope

- A switch for the rule checks, or in the browser view.
