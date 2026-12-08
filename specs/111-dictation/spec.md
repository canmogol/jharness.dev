# Spec 111 — Dictation on the prompt

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

Ctrl+G on the prompt starts recording from the microphone; Ctrl+G again stops, and local whisper.cpp turns the speech into text, which lands in the prompt at the cursor for the user to edit and send. Esc cancels. The voice never leaves the machine and nothing is sent on its own.

Recording happens inside the `jharness` binary through Java's foreign function API, calling the operating system's own audio API: AudioQueue (AudioToolbox) on macOS and ALSA (`libasound.so.2`) on Linux. Transcription runs `whisper-cli` from `PATH` through `ProcessRunner`, in the child sandbox with no network, on a model `jharness models pull whisper-base-en` downloads.

## Roadmap items

- Dictation on the prompt: Ctrl+G records, local whisper.cpp transcribes into the prompt (D-145, spec 111)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I can speak a prompt instead of typing it, and edit it before sending | User, 2026-12-08 ("press a key/key-combination to dictate … speech-to-text"; "Let's do whisper.cpp") |
| — | My voice stays on my machine | User, 2026-12-08 (local whisper.cpp) |
| — | Nothing extra to install for recording | User, 2026-12-08 (chose "Java Sound in the binary") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Ctrl+G on the prompt starts recording; a red line above the status line (and above spec 110's waiting line) shows `● recording · 4s · Ctrl+G stops · Esc cancels`. Ctrl+G again stops, the line shows `transcribing`, and the text is inserted at the cursor. Esc while recording or transcribing cancels and keeps the prompt as it was. Nothing is sent on its own. |
| AC-02 | Recording is 16 kHz, 16-bit, mono PCM, from the default input, through AudioQueue on macOS and ALSA on Linux, with no library or file next to the binary. It stops by itself after 5 minutes. |
| AC-03 | Transcription runs `whisper-cli` found on `PATH` like other tools (not in the workspace, not writable by others), through `ProcessRunner`, with no network, on the model file and a WAV file in a private temporary folder that is deleted afterwards. |
| AC-04 | `jharness models pull whisper-base-en` downloads Whisper base.en (148 MB) at a fixed revision through the egress proxy and checks its SHA-256. |
| AC-05 | Missing pieces are said once, with the fix: no `whisper-cli` (how to install it), no model (the pull command), no input device or no permission (which). The prompt stays usable throughout (the main chat never blocks). |
| AC-06 | `dictation.started`, `dictation.completed` (seconds of audio, characters, milliseconds) and `dictation.failed` (reason) events; no audio and no text in them. |
| AC-07 | Agent code can't reach the microphone: no `api` method, nothing in the isolate. |
| AC-08 | The user guide, D-145, Q156 and the roadmap say so. |

## Out of scope

- Push-to-talk (terminals send no key releases), streaming text while speaking, other languages (the multilingual model can come later), Windows.

## Dependencies and assumptions

- The user installs whisper.cpp (`brew install whisper-cpp`; on Linux, built from source).
- Spec 110's frame thread draws the recording line; this branch is based on spec 110's.
- Real recording needs a microphone and, on macOS, the terminal's microphone permission; the development machines have neither, so the first real dictation is the user's.

## Open questions

None.
