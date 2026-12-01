# Plan 070 — Option+Backspace stops at `/`

Spec: `spec.md` · Status: In progress · Created: 2026-12-01

## Approach

- **Words.** The reader's `WORDCHARS` variable is JLine's default without `/`: `*?_-.[]~=&;!#$%^(){}<>`. Backward-kill-word, kill-word and the word moves all use it.
- **Tests.** `TuiTest`: ESC DEL three times on `/mode ask`, and on a path, checked through the buffer that reaches the session.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency | Yes |
| II Host owns side effects | No change | Yes |
| III Untrusted | No change | Yes |
| IV No shell | No change | Yes |
| V Proxy | No change | Yes |
| VI Strings | No change | Yes |
| VII Safe by default | No change | Yes |
| VIII Events | No change | Yes |
| IX Native first | tmux check by hand with the native binary | Yes |
| X Tested | `TuiTest` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [ ] `mvn install` on Linux
- [ ] `mvn install` on macOS
- [ ] Alt+Backspace in tmux with the native binary on Linux and macOS
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| Paths now delete one folder at a time | As in zsh; Ctrl-W still deletes back to a space |
