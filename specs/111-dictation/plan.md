# Plan 111 — Dictation on the prompt

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

- `Recorder`, with `MacRecorder` (AudioQueue) and `AlsaRecorder` (`libasound.so.2`), called through the foreign function API (`java.lang.foreign`). Native Image needs the downcalls and the AudioQueue upcall listed in `reachability-metadata.json`.
- `Dictation` holds the state (idle, recording, transcribing), renders its status-area line, and runs the work on a named thread, so the prompt stays live. A generation counter drops a cancelled transcription's text.
- `whisper-cli -m MODEL -f WAV -l en -nt -np -ng` through `ProcessRunner` with no grants (no network, no writable folder but the session's TMPDIR). The WAV goes in a private folder in the session's child TMPDIR and is deleted afterwards. A separate runner tags its events with the agent `dictation`, so they don't move the waiting line and aren't printed as steps.
- Ctrl+G is a JLine widget; the text goes in through another widget under JLine's lock (`callWidget`), or waits up to 10 s for the next prompt, else it's printed.
- `LocalModels.WHISPER_BASE_EN`: Hugging Face `ggerganov/whisper.cpp` at revision `5359861c`, SHA-256 from its LFS metadata. `jharness models` lists and pulls it like Laya.

## Why not Java Sound

The user chose recording inside the binary. A spike of `javax.sound.sampled` as a native image made `native-image` write `libjsound.so` next to the binary, which breaks one binary (Article I) and still needs the desktop module's native code. The foreign function API calls the system's own library directly: nothing ships beside `jharness`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency, no library next to the binary; AudioToolbox and libasound are the OS's | Yes |
| II Host owns side effects | The host records and runs whisper-cli; the isolate isn't involved | Yes |
| III Untrusted | No `api` method; agent code can't reach the microphone or the text before the user sends it | Yes |
| IV No shell | `whisper-cli` through `ProcessRunner`, typed arguments, resolved like other tools (not in the workspace, not writable by others) | Yes |
| V Proxy | The model downloads through the egress proxy; whisper-cli has no network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Nothing is sent on its own; recording only after Ctrl+G; Esc cancels | Yes |
| VIII Events | `dictation.started`, `.completed`, `.failed`; `process.*` for whisper-cli; no audio or text in them | Yes |
| IX Native first | Foreign calls registered for Native Image; checked in the native binary on Linux and macOS | Yes |
| X Tested | `DictationTest` (11), `ModelsCommandTest`; the tmux check presses Ctrl+G; native runs on both machines | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| States, whisper-cli, text | `jharness-cli/.../Dictation.java` |
| Recording | `Recorder.java`, `MacRecorder.java`, `AlsaRecorder.java`, `Wav.java` |
| Keys and insertion | `KeyWidgets.java` (`dictationKey`, `insertDictated`, Esc) |
| Status-area line | `TuiScreen.java` |
| Runner and TMPDIR | `jharness-agent/.../Session.java` (`dictationRunner`, `childTmp`) |
| Model | `jharness-net/.../LocalModels.java` |
| Events | `jharness-events/.../EventTypes.java` |
| Native Image | `jharness-cli/src/main/resources/META-INF/native-image/dev.jharness/jharness-cli/reachability-metadata.json` |

## Checks

- [x] `DictationTest`, CLI tests pass (full suite green)
- [x] Native binary on Linux: Ctrl+G with no whisper-cli, then with a stand-in whisper-cli and no sound card, says so (`no microphone: ALSA can't open the default capture device`); the prompt stays live
- [x] Native binary on macOS: AudioQueue links, the queue, buffers and callback are created, and with no input device start fails cleanly (`OSStatus -66680`). The first run found `Arena.ofShared` unsupported in Native Image without an extra option; automatic arenas are used, and recorder failures become notices, never an internal error
- [ ] A real dictation with a microphone (the user's)
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| No microphone on the development machines | Fakes in the unit tests; the native checks prove the calls link and fail cleanly; the user tries a real one |
| macOS gives silence, not an error, without permission | Silence is detected and the notice says where to allow the microphone |
| whisper-cli's output format changes | Only text lines are kept; markers like `[BLANK_AUDIO]` are dropped; tested |
| Metal in the sandbox | `-ng` runs on the CPU |
