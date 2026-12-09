# Spec 112 — A rule under each sent message

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

The thin line above the prompt (spec 067) moves down with each new prompt, so once a reply comes the sent message runs straight into it:

```
> Hi
Hi! I'm JHarness, working in your jharness.dev project. …
```

The same thin line now stays under each sent message, once something answers it:

```
> Hi
────────────────────────────
Hi! I'm JHarness, working in your jharness.dev project. …
────────────────────────────
>
```

## Roadmap items

- TUI: a thin line under each sent message sets it apart from the reply (D-146, spec 112)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Scrolling back, I can tell where my message ends and the reply starts | User, 2026-12-08 ("I think we can keep the line", with the layout above) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | On a live terminal, after a message is sent, the first text that follows it (the reply, a step, `▸ queued`, a notice) comes after a dim line as wide as the prompt's, once. |
| AC-02 | No line shows when nothing follows: a command that printed nothing leaves none waiting, and a newer message's line replaces a waiting one, so lines never double. While the model is still thinking, only the prompt's own line shows under the message. |
| AC-03 | Commands get it too when they print (`/help`); dumb terminals and `-p` never show it. |
| AC-04 | The user guide, `docs/manual-checks.md`, D-146, Q157 and the roadmap say so. |
| AC-05 | Fix: typing while the waiting line (spec 110) comes or goes no longer leaves a copy of the prompt's line on screen. |
| AC-06 | Fix: Esc during dictation (spec 111) leaves one line above the prompt, not two; the status area shrinks like the waiting line's (AC-05). |
| AC-07 | Fix: dictation's transcript is read from the text file whisper-cli writes (`-otxt -of`), so its log lines and OpenMP's warnings never reach the prompt. |

## Out of scope

- A line between a reply and the next message (the prompt's own line is there).
- Turning it off: it is the same line the prompt already shows.

## Dependencies and assumptions

- The line above the prompt (spec 067) and output above the prompt (specs 055, 078).

## Open questions

None.
