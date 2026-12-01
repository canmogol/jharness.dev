# Spec 074 — Spike: a model helper binary for the reviewer

Status: Done · Phase: After v0.1 · Created: 2026-12-01

## Summary

D-035 names the path for local models after v0.1: a separate native helper binary that runs ModelJars' Rust backend without Truffle, started over stdio, first for a small reviewer model (D-031). This spike builds that helper and measures it before any adoption: whether it builds and runs natively on linux-amd64 and macos-aarch64, how fast it is next to the JVM, how much memory it uses, whether it starts processes, and whether a small model judges reviewer actions well enough.

Throwaway code in `spike/model-helper/`; results in `docs/model-helper-spike.md`. Decision D-107.

## Roadmap items

- Spike a model helper binary with the Rust backend, started over stdio; first for a small reviewer model (D-035, D-031)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Use the action reviewer without a System One server | D-035 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A helper in `spike/model-helper/` answers System One `noul` questions over stdio: one request per line in, one answer per line out, a bad line answered with an error. |
| AC-02 | It builds as a native image without Truffle and runs on linux-amd64 and macos-aarch64. |
| AC-03 | For each candidate model and kernel, load time, per-decision median and p95, and resident memory are measured on the JVM and natively, on both machines. |
| AC-04 | Quality is measured on a set of reviewer cases with known answers, for each model and for two ways of asking. |
| AC-05 | Child processes and network use are recorded against constitution Articles IV and V, with what adoption must change. |
| AC-06 | Results in `docs/model-helper-spike.md`; D-107, Q116; the roadmap item ticked and the next items added. |

## Out of scope

- Any change to JHarness itself: the reviewer client, `ProcessRunner` and the downloads change under a later spec.
- Calibration of Laya's scores, and a large case set.

## Dependencies and assumptions

- D-031 (reviewer), D-035 (ModelJars no-go in-process; the helper path), spec 038 (the System One request).
- ModelJars 0.1.81 on Maven Central; model weights from Hugging Face.

## Open questions

None. The user asked for the spike with the recommended options while away, 2026-12-01.
