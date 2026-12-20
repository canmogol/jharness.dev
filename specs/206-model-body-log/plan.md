# Plan 206 — Logging model-call bodies

Spec: `spec.md` · Status: Done · Created: 2026-12-20 · Decision: D-235

## Approach

- Read D-025, D-235, specs 002, 009, 021, 031, 163 and 205, `HttpProvider`, `ContextProbe`, `SessionLog`, `Settings.layered`,
  `SystemOneReviewer`, `LogCommand`, `FilePolicy` and `DenyList`.
- Tests first for the security parts: redaction, the file's mode and creation, the caps, off by default, the agent refused.
- One writer per session (`BodyLog`), handed to each provider whose profile logs; providers record each exchange at the
  one place it is sent. No new HTTP client: the providers' own client, through the egress proxy, sends as before.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process or runtime | Yes |
| II Host owns side effects | The host writes one more file in its own `~/.jharness`; the agent can't reach it | Yes |
| III Untrusted | No isolate, policy or limit change; the deny list gains `*.bodies.jsonl` | Yes |
| IV No shell | No process | Yes |
| V Proxy | No new client or socket; the providers' requests go through the proxy as before, and the log only copies what they send and read | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Off by default; only the user's own settings or the flag turn it on; secrets always redacted; mode 0600 | Yes |
| VIII Events | `bodyId` on `model.request` and `model.response`, `bodyLog` on `session.started` and `session.model_changed`, write failures and the cap as `session.log_notice` | Yes |
| IX Native first | No dependency; `FileChannel` and NIO options only | Yes |
| X Tested | Redaction, mode, symlink, caps, off by default and the agent's refusal tested first | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Design

| Piece | Where |
| --- | --- |
| The file, its caps and redaction | `BodyLog` (new, `jharness-events`, beside `SessionLog`) |
| The setting | `ModelProfile.logBodies`, `ModelProfiles` (`logBodies` key, `logAllBodies()` for the flag), `Settings.layered` drops a project's `models.*.logBodies` (listed in `settings.ignored`), `Settings.withModels` |
| The flag | `Main --log-model-bodies`: every profile logs, and the System One reviewer |
| Chat requests | `HttpProvider.attempt`: the request line before `send`, a capture of the response stream, the response line when it ends, fails or is cancelled |
| Lookups | `ContextProbe.probe` and `ContextProbe.anthropic` record each request and response |
| Reviewer | `SystemOneReviewer.bodies(BodyLog)`, set only with the flag |
| Session | `Session` opens the `BodyLog`, hands it to the main provider, `/model` switches and subagents of a profile that logs; `bodyLog` on start; notices |
| Reading | `jharness log SESSION --bodies`; the body log's path and size above the timeline and on each listed session |
| Agent refused | Built-in deny glob `*.bodies.jsonl`, for a workspace that holds `~/.jharness` (the home folder itself); `~/.jharness` is outside every workspace and mount otherwise, and hidden from every child |
| Screens | TUI dim line at start; browser view step on `session.started`; `/model` row `bodies logged` |

### Choices inside D-235

| Choice | Why |
| --- | --- |
| Lines are written by one thread of the log's own | A `FileChannel` closes when the thread using it is interrupted (Esc); `SessionLog` uses a stream for that reason, but a stream can't be opened with `O_NOFOLLOW` or `O_EXCL` |
| Created with `CREATE_NEW`, `NOFOLLOW_LINKS` and a 0600 attribute; an existing one (resume) opened with `NOFOLLOW_LINKS` and refused unless a regular file of the user's with no group or other bits | No moment at a wider mode; a planted link is never followed |
| Each line has `kind` (`request`, `response`, `notice`) | `jharness log --bodies` and readers tell lines apart without guessing from fields |
| The cap line is a JSON line (`kind: notice`) | The file stays JSON lines |
| Values redacted in bodies, streams, URLs and headers: the profile's key, the reviewer's key and the session's git tokens, as sent, JSON-escaped and URL-encoded; values under 4 characters are not (as spec 193) | A short value would mask every match; header values by name are always redacted |
| URL: query values whose name holds `key`, `token`, `secret`, `auth`, `password` or `sig`, and any user part, redacted | Keys in URLs |
| The stream is captured to 8 MiB plus 64 KiB, redacted, then cut to 8 MiB | A key across the cut can't leave half of itself |
| A stream's `data:` JSON strings are joined per path (and `index`) across events, and a key found in the joined text is cut out of every piece, in one linear pass (review F1 and R1 of #338) | A repeated key comes split across deltas. A key carried whole within one content block, choice or tool call is cut from every event it spans; a partial key, or one split across blocks, can remain (R2) |
| An error response's body is read whole up to the cap when logging (else 4 KiB as before) | The log shows what came back |
| The reviewer is logged with the flag only | It has no profile of its own |

## Checks

- [x] `mvn -B -ntp -pl jharness-events,jharness-config,jharness-net,jharness-llm,jharness-agent,jharness-cli,jharness-testkit -am test`
- [x] `ThreatModelTest`, `EventContractTest`, `ArchitectureTest`, `DocsTest`, `GuideTest`; SpotBugs on the touched modules
- [x] CI green
