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

## Measured first (T001, 2026-12-30)

The walk, median of 8 runs after the first, and its longest stretch without a pause:

| Files | Linux server | macOS | Java 0.0.6 |
| --- | --- | --- | --- |
| 20,000 | 163 ms, 2 ms | 133 ms, 2 ms | 75 ms |
| 100,000 | 880 ms, 9 ms | 665 ms, 2 ms | 290 ms |

- **After T003 and T004:** 20,000 files 60 ms, on the Linux server. The kinds come from the listing, and the deny list no longer builds a set for a name with one form. The search for links alone asks the deny list about links and folders only: a session in them opens 20 to 35 ms later than before (61 ms, then 81 to 96 in two measurements).
- For 20,000 files `lstat` takes 48 ms (macOS 32) and the deny list 46 (39). Listing with the entries' kinds costs no more than listing names, so the walk takes the kind from the listing and asks `lstat` only where the listing doesn't know it. That comes first in T003, as AC-09 allows 100 ms.
- **Certificates.** With a denied link to `/etc/ssl/certs/ca-certificates.crt` a build on Linux loads 0 of 112 certificates. On macOS `/etc/ssl/cert.pem` and Homebrew's `ca-certificates/cert.pem` can't be opened. Without the link's rule all load, so sparing them by place mends it. Homebrew's `openssl@3/cert.pem` is a link to `ca-certificates/cert.pem`: the places are compared by their real paths.
- **A chain** `.env` → `middle` → `config/dev.env`: while `.env` is there, all three are refused to a process. Once it is gone, `middle` and `config/dev.env` both show the secret. The file's real path on the list covers both names; the middle one is listed too, for when something else is put in its place.
