# Spec 125 — The slow-terminal buffer works again with JLine 4

Status: Draft · Phase: v0.1 · Created: 2026-12-09

## Summary

Spec 103 (AC-10, D-136) put the terminal's output in a buffer so that a terminal that stops reading never stalls the agent. `BufferedTerminal.around` rebuilt JLine's `PosixSysTerminal` over a pty whose output went through the buffer, and returned any other terminal as it was. Since the JLine 4.7.1 upgrade (2026-12-08) the FFM provider builds an `FfmUnixSysTerminal`, which has no pty, so the buffer was silently off on Linux and macOS:

| | Before | After |
| --- | --- | --- |
| Terminal JHarness runs in | `FfmUnixSysTerminal`, unbuffered | `BufferedTerminal.Sys` over it, buffered |
| A stalled terminal | The agent's thread waits on every write | Writes return; one `jharness-terminal` thread waits |
| A terminal `around` can't wrap | Returned as it is, unnoticed | Tests fail; the binary says so on stderr |
| Tests | A `DumbTerminal` over the buffer | Also the real terminal, built as `Main` builds it, on a real pty |

## Roadmap items

- Fix: the slow-terminal buffer works again with JLine 4.7.1's system terminal, and a terminal it can't wrap fails the tests

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When my SSH session pauses or my tmux client stops, the agent keeps working | Spec 103, AC-10 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Regression test, failing first: on a real pty that nobody reads, the terminal built as `Main` builds it (`BufferedTerminal.system()`) takes 2 MiB of writes from another thread within 5 s, and every line reaches the pty in order once it is read. Linux and macOS. |
| AC-02 | The buffered terminal is a JLine system terminal: its `writer()` and `output()` are the buffer, safe to use from several threads, writes in order; attributes, size, input and reader are the real terminal's; signals reach the handlers set on it, native and software ones. JLine's probes (modes, grapheme clusters) give the same results as on the real terminal, before the TUI reads. Spec 103's 8 MiB limit, dropping rule, notice and 2 s close wait are unchanged. |
| AC-03 | `around` leaves a dumb terminal as it is. Any other kind it can't wrap throws when assertions are on (the tests) and prints one line on stderr otherwise. |
| AC-04 | The native binary on Linux runs its terminal buffered (a `jharness-terminal` thread) and passes `tui-tmux-check.py`; CI builds it on Linux and macOS. |
| AC-05 | D-160, Q171, a roadmap row, and a note in spec 103's plan. |

## Out of scope

- `LockedWriter` and the TUI's own locking (spec 121); the buffer only has to stay thread-safe under it.
- Windows terminals (after v0.1).

## Dependencies and assumptions

- JLine 4.7.1: `AbstractUnixSysTerminal` has a protected constructor and public `writer()`, `output()`, `reader()` and `input()` that a subclass may override.
- `python3` on the machines that run the tests (Linux and macOS CI runners have it).

## Open questions

None.
