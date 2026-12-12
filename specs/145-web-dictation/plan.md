# Plan 145 — Dictation in the browser view, with live text

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- `Dictation`: the `whisper-cli` run becomes `static transcribe(whisper, model, tmp, runner, pcm)` and the missing-piece check `static missing(whisper, model)`, shared by the terminal, the browser and spec 147. The WAV is created 0600.
- `LiveTranscriber` (jharness-cli): appended PCM in a growing tail; passes on an `Executor`, triggered by `append` (or `poll`) when due; energy VAD on 20 ms frames (quiet below max(260 RMS, 12% of the tail's loudest frame)); final cut at the middle of the last pause, or at the quietest 200 ms once the tail reaches 25 s; next pass due `max(interval - took, took)` after a pass ends; `finish(timeout)` runs the last pass and waits; `cancel()` interrupts a running pass. Updates go to a listener and `latest()`. Clock and executor injected for tests.
- `BrowserDictation` (jharness-cli): one recording per session with a random id; checks the pieces at `start`; per chunk the order, size, total and rate limits and the 30 s expiry; `stop` waits for the last pass; events with `source: "browser"`, never the text.
- `Control` (jharness-web): default `dictation(op, id, reason)` and `dictationChunk(id, seq, pcm)` returning JSON, and `Control.Refused(status, message)`. `BrowserControl` delegates to `BrowserDictation`.
- `SessionViewer`: the two paths in `CONTROL_POSTS`; chunks need `application/octet-stream` and at most `MAX_CHUNK` (96 KiB), with `id` and `seq` checked in the query; `Refused` keeps its status; a `Permissions-Policy` header on every response; `dictation-worklet.js` served like the other scripts (and in the native image's resources).
- Page: `index.html` gets the strip and the microphone button; `app.js` gets pure functions (`jharnessKeyCombo`, `jharnessKeyCheck`, `jharnessDefaultDictationKey`, `jharnessInsertDictated`, `jharnessClock`), the recorder (AudioContext made at the press, worklet, chunks one at a time in order), the strip, press/hold handling for the button and the key, Esc, and `dictationKeyField(container)`; `jharnessDetail` hides dictation's `process.*` lines unless **details**. `app.css` styles the strip and the button.
- Checks: `LiveTranscriberTest`, `BrowserDictationTest`, `DictationEndpointTest`, `ViewerDictationTest`; `viewer-check.mjs` gets a dictation check (a live session with a stand-in `whisper-cli` and a sparse model file; chromium's fake audio file with pauses, firefox's fake tone; webkit skips the audio when it can't record) and `--only`.
- Docs: user guide, manual checks (table, by-hand check, run log), D-180, Q191, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; one new page file in the image's resources; whisper.cpp stays the user's program as in D-145 | Yes |
| II Host owns side effects | The host runs `whisper-cli` and writes the temporary WAV; the page only records and posts | Yes |
| III Untrusted | No isolate change; no `api` method: agent code can't reach the microphone or the audio | Yes |
| IV No shell | `whisper-cli` through `ProcessRunner` with typed arguments, as D-145 | Yes |
| V Proxy | No network: the audio goes from the page to the loopback viewer (or through Tailscale Serve, D-133); `whisper-cli` runs with no network; no listener or client added | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Control token, Origin and body type checked first; size, total, rate and order limits; one recording; expiry; CSP unchanged; `Permissions-Policy` limits the microphone to the page's origin; text set with `textContent` only | Yes |
| VIII Events | `dictation.started`, `completed`, `failed` with a host envelope, agent `dictation`, `source: "browser"`; no text or audio | Yes |
| IX Native first | No new library; the worklet is in the native resources; the native binary runs the browser checks | Yes |
| X Tested | Four unit test classes; `viewer-check.mjs`; the endpoint's security checks have tests | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Engine | `jharness-cli/src/main/java/dev/jharness/cli/LiveTranscriber.java` |
| Browser recordings | `jharness-cli/src/main/java/dev/jharness/cli/BrowserDictation.java`, `BrowserControl.java`, `Dictation.java` |
| Endpoint | `jharness-web/src/main/java/dev/jharness/web/Control.java`, `SessionViewer.java` |
| Page | `jharness-web/src/main/resources/dev/jharness/web/index.html`, `app.js`, `app.css`, `dictation-worklet.js` |
| Tests | `LiveTranscriberTest`, `BrowserDictationTest`, `ViewerDictationTest` (jharness-cli); `DictationEndpointTest`, `SessionViewerTest` (jharness-web); `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Engine API (for spec 147)

| Member | Meaning |
| --- | --- |
| `new LiveTranscriber(Whisper, Consumer<Update>)` | Default tuning (2 s, 0.6 s pause, 25 s cut, 1 s minimum), system clock, a thread per pass |
| `new LiveTranscriber(Whisper, Tuning, LongSupplier clock, Executor, Consumer<Update>)` | For tests and other callers |
| `append(byte[] pcm)` | 16 kHz mono 16-bit little-endian; starts a pass when due; throws once finished or cancelled |
| `poll()` | Starts a due pass without new audio |
| `latest()`, `seconds()` | The latest `Update(finalText, draft, done, reason, message)`; seconds of audio |
| `finish(Duration)` | Last pass; returns the final `Update` (all final, no draft) or a failure (`silence`, `no-speech`, `too-short`, `whisper-failed`, `timeout`) |
| `cancel()` | Drops everything; a running pass is interrupted, so its `whisper-cli` is stopped |
| `Whisper` | `pcm -> Dictation.transcribe(whisper, model, tmp, runner, pcm)` in the product |

## Checks

- [x] `mvn -o verify -DskipNative`
- [x] `viewer-check.mjs` (twice) and `tui-tmux-check.py` on the native binary on Linux
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| whisper.cpp hallucinates on short or silent windows ("you", "thank you") | Silence is never sent; a draft needs 0.5 s and speech; a pause needs 1 s before it |
| A slow CPU can't keep up with a pass every 2 s | One pass at a time; a slow pass makes the next wait as long as it took; stop reuses an unchanged draft |
| The page's key clashes with the browser or the desktop | The field refuses reserved combinations; per-browser choice; Linux defaults to Alt+Space |
| Microphone permission prompts take longer than a hold | A release while starting is a tap, so the recording keeps going |
| WebKit in Playwright has no fake microphone | The check skips the audio part there with the strip's message and still checks the key field and the console |
| Each pass logs a `process.started`/`completed` pair | They carry agent `dictation`; the browser shows them only with **details**; the TUI already hides dictation's runs |
