# Plan 074 — Spike: a model helper binary for the reviewer

Spec: `spec.md` · Status: Done · Created: 2026-12-01

## Approach

- **Candidates.**
  - Laya Q8_0: the one decision-qualified model in ModelJars' catalog. It is a ModernBERT, and its own forward pass takes a matrix kernel, Java or Rust.
  - Qwen3.5-0.8B: the ~0.8B model D-035 names, on the Rust backend through ModelJars' decision runtime.
- **Helper.**
  - `Helper serve` reads System One requests from stdin and writes answers to stdout.
  - `Helper bench` runs the 16 cases in `Cases.java`.
  - Both use the same `Decider` interface.
- **Native image.**
  - Its own Maven module without polyglot.
  - Config traced with `native-image-agent` on both machines and merged.
  - Substitutions, native image only: the Rust kernel's `Arena.ofShared` backed by `Arena.ofAuto`, since Native Image won't combine shared arenas with the Vector API; and `vectors-core`'s `sysctl` process replaced by `sysctlbyname` through FFM.
- **Measures.**
  - Load time, median and p95 of the second round, RSS, and binary size.
  - AUC and right-at-0.5 on the cases, for the short proposition and the reviewer's current instructions.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | The spike is a second binary; adoption would ship it next to `jharness` and must settle that with the user | Spike only |
| II Host owns side effects | No JHarness change | Yes |
| III Untrusted | No JHarness change | Yes |
| IV No shell | The helper starts no process (the `sysctl` call is FFM in the image); JHarness starting the helper is the exception D-035 leaves to the adopting spec | Spike only |
| V Proxy | ModelJars downloads the weights itself in the spike: a recorded exception, as in P0. Adoption downloads through the proxy | Spike only |
| VI Strings | The protocol is JSON lines | Yes |
| VII Safe by default | No JHarness change; the reviewer stays off by default | Yes |
| VIII Events | No JHarness change | Yes |
| IX Native first | Built and measured natively on linux-amd64 and macos-aarch64 | Yes |
| X Tested | A spike: measured, not unit-tested; the code is thrown away | Spike only |
| XI Spec first | This spec | Yes |

## Checks

- [x] JVM and native benches on Linux and macOS
- [x] Serve mode over stdio, natively, on both
- [x] CI on all targets (the spike module isn't in the main build)

## Risks

| Risk | Response |
| --- | --- |
| The Arena substitution leaks memory | The kernel's arenas live as long as the model; freed with it by the garbage collector |
| Sixteen cases mislead | Recorded as a sample; adoption sets thresholds from a larger set |
