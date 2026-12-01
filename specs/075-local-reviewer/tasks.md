# Tasks 075 — Local reviewer

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `ReviewerSettings`: `model: "local"`, its key rules and per-model thresholds; `ReviewerSettingsTest` (AC-01)
- [x] T002 `LocalModels`, `ModelStore`: pinned download through the proxy and the user's rules file (adding the Hugging Face lines), SHA-256, no partial file, remove, events; `ModelStoreTest` with a fake server (AC-02)
- [x] T003 `ModelsCommand`: list, `pull` with the y/n question and `--yes`, `remove`, its event log; `ModelsCommandTest` (AC-02)
- [x] T004 `jharness-model-helper` module from the spike: `serve` only, Laya with the Rust kernel, protocol and refusals, substitutions and metadata, no network or process code; `HelperTest`, architecture test (AC-03)
- [x] T005 `Executables.modelHelper()`, sandbox grants; tests that a helper on `PATH` or in the workspace never runs (AC-04)
- [x] T006 Shared reviewer base, `ModelHelper` (background start, one restart, `reviewer.helper.*`), `LocalReviewer`; `LocalReviewerTest` with a fake helper: verdicts, timeout while loading, death, bad lines (AC-05, AC-06)
- [x] T007 The short question for every reviewer; update `SystemOneReviewerTest` (AC-07)
- [x] T008 Session wiring and start-up lines for ready, loading, no weights and no helper; `ReviewerSessionTest` (AC-05, AC-08)
- [x] T009 CI: native helper per target, cached weights, native review check; release packaging, `install.sh`, Homebrew, `release-check.sh` (AC-09)
- [x] T010 The 16 cases on the native helper on all three targets; `docs/local-reviewer.md` (AC-10)
- [x] T011 D-108, Q117, constitution 1.7, user guide, README, tech-stack, roadmap and later items; file the upstream asks (AC-11)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002, T003 |
| AC-03 | T004 |
| AC-04 | T005 |
| AC-05 | T006, T008 |
| AC-06 | T006 |
| AC-07 | T007 |
| AC-08 | T008 |
| AC-09 | T009 |
| AC-10 | T010 |
| AC-11 | T011 |
