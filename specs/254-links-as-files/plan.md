# Plan 254 — A denied link and its file are one

Spec: `spec.md` · Status: Draft · Created: 2026-12-30

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II | Agent code still reaches files through `api` alone | Yes |
| III, IV | More is hidden than before, from the agent and from processes; what is spared is listed by place | Yes |
| V | No new setting. The answers are the user's (2026-12-26) | Yes |
| VI, VII | The notice is an event with the host's envelope. It names a hidden file, so it goes to the user's views and the log only | Yes |
| VIII, IX | No network, no package | Yes |
| X | Each row of the spec's tables has a test; the canary's F-26 row becomes ordinary | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The list: add, ask, in any spelling | New, `src/security/linkedfiles.ts` |
| Asked with the deny list and the home's places | `src/security/filepolicy.ts`: calls by name, `hidden`, `keepsFolder`, `hiddenPlaces` |
| Filled by the walk, and asked by it | `src/process/workspacehides.ts`: `#leads`, `#file`, `#needed`; every step of a chain. The walk goes on past MAX_HIDDEN_FILES and refuses then |
| When it is stale, who waits | New, `src/agent/linkwalk.ts`: told by the process runner's ends, git calls that change files and undo; asked before a call |
| One policy for the session | `src/agent/instructionfiles.ts:38` and `folderinstructions.ts:104` make their own today |
| Those that ask only the deny list | `src/agent/denieddefinitions.ts` (skills, commands, agents, functions and their stores), `src/process/buildoperations.ts:436`, `src/process/walksearch.ts:99` |
| Certificates by place | Beside `programs()` in `src/process/workspacehides.ts` |
| Notices | `session.log_notice` from `src/agent/sessionopen.ts`; the canary's exception in `test/security/leak*.ts` |
| `/diff` asks again when it shows text | `src/host/checkpoints.ts` |

## Measure first

1. The walk on this repository, 20,000 and 100,000 files, on Linux and macOS (Java: 22, 75 and 290 ms).
2. A denied link to `/etc/ssl/cert.pem` and to Homebrew's certificates: does a build's TLS fail today, and does the rule by place mend it?
3. A chain of links: is the middle one refused after the first is gone?
