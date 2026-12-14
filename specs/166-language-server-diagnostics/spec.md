# Spec 166 — Language server diagnostics after edits

Status: Done · Phase: After v0.1 · Created: 2026-12-14

## Summary

After the model edits files, nothing tells it about type errors or unresolved symbols until it compiles or runs the tests. Every language has a language server that reports them in well under a second. The user allowed running them (2026-12-13: "it is OK to run the language server (jdtls, tsserver, gopls, pyright, etc.) when needed"). This spec makes language servers a process kind the host may start (constitution Article IV), configured in the user's `languageServers` settings with shipped entries for Java, TypeScript, Go and Python that apply when their program is on `PATH`. A server starts on the first edit of a file it checks, in a trusted project, in the OS sandbox without network and within limits; after each step that changed such files, their errors and warnings are appended to the step's result. `/lsp` shows the servers and turns them off or on.

## Roadmap items

- Language-server diagnostics after edits: jdtls, typescript-language-server, gopls and pyright (or the user's own) start on the first edit in a trusted project, in the OS sandbox without network and within limits; their errors and warnings follow the step's result; `/lsp` (D-202, spec 166)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | After the agent edits a Go file, it reads `undefined: foo` in the step's result and fixes it before running the tests | User, 2026-12-13 |
| — | I install pyright and it is used; I don't have jdtls and nothing about Java happens | User, 2026-12-13 |
| — | A server that is slow to start doesn't hold up the agent or my typing | User, 2026-12-13 |
| — | A server that crashes doesn't take the session down or restart forever | User, 2026-12-13 |
| — | I see which servers run and what they last said, and turn them off for a session | User, 2026-12-13 |

## Design

### Settings

```json
"languageServers": {
  "go": {"memory": "1GB"},
  "python": {"enabled": false},
  "rust": {"command": "rust-analyzer", "files": ["*.rs"], "rootMarkers": ["Cargo.toml"], "programs": ["cargo"]}
}
```

| Key | Meaning | Default and range |
| --- | --- | --- |
| `command` | A program on `PATH`; not a path, a shell or a command runner | — |
| `args` | Arguments; `{cache}` is the server's cache folder | none |
| `files` | Globs it checks (without `/`: the file name at any depth) | — |
| `rootMarkers` | File names whose folder is its root | none: the workspace |
| `programs` | Programs it runs; their `PATH` folders join its `PATH` | none |
| `env`, `writable` | Variables (`{cache}` works); home folders it may write (`~/…`) | none |
| `network` | Network through the egress proxy | false |
| `languageId`, `initializationOptions` | LSP language id (by extension otherwise); `initialize` options | —, none |
| `enabled` | Use it | true |
| `settle`, `wait`, `start` | Quiet time; longest wait per step; longest `initialize` | `500ms` (100ms–10s), `5s` (1s–1m), `60s` (5s–10m) |
| `idle`, `memory`, `cpu` | Idle stop; resident memory and CPU time of its process tree | `15m` (1m–24h), `2GB` (64MB–32GB), `1h` (10s–24h) |
| `maxDiagnostics` | Lines per server and step | 20 (1–200) |

| Shipped | Command | Files | Root markers | Environment |
| --- | --- | --- | --- | --- |
| `java` | `jdtls -data {cache}` | `*.java` | `pom.xml`, `build.gradle(.kts)`, `settings.gradle(.kts)` | programs `java`, `python3` |
| `typescript` | `typescript-language-server --stdio` | `*.ts`, `*.tsx`, `*.mts`, `*.cts`, `*.js`, `*.jsx`, `*.mjs`, `*.cjs` | `tsconfig.json`, `jsconfig.json`, `package.json` | `node` |
| `go` | `gopls` | `*.go` | `go.work`, `go.mod` | `go`; `GOPROXY=off`, `GOTOOLCHAIN=local`, `GOFLAGS=-mod=readonly`, caches in `{cache}` |
| `python` | `pyright-langserver --stdio` | `*.py`, `*.pyi` | `pyproject.toml`, `pyrightconfig.json`, `setup.py`, `setup.cfg`, `requirements.txt` | `node` |

A user entry for a shipped name changes only the keys it sets. A trusted project may set only `enabled` for names the user's settings or the shipped entries define; the rest is ignored and reported (`settings.ignored`). An untrusted project sets nothing.

### Rules

| Part | Rule |
| --- | --- |
| Trust | Servers start only in a trusted project: they may run its code (its `typescript`, Gradle scripts, a `.venv` Python) |
| Start | Lazily, on the first step whose changes (`file.changed`, `folder.deleted` of that agent) a server's `files` match; one server per root. On a session thread that lives as long as the session; `initialize` on its own thread, `processId` null |
| Process | `ProcessRunner.start` with an argument list, in the OS sandbox: hidden home and workspace files (spec 177), writable workspace and `~/.cache/jharness/lsp/NAME/HASH`, no network unless `network` |
| Sync | `didOpen` (first time), else full-text `didChange`; then `didSave`; `didClose` for a deleted file; files over 4 MB are skipped |
| Wait | Until each changed file has diagnostics newer than its change (and not for an older version) and nothing came for `settle`; at most `wait` from the step's end; a server starting longer than `wait` gets no more time; Esc ends the wait |
| Result | Appended after the capped result: `Language server diagnostics after this step (languageServers in settings):`, one line per server, then its errors, then warnings, the edited files before others published since, at most `maxDiagnostics` lines, each message's first line cut to 300 characters |
| Later | Files whose diagnostics didn't come in time are reported with that agent's next step, marked `(for earlier edits)`, for 10 minutes |
| Server requests | `workspace/configuration` (nulls), `workspace/workspaceFolders`, capability registration and progress get answers; others "method not found", so a server never edits files |
| Limits | Every 2 s: resident memory (`/proc` on Linux, `proc_pid_rusage` on macOS) and CPU time of the process tree; over a limit it is killed. Idle for `idle`: `shutdown`, `exit`, tree kill |
| Crash | Ended by itself, failed start, or a limit: restart once with its open files; the second time it is off for the session, the model told once per agent |
| Off | `/lsp off` stops every server; nothing starts until `/lsp on` |
| Exit | The session's close stops every server and its process tree |

### What the model and the user see

```
Result of your code:
written

Language server diagnostics after this step (languageServers in settings):
- go (gopls): 1 error, 0 warnings (checked api/main.go)
  - api/main.go:12:5: error: undefined: foo [compiler UndeclaredName]
- java (jdtls): still starting; its diagnostics come with a later step
```

| Where | What |
| --- | --- |
| Terminal | Dim `▸ lsp go: 1 error, 0 warnings in 1 file (0.4 s)` per server and step; `▸ lsp go started (gopls) in 1.2 s`; an error line when one crashes, goes over a limit or is turned off |
| Browser | The same step lines |
| `/lsp` | Each server: not found on `PATH`, turned off in settings, starts when…, running in ROOT with N files open, or off for this session and why; its last diagnostics |
| Events | `lsp.started` (`server`, `command`, `root`, `durationMs`), `lsp.stopped` (`reason`, `message`, `restarting`, `disabled`), `lsp.diagnostics` (`step`, `files`, `errors`, `warnings`, `shown`, `waitedMs`, `outcome`), `lsp.toggled` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A hand-written LSP client reads and writes Content-Length frames (any header case, extra headers, byte lengths), matches answers by id, answers the server's requests as listed and refuses others, times out, and reports a broken or ended stream once. |
| AC-02 | Servers start only through `ProcessRunner` with an argument list, in the OS sandbox, without network by default; a server can't read the hidden home files; memory and CPU-time limits stop it; idle servers stop. |
| AC-03 | After a step that changed files a server checks, the step's result carries that server's errors and warnings, edited files first, capped, with the server started on the first such edit; files no server checks add nothing. |
| AC-04 | `/lsp` lists the servers, their state and last diagnostics; `/lsp off` stops them for the session and `/lsp on` lets the next edit start them; the terminal and the browser show the same step line; the events carry counts and timings. |
| AC-05 | A slow start never holds a step past `wait`, and its diagnostics come with a later step; nothing in the terminal waits for a server. |
| AC-06 | A crash restarts the server once; a second one turns it off for the session, said to the model once and to the user; an `initialize` that never answers is a failed start within `start`. |
| AC-07 | The session's end stops every server and leaves no process behind. |
| AC-08 | `languageServers` parses with the shipped entries and ranges; a trusted project may only turn known servers on or off; an untrusted project starts none. |
| AC-09 | Constitution Article IV and `CLAUDE.md` name language servers; D-202, Q213, the roadmap, the user guide (section and settings row), `docs/extensions.md`, the README and the agent's guide say so. |

## Out of scope

- Hover, completion, code actions or rename; only diagnostics.
- Incremental `didChange`.
- Starting servers for files the agent only reads.
- Downloading or installing servers.
- Windows.

## Dependencies and assumptions

- No new third-party dependency: the client uses Jackson's tree model, as the MCP client does. The macOS memory reading uses the foreign function API, as the model helper does.
- A new module, `jharness-lsp`, between `jharness-process` and `jharness-agent`.
- Real servers aren't installed on the VPS; the tests use a fake server in Python, and the native build is checked on Linux.
