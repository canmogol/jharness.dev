# Plan 244 — The local reviewer as a mode of `jharness`

Spec: `spec.md` · Status: In progress · Created: 2026-12-27

## Constitution check

Against version 2.2, which D-311 decided and this spec writes down.

| Article | Answer | Pass |
| --- | --- | --- |
| I | One program fewer. The model's process is `jharness` itself in a mode of its own, a child process as the proxy's bridge is | Yes |
| II | No side effect: the mode reads its input and the weights and writes answers | Yes |
| III | The engine is unchanged. No agent code comes near the mode; what the agent wrote reaches it only as text in a request | Yes |
| IV | It starts only through `ProcessRunner`, with typed arguments, from the running program's own file, never from inside the workspace | Yes |
| V | No connection. The sandbox has no network, and a test keeps network and process calls out of `src/reviewer` | Yes |
| VI | Unchanged | Yes |
| VII | The reviewer still only tightens; the thresholds and `onError` are the same | Yes |
| VIII | The events are the same; `reviewer.helper.started` names the new kernel | Yes |
| IX | No package. The module is C, built by a Zig pinned by checksum during development, and its bytes are checked in and compared in CI. It is fixed code inside the program, not text turned into code | Yes |
| X | Tests for the sandbox's grants, the refusals and damaged weights; the attacks on children run as before | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The mode's name and arguments, for both sides | `src/reviewer/mode.ts` |
| The protocol | `src/reviewer/serve.ts` |
| The weights file: header, tensors, checks | `src/reviewer/gguf.ts`, `src/reviewer/weights.ts` |
| Text to token ids; the question's layout | `src/reviewer/tokenizer.ts`, `src/reviewer/prompt.ts` |
| Where everything lies in the threads' shared memory | `src/reviewer/plan.ts` |
| One thread's part of a forward pass | `src/reviewer/forward.ts` |
| The threads: start, one job at a time, failures | `src/reviewer/crew.ts`, `src/reviewer/worker.ts` (a second entry of the build) |
| The model as the protocol sees it | `src/reviewer/laya.ts` |
| The module | `src/reviewer/kernel.c`, `kernel.wasm`, `kernel.ts`; `scripts/kernel-check.sh`, `scripts/zig.sha256` |
| Which file JHarness starts, and with what grants | `src/process/executables.ts`, `src/process/modelhelper.ts` |

`src/reviewer` imports only `src/events`. The main program imports only `mode.ts` of it; the rest is loaded when the mode runs.

### Threads

- As many Workers as the machine has processors, at most 16. The main thread computes nothing long, so it sees the end of a Worker and of its input at any time.
- A forward pass is a row of phases. The threads take small pieces of each phase, and the last one to finish opens the next phase.
- A thread that fails sets a mark in the shared memory and wakes the others, which all leave. A Worker that ends does the same through the main thread.

### Equal scores

What must be copied to get the Java helper's scores was found in the study before D-311: ggml's rounding of the activations to 8 bits, ModelJars' order of additions, and a multiply-add that rounds once. The last is done in doubles, which WebAssembly defines to the bit; its "relaxed" instructions, which may differ by processor, aren't used. So every system should give the same bits, but for the sines and cosines, which come from each system's library and are rounded to single precision after.

### Which instructions

The module uses WebAssembly's 128-bit SIMD, atomics and bulk memory. Bun's engine runs them on every ARM64 processor and on x86-64 with AVX. The Bun that `jharness` is built with needs AVX2 anyway, so a processor without them can't start `jharness` at all; should the engine refuse the module all the same, the load line says so and every review asks the user.

## What can go wrong

| Case | Answer |
| --- | --- |
| Another Bun computes something else, or slower | The stored cases run in each build, all of them nightly |
| The weights are changed after their checksum was checked at the download | As before: the size is checked at the start, the header and all sizes when it loads. Changed numbers inside give other scores, and whoever can write there is the user |
| Zig's download is gone or changed | The checksum stops the check in CI; the checked-in module still builds JHarness |
| A machine with many processors | 16 threads at most, so the memory stays bounded |
| `jharness` is replaced while a session runs | Its file is pinned when the session starts, and a changed one isn't started; the message says to start JHarness again |
| An older `install.sh` updates to this version | It leaves the old helper where it is, which does nothing |

## Measured

2026-12-27, on the Linux server (x86-64 with AVX2, 8 vCPUs, shared with other work).

| | The Java helper | `jharness __reviewer` |
| --- | --- | --- |
| The 184 stored cases | the yardstick | largest difference 0, no other decision |
| Review, median and p95, 12 cases twice in turns | 2,192 ms, 2,572 ms | 575 ms, 723 ms |
| Load, with a warm-up answer | 1.8 to 1.9 s | 0.7 s |
| Resident | 493 MB | 105 MB |
| Request text that fits 3 s, by the calibration in the sandbox | 200 characters, the floor | 913 to 987 |

All 184 cases in a row take two minutes there, median 614 ms, p95 844 ms. Over 160 of them the memory went up and down between 98 and 120 MB. A request of about 1,070 tokens takes 11.7 s and 143 MB, one of about 2,000 takes 24 s and 165 MB.

## Whose work it follows

| Work | What | Notice |
| --- | --- | --- |
| ModelJars 0.5.24 (Apache-2.0) | The order of the computation, the question's layout, the tokenizer's rules | `THIRD-PARTY-NOTICES.md`. Its NOTICE files name works of which nothing is taken |
| ggml (MIT) | Q8_0 and its rounding | The same, with its license text |
| Laya (Apache-2.0) | The words of the two options, from the template in the weights file | The same |
| Clang's header with the SIMD functions (Apache-2.0 with the LLVM exception) | Compiled into `kernel.wasm` | None: the exception asks for none in compiled code |

## Spec 242

It adds the license texts of the Java helper, which this spec removes again, and tests that hold the notices and the bill of materials together. Its branch was merged into this one while its pull request was open, so that this spec's notices are written and tested on its structure. A later change there is merged from `master` as usual.
