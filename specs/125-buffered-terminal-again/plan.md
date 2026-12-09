# Plan 125 — The slow-terminal buffer works again with JLine 4

Spec: `spec.md` · Status: Draft · Created: 2026-12-09

## Approach

- `BufferedTerminal.system()` builds the terminal as `Main` did (`TerminalBuilder`, system, `ffm` provider) with native signals off, and wraps it. `Main` calls it.
- `BufferedTerminal.Sys extends AbstractUnixSysTerminal`, built from the real terminal's provider, stream, name, type, encodings and current attributes, with native signals on:
  - `writer()` is a `PrintWriter` over the `Output` buffer; `output()` is the buffer. `Output.write` is synchronized and appends whole writes in order, so writes from several threads (the agent's, JLine's redraws, the status line) never share an unsafe buffer: JLine's `FastBufferedOutputStream` of the real terminal is written only by the drain thread.
  - `doGetAttributes`, `doSetAttributes`, `doGetSize`, `doSetSize`, `reader()` and `input()` go to the real terminal; its input keeps JLine's `poll(2)` reads.
  - `handle` sets the handler here (native registration) and on the real terminal, whose input raises software signals.
  - JLine keeps its probe results (modes, grapheme clusters) per terminal object: `system()` builds the real terminal with `graphemeCluster(false)` and probes and enables grapheme clusters on `Sys`, as the builder does, before any reader runs; `hasPollSupport` is true over the FFM terminal, so the mode probe runs on the caller's thread as before.
  - `doClose`: JLine's close (status area, attributes), then the buffer drains for up to 2 s, then the real terminal closes.
- `around`: an `AbstractUnixSysTerminal` is wrapped; a `DumbTerminal` is returned; anything else throws with assertions on, else one stderr line.
- Test: `StalledPtyChild` runs in a child JVM under `python3 -c "import pty, sys; pty.spawn(...)"`, whose output pipe the test leaves unread until the writes returned.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; JLine classes already in the image, no reflection or new FFM calls | Yes |
| II Host owns side effects | Terminal output only | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process in production code; the test starts `python3` and a JVM with argv lists | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | The 8 MiB limit stays | Yes |
| VIII Events | No new action; emits none | Yes |
| IX Native first | Native binary checked on Linux under tmux; CI builds Linux and macOS | Yes |
| X Tested | `BufferedTerminalTest.theSystemTerminalOnAStalledPtyDoesNotStallTheAgent` (failed first), `anUnknownKindOfTerminalFailsLoudly` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Buffered system terminal | `jharness-cli/.../BufferedTerminal.java` |
| Wiring | `jharness-cli/.../Main.java` |
| Tests | `jharness-cli/src/test/.../BufferedTerminalTest.java`, `StalledPtyChild.java` |

## Checks

- [x] The CLI tests pass
- [x] Native binary on Linux: a `jharness-terminal` thread, `tui-tmux-check.py` passes
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| JLine adds more state it sets up in the builder | `tui-tmux-check.py` on the native binary compares the screen; the probe and grapheme state were found that way |
| A later JLine changes the system terminal's class again | `around` throws in tests; the pty test builds the real terminal |
| The real terminal's shutdown hook closes it before `Sys` | `Sys` ignores the closed terminal when restoring attributes; the real one restored them |
| JLine's base class opens its own streams on the tty | They are never read or written; the input pump starts only on a read |
