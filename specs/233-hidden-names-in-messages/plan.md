# Plan 233 — Hidden names in messages

Spec: `spec.md` · Status: In progress · Created: 2026-12-25

## Approach

- A test for each leak first, run red, then the fix.
- The file policy decides everywhere; no second list of rules.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or process type | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | The same `git` and `rg` calls through `ProcessRunner`, typed | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | Less is shown, nothing more | Yes |
| VIII Events | Same events; the output of `rg`'s is filtered | Yes |
| IX Native first | Plain JDK | Yes |
| X Tested | Each case has a test that failed first, and a probe in the canary leak test | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Messages | `GitOperations`: `refusal`, `configChange`, `refuseConfigRestore` |
| git's own lines | `GitOperations.GitSaid` holds them, `telling` around each public call shows them through `GitWorkFiles.message`, the filter `add` and `restore` use already; `GitOutputFilter.filesNamed` says what a name in or around `.git` tells |
| The search's event | `RipgrepSearch` gives `ProcessRunner.run` what the event may show of the output; `Search.create` gets the file policy's `hidden` from the session |
| Globs | `Glob`, used by `DenyList` |
| Probes | `LeakPlants`, `LeakProbes` |

Why the output of `rg` is filtered and not left out: the event is how the user sees in the viewer what a search found, and the filter is small, since `rg` prints one result a line (`--json`) or a name (`--null`). Its answer is parsed from the unfiltered output as before and filtered by `HostApi`, so how many results a call gives stays the same. More exclusions for `rg` can't do it: its globs count from other places than the deny list's, and a build folder's own files must still show.

Why a matcher of our own: a limit on groups or stars would refuse globs that are fine, or deny every file because of one. Following all ways at once needs no limit.

## What can go wrong

| Case | Answer |
| --- | --- |
| `rg` prints a path that isn't UTF-8 (in a listing it comes with U+FFFD), a line is cut at the output's limit, or `rg` is stopped in the middle of a name | Not shown |
| git's words are long, or are cut where a name stands | Only the end is checked and shown, and a line cut at the start or the end isn't |
| The filter fails | The event has no output; it is still published |
| Many results hold up the call | The file policy takes about 0.08 ms a file (measured: 1.5 s for 20,000), so an event tells of the first 1,000 files a search found and says when there were more |
| The new matcher reads a glob in another way | Compared with the old one on random globs and names, and by a test with the JDK's own matcher |
| Matching gets slower for ordinary lists | Measured on this repository's 34,000 paths with the default list: 0.1 s, where it was 0.4 s, as a name without the longest text of a glob is turned down at once |

## Checks

- [ ] Tests of the touched modules and those above them on Linux; the canary leak test on macOS
- [ ] The `spotbugs` and `lint` jobs' commands
- [ ] CI green, Linux and macOS

## Risks

| Risk | Response |
| --- | --- |
| Someone relies on the full output in `rg`'s event | It never reached the model; the user can search outside JHarness |
