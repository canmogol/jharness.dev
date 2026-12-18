# Spec 208 — A video of the terminal UI and the Web UI

Status: Done · Phase: After v0.1 · Created: 2026-12-17

## Summary

A visitor to jharness.dev should see JHarness work, and see that the terminal UI and the Web UI do the same things.
This spec records one short task done twice, once driven from the terminal and once from the Web UI's control link,
with Claude as the model. The two silent videos go in the site's slot under the hero (spec 207), as two tabs, TUI and
Web UI; a video plays only when the visitor clicks it. The recording scripts live in the repository, so the video can be made again with one command
when the UI changes. Recording costs a few cents of model use a take, so it runs on request, never in CI.

## Roadmap items

- A video of the terminal UI and the Web UI doing the same task, in two tabs on jharness.dev, made by scripts kept in the repository (`scripts/demo/`, Claude as the model, on request, never in CI) (spec 208; after spec 207)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A visitor sees in half a minute how JHarness works, in the terminal and in the browser, and how the two compare | User, 2026-12-17 |
| — | When the UI changes, a maintainer remakes the video with one command instead of by hand | User, 2026-12-17 (scripts kept in the repo) |

## Design

| Part | Choice |
| --- | --- |
| The task | A tiny project in `scripts/demo/project/` with one failing test (see Q-2). The same prompt in both takes: "fix the failing test". The take shows: the agent reading the code, the edit and its permission question (answered yes), the test run in the OS sandbox passing, `/diff`, then `/undo` putting the file back |
| Model | Claude, through an `anthropic` profile in the demo's settings, `claude-sonnet-5-5` by default (fast, and the cheapest Claude that does the task well); D-241 later made `claude-opus-5-5` the default; `DEMO_MODEL` overrides it. The key comes from `ANTHROPIC_API_KEY` and is never typed on screen or written to a recorded file |
| Clean setting | Each take runs with a fresh `HOME` under a temporary folder, user name `demo`, the project copied to `/tmp/jharness-demo/shop`, a plain `$ ` prompt and the default theme, so no machine name, home folder or real setting shows. Permission mode `ask`, so the question appears |
| Terminal take | `scripts/demo/tui.tape` for VHS: 960×600 px, a fixed font and size, typing at a readable speed, setup hidden; it waits for on-screen text (the question, the passing test) instead of fixed sleeps, with a time limit |
| Web UI take | `scripts/demo/web.mjs` with Playwright (as `viewer-check.mjs` finds it): starts a session, opens its control link at 960×600, types the same prompt in the message box, answers the same question, runs `/diff` and **Undo turn**; records the page's video. Only the page is recorded: no address bar, so the link's token never shows |
| Output | `scripts/demo/make.sh` runs both takes, each recorded on its own, then ffmpeg writes each as WebM (VP9) and MP4 (H.264, for Safari) with a poster still: `website/media/demo-tui.webm`, `demo-tui.mp4`, `demo-tui.webp`, and the same for `demo-web` (D-237) |
| Size | At most 1.5 MB for each take's WebM and MP4 together and 60 KB for each poster; `make.sh` fails above that and tells which setting to lower |
| A take that went wrong | Model output varies, so `make.sh` checks each take's end: the test passes after the edit, and the file is back as it was after the undo, from the session log. A take that fails the check is thrown away and tried again, at most 3 times; it then stops and says why. It prints each take's cost from `/usage` |
| Tools | VHS from its release, pinned with its SHA-256 in `scripts/demo/tools.sh`; ffmpeg and Node from the system (their versions printed); Playwright as `viewer-check.mjs` already uses it. Nothing new joins the build or the binary |
| On the site | Spec 207's slot under the hero: two tabs, **TUI** and **Web UI** (real buttons in a tab list, arrow keys move between them), TUI first; the chosen tab shows its `<video muted playsinline controls preload="none" poster>`, WebM first, then MP4. Nothing plays by itself: a video plays when the visitor clicks it, and switching tabs pauses the other. A short text under it says what happens in it, for anyone who can't see it. The CSP gains `media-src 'self'`; `website-check.py` checks the files exist and the size limits hold (D-238) |
| When to remake | On request, and before a release whose UI changed; listed in `docs/testing/manual-checks.md` with the command and the rough cost |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `scripts/demo/make.sh` with `ANTHROPIC_API_KEY` set records both takes, each on its own, and writes `website/media/demo-tui` and `demo-web`, each as `.webm`, `.mp4` and a `.webp` poster; without the key, or without VHS, ffmpeg, Node or Playwright, it stops at once naming what's missing and how to get it. |
| AC-02 | Both takes run the same prompt on a fresh copy of the demo project and show the same steps: the question for the edit, the passing test, the diff and the undo. |
| AC-03 | No take shows or writes the API key, a real user name, home folder or machine name: the setting is the clean one in the design, and a test of the scripts checks the environment they build. |
| AC-04 | A take whose end check fails is thrown away and retried, at most 3 times, then `make.sh` stops with the reason; each kept take's cost is printed. |
| AC-05 | Each video is a 960×600 take, silent, looping cleanly, within the size limits; `make.sh` fails above them. |
| AC-06 | VHS is downloaded at a pinned version and checked against its SHA-256; no other tool is downloaded by the scripts. |
| AC-07 | The site shows the two videos in two tabs, TUI and Web UI; only the chosen tab's video shows, nothing plays until the visitor clicks it, switching tabs pauses the other, and each has a poster and a short text description; `website-check.py` checks the files and limits, and the CSP allows only the site's own media. |
| AC-08 | The scripts' own tests (the clean environment, the end check, the size check) run in CI's lint job without recording anything or calling a model. |
| AC-09 | `docs/testing/manual-checks.md` says when and how to remake the video and its rough cost; the roadmap row is ticked. |

## Out of scope

- Recording in CI, or on every UI change: it needs a key and costs money; it runs on request.
- A replay model that plays a recorded session back identically: that is production code and needs its own spec.
- Sound, a voice-over or subtitles beyond the labels and the text description.
- Showing subagents, extensions or the reviewer: one plain task only.

## Dependencies and assumptions

- Spec 207 merged, with its slot under the hero.
- The Web UI's control link can start the task, answer the question, show the diff and undo, as the user guide says.
- A take costs a few cents with `claude-sonnet-5-5` and about twice that with `claude-opus-5-5`, the default since D-241; a full run, retries included, about a dollar or less.

## Open questions

- None left open: the user chose two takes recorded on their own (D-237, Q248), then two tabs, TUI and Web UI, that play on click (D-238, Q249); the task is the recommended tiny JavaScript project.
