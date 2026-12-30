# Tasks 218 — Signed releases and `jharness update`

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-21 · Rewritten for Bun: 2026-12-30

## Before both
- [x] T001 The checks of the plan: entitlements, Ed25519, hosts (AC-01, AC-05, AC-13)
- [x] T002 `assets/release-keys.txt`, D-253 and Q264 in `product/decisions.md` (AC-10, AC-14)

## Pull request 1: signed releases
- [ ] T003 `release-secrets.sh` with its check in the `lint` job (AC-12)
- [ ] T004 Entitlements, `macos-sign.sh`; the macOS `programs` job signs copies without an identity and runs `smoke.sh` on them (AC-01)
- [ ] T005 `macos-notarize.sh` (AC-02)
- [ ] T006 `release-manifest.py`; `release-check.sh` signs with a key of its own and checks (AC-04)
- [ ] T007 `release.yml`: `sign-macos`, `sign-release`, the changed jobs, the summary, trials of other branches (AC-01, AC-02, AC-04, AC-12)
- [ ] T008 `install.sh` and the cases of `install-check.sh`; the check that the keys are the same in three places (AC-10, AC-13)
- [ ] T009 `docs/releasing.md`, the guide's install section, README, website, release test, T-60, T-61, F-04, test docs (AC-03, AC-14)

## Pull request 2: `jharness update`
- [x] T010 Keys, signature, manifest, versions: refusals first (AC-06, AC-10)
- [ ] T011 Fetching through the proxy, its hosts, redirects, offline (AC-06, AC-08)
- [x] T012 The archive's reader (AC-06)
- [ ] T013 Install folder, swap, lock, rollback, with each step made to fail (AC-05, AC-07, AC-09)
- [ ] T014 The command, its help and events (AC-05, AC-06, AC-09)
- [ ] T015 `update-check.sh` on the built program, in the `programs` job; guide, threat model row, test docs (AC-11, AC-14)

## After both
- [ ] T016 A trial on `master` with the real secrets; then the user sets `REQUIRE_SIGNING` (AC-01, AC-02, AC-04, AC-12)
