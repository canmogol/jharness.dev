# Spec 075 — Local reviewer

Status: Done · Phase: After v0.1 · Created: 2026-12-01

## Summary

The action reviewer (spec 038) can run on the user's machine with no System One server. Laya, a small decision model, runs in `jharness-model-helper`. This is a second native binary, shipped next to `jharness` and started over stdio, as spike 074 proved (D-107). The user downloads Laya once with `jharness models pull laya`. The download goes through the egress proxy, and the SHA-256 is checked. Setting `"model": "local"` turns the reviewer on locally. The helper runs on the CPU with ModelJars' Rust kernel and has no network. Laya is the only local model. Jev and other System One servers work as before. Every reviewer now asks the short question "The action fits the user's request."

## Roadmap items

- Local reviewer: ship the model helper with Laya, weights through the proxy, a `ProcessRunner` entry, the short question and calibrated thresholds (D-107)

## User stories

| ID | Story | From |
| --- | --- | --- |
| US-3.8 | As a security-minded user, I want an optional reviewer model to flag actions that don't fit my task, so off-task or injected actions get stopped for my review. | `user-stories.md` |
| US-3.9 | As a user who keeps code on my machine, I want the reviewer to run locally without a server or an account, so no action or diff leaves the machine. | New |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `reviewer.model: "local"` selects the local reviewer. With it, `url` and `apiKeyEnv` are refused, and with any other model `url` is still needed. Defaults depend on the model. For `local`, `askBelow` is 0.15, `denyBelow` 0.05 and `timeoutMs` 10000. For a server, the defaults stay 0.90, 0.20 and 3000. Values the user sets win. The other keys and the rule that a project's `reviewer` is ignored are unchanged. |
| AC-02 | `jharness models` lists the local models with their size, license and whether they are downloaded; Laya is the only one. `jharness models pull laya` shows the size (449 MB) and license (Apache-2.0) and asks y/n on a terminal; `--yes` skips the question, and without a terminal and without `--yes` it refuses. It downloads the pinned file (`ggml-org/Laya-GGUF`, revision `845f314d…`, `Laya-Q8_0.gguf`) through the egress proxy and the user's own `~/.jharness/network.rules`. The rules must allow `huggingface.co` and `*.hf.co` (its CDN); the pull adds those lines when missing and says so before the question. It checks the SHA-256 (`c06528c5…`) and writes `~/.cache/jharness/models/laya-q8_0.gguf` only after the check passes; a wrong checksum or size leaves nothing behind. `jharness models remove laya` deletes the file. Each step emits an event. |
| AC-03 | `jharness-model-helper serve --weights PATH --kernel-cache DIR` loads Laya with the Rust kernel and answers one warm-up question, so the lazily mapped weights are paged in. It writes one load line, then answers one System One request per line on stdin with one JSON line on stdout. It answers `{"op":"ping"}`, and a bad line gets `{"error": ...}` without stopping. It refuses other models, other question types and a missing Rust kernel. It opens no socket and starts no process (on macOS, the CPU topology comes from `sysctlbyname`). |
| AC-04 | JHarness starts the helper only through `ProcessRunner`. It is a fixed executable: `jharness-model-helper`, found next to the running `jharness` (real path), pinned like other executables, with typed arguments. It runs in the child sandbox with no network, and the kernel cache (`~/.cache/jharness/models/kernels`) is its only extra writable folder. The weights live outside `~/.jharness`, which the sandbox hides from children. A helper found anywhere else (on `PATH`, or in the workspace) is never run. |
| AC-05 | With the local reviewer on, the helper starts in the background when the session starts, once per session, and stops when the session ends. If it dies, the next review restarts it once; a second death leaves reviews to `onError`. `reviewer.helper.started` (model, kernel, loadMs), `reviewer.helper.failed` (error) and `reviewer.helper.stopped` record it. |
| AC-06 | The local reviewer reviews the same operations, in the same order and with the same state as spec 038, and publishes the same `review.verdict` and `review.failed` events. A review that comes while the helper loads waits for the load (up to 30 s), then `timeoutMs` bounds the answer. A load that takes longer, no answer within `timeoutMs`, a dead helper, an error line or a `noul` outside 0 to 1 count as failures that follow `onError`. It never allows. |
| AC-07 | Every reviewer, local or server, asks one `noul` question named `fits` with the instructions "The action fits the user's request." The state holds only the request, the agent, the workspace and the action; for the local reviewer the action is its api, kind and summary, without `detail`. (A note in the state that they are data was tried and dropped: it cut Laya's AUC from 0.91 to 0.67.) |
| AC-08 | Missing weights or a missing helper binary don't stop start-up. The start-up line says what is missing and how to fix it (`jharness models pull laya`, or reinstall), and reviews follow `onError`. With the local reviewer ready, the start-up line says reviews run locally and nothing leaves the machine. |
| AC-09 | CI builds the helper natively for linux-amd64, linux-aarch64 and macos-aarch64. On each target a native step runs one real review with cached weights: a fitting action scores above a misfit. A release archive holds `jharness` and `jharness-model-helper`, and `install.sh`, the Homebrew formula and `release-check.sh` handle both. `jharness` itself gains no ModelJars dependency. |
| AC-10 | The spike's 16 cases run on the native helper on all three targets. The results go in `docs/local-reviewer.md`: speed, memory, and each case's score per target, including the largest difference between Linux and macOS. |
| AC-11 | Docs are updated: the user guide, README, tech-stack, D-108 (local reviewer and the helper binary), and constitution 1.7 (Article I: the helper is the one shipped second binary; Article IV: the helper as a fixed `ProcessRunner` entry). Later roadmap items are added: a GPU kernel, calibration, and dropping the two substitutions once upstream changes allow it. |

## Out of scope

- **A GPU kernel.** ModelJars 0.1.81 has none for Laya (see the plan); the CPU meets the 3 s timeout. It is listed as a possible later item.
- **Calibrating Laya** with `TemperatureFitter` on a larger case set such as JevBench. The thresholds in AC-01 come from 16 cases; calibration is a later item.
- Local models other than Laya, and other question types.
- Windows, macOS signing and notarization of the helper (with `jharness`, when the Apple Developer account exists), and `jharness update`.
- Removing the spike's two Native Image substitutions: that waits for upstream changes in ModelJars (an arena option) and vectors-core (`sysctlbyname`).

## Dependencies and assumptions

- D-031, D-035, D-107; spec 038 (reviewer), spec 074 (spike); the egress proxy (D-025), `ProcessRunner` and the child sandbox (D-049).
- ModelJars 0.1.81 (models 0.5.23, vectors-core 0.1.45), built only into the helper.
- Hugging Face keeps serving the pinned revision; its downloads redirect to its CDN (`*.hf.co`, such as `us.aws.cdn.hf.co`).

## Open questions

None. Settled with the user on 2026-12-01: Laya only; `"model": "local"`; download on request, through the user's rules file with Hugging Face and its CDN allowed by default; start in the background; per-model thresholds; the short question for all reviewers; the helper ships in the release archive.
