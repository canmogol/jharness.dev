# Plan 253 — The file rules agree everywhere

Spec: `spec.md` · Status: Draft · Created: 2026-12-29

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II | Unchanged: agent code reaches files through `api` alone | Yes |
| III, IV | A link upwards hides nothing, where before nothing ran. What the deny list names itself, the home's credential files and `~/.jharness` stay hidden, also when such a link stands beside them | Yes |
| V | The settings give no more than `/mount` does (D-115) | Yes |
| VI to VIII | No permission, network or event type changes | Yes |
| IX | No package | Yes |
| X | Each refusal and each message has a test; one test asks all places | Yes |
| XI | This spec | Yes |

## Tried before (`757809ff`, Linux)

| Case | Result |
| --- | --- |
| `files.mounts` with the home, the folder above it, `/` | Mounted |
| `up.pem` to the workspace, above it, `/`, `/usr`; then `cat a.txt` as a build runs | "No such file or directory", "Can't chdir", "execvp /bin/cat: No such file or directory" |
| `up.pem` to `/etc` | The build runs, without `/etc` |
| `readFile` of a file in a folder with mode 300 | "changed after it was checked (… isn't a plain folder)" |
| The same with mode 600 or 000 | "no such file" |

## Design

| Piece | Where |
| --- | --- |
| What is never mounted | `tooWide` in `src/agent/mountstore.ts`, asked by `check` and by `src/agent/sessionopen.ts` |
| Links | `#needed` in `src/process/workspacehides.ts` |
| Closed folders | `shut` in `src/host/api/files.ts`: asked only once a call has failed, so that opening and writing files stay as they are |
| Tests | `test/agent/homemount.test.ts`, `test/process/linksupwards.test.ts`, `test/host/unreadablefolder.test.ts`, `test/process/hiddenagreement.test.ts` |
