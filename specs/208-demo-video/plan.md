# Plan 208 — A video of the terminal UI and the Web UI

Spec: `spec.md` · Status: Done · Created: 2026-12-18

## Approach

- A tiny ES-module project in `scripts/demo/project/`: `cart.js` adds each item's price but ignores its quantity, and `test/cart.test.js` (`node --test`) has one passing and one failing test. The fix is one line, so a take stays short.
- `scripts/demo/clean-env.sh` runs a command with every environment variable dropped except a short list: `HOME` under `/tmp/jharness-demo/demo`, user and host `demo`, `PS1='$ '`, a `PATH` of the tool folders, and `ANTHROPIC_API_KEY` (kept in the environment only). Both takes run JHarness through it.
- `make.sh` prepares each take from scratch: the project copied to `/tmp/jharness-demo/shop` as a git repository, the demo's `settings.json` (an `anthropic` profile with its price, mode `ask`, `ui.events` `details` so the test's `npm exited 0` line shows), the project trusted, and `npm test` allowed for it, so the edit is the one question the video shows. It then records, runs the end check, retries at most 3 times, encodes and checks the sizes.
- Terminal take: `tui.tape` for VHS, 960×600, waiting on screen text (`Allow editFile`, `npm exited 0`, the status line without `working`, `Undid turn 1`) with time limits. VHS drives Playwright's Chromium through a link on the clean `PATH`, so it downloads no browser.
- Web UI take: `web.mjs` starts JHarness in a tmux server of its own, runs `/view`, and opens the control link in Playwright's Chromium at 960×600 with the page's video recording; it sets the page's own choices (Events `details`, the Session section open) in `localStorage`, types the prompt, clicks **Once**, waits for the test and the turn's end, clicks **Last diff** and **Undo turn** (accepting its confirm). The start of the recording, while the page loads, is cut.
- `check.py end` reads the session log: the edit's question answered yes by the user, a `file.changed`, `npm` exiting 0 after the last change, a `checkpoint.restored` after it, no reply with stray tool markup, no key; and the project's files equal `scripts/demo/project/`. `check.py size` holds the limits; `check.py secret` looks for a key in the logs and the work folder before anything is written.
- ffmpeg writes VP9 WebM and H.264 MP4 at 15 fps with short fades at both ends, no audio track, and a WebP poster from the screenshot taken at the edit's question.
- The site: spec 207's slot is shown with both videos (`muted playsinline controls loop preload="none" poster`, WebM then MP4), the captions say what happens; `site.js` already pauses the other tab's video. `website-check.py` gains the files, the sizes, the video attributes and the CSP's `media-src 'self'`.

## Constitution check

| Article | Question | Answer | Pass |
| --- | --- | --- | --- |
| I | Does the feature add a process, server or runtime outside the binary? | No: maintainer scripts under `scripts/demo/`; nothing joins the binary | Yes |
| II | Does any side effect happen outside host code or skip permissions? | No product change; the takes use the normal permission questions | Yes |
| III | Does it change sandbox policy, limits, engine or context lifetime? | No | Yes |
| IV | Does it start a process? Only through `ProcessRunner` with typed arguments? | No product process; the scripts start VHS, tmux, ffmpeg and Playwright on the maintainer's machine; the agent's `npm test` goes through `ProcessRunner` in the OS sandbox as always | Yes |
| V | Does it make a network connection? Only through the proxy? | JHarness reaches Claude through its proxy as always; `tools.sh` downloads only VHS, pinned by SHA-256 | Yes |
| VI | Does it pass anything but strings or JSON across the isolate boundary? | No | Yes |
| VII | Does it change approvals, trust or secret handling? | No product change. The key stays in the recording process's environment: never typed, never an argument, never in a file; the end check and `check.py secret` fail on a key in a log or the work folder | Yes |
| VIII | Does every new action emit an event? | No new action | Yes |
| IX | Does every new dependency build and run under Native Image? | No dependency added to the build or the binary | Yes |
| X | Are the security rules it touches covered by tests? | The clean setting and the key's handling have cases in `scripts/demo/demo-test.py` (CI's `lint`) | Yes |
| XI | Does every task trace to an acceptance criterion? | Yes, see `tasks.md` | Yes |

## Design

| Piece | Where |
| --- | --- |
| Demo project | `scripts/demo/project/` (`package.json`, `cart.js`, `test/cart.test.js`) |
| Scripts | `scripts/demo/make.sh`, `tools.sh`, `clean-env.sh`, `tui.tape`, `web.mjs`, `check.py` |
| Their cases | `scripts/demo/demo-test.py`; the `demo video scripts check` step and shellcheck and ruff over `scripts/demo/` in `ci.yml`'s `lint` job |
| Videos | `website/media/demo-tui.{webm,mp4,webp}`, `website/media/demo-web.{webm,mp4,webp}` |
| Site | `website/index.html` (slot shown, sources, posters, captions), `website/style.css` (comment), `scripts/website-check.py` and its cases |
| Docs | `docs/testing/manual-checks.md` (the remake), `docs/testing/README.md` (rows), `product/roadmap.md` |

## Checks

- [x] `python3 -I scripts/demo/demo-test.py`
- [x] `python3 -I scripts/website-check-test.py && python3 -I scripts/website-check.py .`
- [x] `python3 -I scripts/testing-docs-check-test.py && python3 -I scripts/testing-docs-check.py .`
- [x] shellcheck 0.12.0 and ruff 0.17.6 over `scripts/demo/`
- [x] `scripts/demo/make.sh` with a key: both takes kept, the sizes within limits, no key in the logs or the work folder
- [x] Frames at the question, the passing test, the diff and the undo looked at; the page's demo section in Playwright at 360 and 1440 px, light and dark
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| Model output varies | The end check throws a take away and retries, at most 3 times, then stops with the reasons; the tape and the page wait on text, not on time |
| Claude Sonnet 5.5's first reply in this setting carried `<invoke name="js">` markup before its code block (5 of 5 takes), which the TUI and the page print as text | The end check rejects stray tool markup. The kept takes were recorded with `DEMO_MODEL=claude-opus-5-5`, which answered cleanly; `make.sh` knows both models' prices. D-241 then made `claude-opus-5-5` the default; the markup gets its own spec |
| The status line is cut at 960 px (`turn 1 · s…`) | The tape's wait for the turn's end matches the cut line too |
| The project's permission file is keyed by a hash of the project path | `make.sh` computes it as `SessionLog.projectFolder` does; a change there shows as a second question and a failed take |
| `/tmp` on macOS is `/private/tmp` | The trust entry and the permission file use the real path; the screen then shows `/private/tmp/jharness-demo/shop`, still neutral |
