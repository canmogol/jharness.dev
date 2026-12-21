# Tasks 218 — Signed releases and `jharness update`

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-21

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.
The user took every recommended answer (D-253). Building starts after the 0.0.4 preview ships.

## Group 1 — Assumption checks first
- [ ] T001 JIT entitlement: on macOS, sign a CI-built native `jharness` ad hoc with `--options runtime`, without and then with `com.apple.security.cs.allow-jit`; run the release smoke check (GraalJS replay, charsets, `tools check`) and `jharness-model-helper --version` on each. Record which entitlements are needed in `plan.md`; anything beyond `allow-jit` goes back to the user (AC-01)
- [ ] T002 [P] Ed25519 under Native Image: `ReleaseSignature` with the RFC 8032 test vectors and an `openssl pkeyutl -sign -rawin` signature, run on the JVM and in the native binary on linux-amd64, linux-aarch64 and macos-aarch64 (CI's `native jharness` job and the macOS run). Record the result in `plan.md` (AC-04, AC-05)
- [ ] T003 [P] Release-test doc path: confirm `docs/testing/release-test.md` is the file the release test uses; correct D-137's `docs/release-test.md` (AC-03, AC-14)

## Group 2 — Tests first
- [ ] T004 `UpdateTest#refusals` and `ReleaseArchiveTest#onlyTheExpectedRegularFilesAreUnpacked`: every refusal the spec lists, failing before the code exists (AC-06)
- [ ] T005 [P] `UpdateTest#aSignedNewerReleaseIsInstalled`, `UpdateSwapTest#aFailureAtEveryStepLeavesOneWholeVersion`, `#rollbackPutsThePreviousBack`, `#oneUpdateAtATime` (AC-05, AC-07)
- [ ] T006 [P] `UpdateNetworkTest#everyRequestGoesThroughTheProxy`, `#offlineRefuses`; `UpdateTargetTest#homebrewInstallsAreLeftToBrew`, `#anUnwritableFolderChangesNothing`; `UpdateKeysTest#onlyBuiltInKeysAreTrusted` (AC-08, AC-09, AC-10)

## Group 3 — The update command
- [ ] T007 `ReleaseManifest`, `ReleaseSignature`, `release-keys.txt` with the user's two public keys (AC-04, AC-06, AC-10)
- [ ] T008 `UpdateFetcher` through an egress proxy for the command, GitHub release hosts only, caps and timeouts from settings, offline refusal (AC-06, AC-08)
- [ ] T009 `ReleaseArchive` in Java, regular files only (AC-06)
- [ ] T010 `InstallTarget`: real path, Homebrew Cellar, writable folder, doc folder, `PATH` note (AC-09)
- [ ] T011 `BinarySwap` and `--rollback`, lock file (AC-05, AC-07)
- [ ] T012 `UpdateCommand` (`update`, `--check`, `--version`, `--rollback`, `--keys`) and the `update.*` events in `~/.jharness/update/events.jsonl` (AC-05, AC-06, AC-10)
- [ ] T013 [P] The architecture test still passes: no new `HttpClient` or socket outside `jharness-net` (AC-08)

## Group 4 — The release workflow
- [ ] T014 `scripts/release-secrets.sh` and `scripts/release-secrets-check.sh` (none skips, some fails, `REQUIRE_SIGNING=true` fails), in the `lint` job, with its `docs/testing/README.md` row (AC-12)
- [ ] T015 macOS signing in the `build` job: temporary keychain, `codesign` with `scripts/jharness.entitlements` from T001, `codesign --verify --strict --verbose=2` and `codesign -d --entitlements -` printed, before the smoke check (AC-01)
- [ ] T016 Notarization: zip, `xcrun notarytool submit --wait`, fail unless `Accepted`, log printed (AC-02)
- [ ] T017 `scripts/release-manifest.py`, signing with `RELEASE_SIGNING_KEY`, `release.json` and `.sig` attested and published; `scripts/release-check.sh` checks the manifest against the archives and a test-key signature (AC-04)
- [ ] T018 `environment: release` on the `build` and `release` jobs; the job summary and the notes' last line say which signatures the release carries (AC-12)
- [ ] T019 Smoke step: `jharness update --keys` matches `docs/releasing.md`; a build with the `update-test` profile is refused (AC-10)
- [ ] T020 `workflow_dispatch` dry run: builds, signs, notarizes and signs the manifest, publishes nothing, skips the tap (AC-01, AC-02, AC-04)

## Group 5 — `install.sh`
- [ ] T021 Signature check with an Ed25519-capable `openssl`, the keys inline, `--require-signature` and `JHARNESS_SIGNATURE`; a lint check keeps the keys equal in `install.sh`, `release-keys.txt` and `docs/releasing.md` (AC-13)
- [ ] T022 [P] `scripts/install-check.sh` cases: good, bad signature, unknown key, manifest mismatch, no capable `openssl`, required and missing (AC-13)

## Group 6 — Native end to end
- [ ] T023 `update-test` Maven profile and `scripts/update-check.sh`: a test-key build updates itself from a local release folder, rolls back, refuses a tampered archive; in the `native jharness` job on linux-amd64 and on macos-aarch64, with its `docs/testing/README.md` row (AC-11)

## Group 7 — Docs and checks
- [ ] T024 `docs/releasing.md`: the user's setup steps from `plan.md`, the key IDs, the dry run, `REQUIRE_SIGNING` (AC-14)
- [ ] T025 [P] User guide: `jharness update`, its commands and Homebrew rule, the macOS signature, the hand checks; drop "not signed or notarized yet" (AC-14)
- [ ] T026 [P] Threat model: new T-71 for update, T-60 and T-61 updated, F-04 narrowed; `docs/testing/release-test.md` gets the Gatekeeper step and the update step; `ThreatModelTest` passes (AC-03, AC-14)
- [ ] T027 `mvn -B -ntp -pl jharness-cli -am verify`; the macOS JVM run of the update tests (AC-05–AC-10)
- [ ] T028 CI green
- [ ] T029 Once the user's secrets exist: the dry run passes; then the user sets `REQUIRE_SIGNING` (AC-01, AC-02, AC-04, AC-12)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T015, T020, T029 |
| AC-02 | T016, T020, T029 |
| AC-03 | T003, T026 |
| AC-04 | T002, T007, T017, T020, T029 |
| AC-05 | T002, T005, T011, T012, T027 |
| AC-06 | T004, T007, T008, T009, T012, T027 |
| AC-07 | T005, T011, T027 |
| AC-08 | T006, T008, T013, T027 |
| AC-09 | T006, T010, T027 |
| AC-10 | T006, T007, T012, T019, T027 |
| AC-11 | T023 |
| AC-12 | T014, T018, T029 |
| AC-13 | T021, T022 |
| AC-14 | T003, T024, T025, T026 |
