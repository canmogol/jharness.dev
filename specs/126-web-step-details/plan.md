# Plan 126 — Routine step lines in the browser view are details

Spec: `spec.md` · Status: Draft · Created: 2026-12-09

## Approach

- `app.js`: a top-level `jharnessDetail(ev)` says whether an event's step line is routine (spec's mapping). `step()` adds the class `detail` to such a line; `filterOne` hides `.detail` while the checkbox is off. The checkbox starts from `stored("jharness.details")` and a change stores it and calls `filterAll`, as the theme and the other filters do.
- `index.html`: the `details` checkbox under View, after the agent.
- Tests: `ViewerDetailsTest` (jharness-cli, next to `ViewerMarkdownTest`, which has GraalJS on its classpath) runs `jharnessDetail` from `app.js` on events and checks the checkbox and its wiring; `viewer-check.mjs` records a step with a read and `git status` and checks the default, the toggle and the reload.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; two resource files change | Yes |
| II Host owns side effects | Nothing new runs on the host | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Denials, failures, questions and diffs always show; text still set with `textContent`; CSP unchanged | Yes |
| VIII Events | No event changes; the page only filters | Yes |
| IX Native first | Resources already registered; native build in CI | Yes |
| X Tested | `ViewerDetailsTest`, `SessionViewerTest`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Filter | `jharness-web/src/main/resources/dev/jharness/web/app.js`, `index.html` |
| Tests | `jharness-cli/src/test/java/dev/jharness/cli/ViewerDetailsTest.java`, `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] `viewer-check.mjs` in Chromium, Firefox and WebKit on Linux
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A question's answer hides and leaves "asked:" alone | An answered decision carries `by` and stays |
| A hidden line was the only sign of a problem | Only successes hide: denials, timeouts, non-ok calls and non-zero exits always show, except exit 1 with no output, which is "nothing found" (`git config --get-regexp`, `rg`) |
| Exit 1 with no output was a real failure | Rare (failing tools print why); **details** and **every event** still show it |
