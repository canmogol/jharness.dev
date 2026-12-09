# Tasks 120 — Web companion: approvals from any paired device, and phone access on the LAN with TLS

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-09

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

Nothing below starts until the user answers the spec's open questions and accepts D-154.

## Group 0 — Spikes (code under `spike/`, thrown away)
- [ ] T001 Native spike: `HttpsServer` with TLS 1.3, a PKCS12 key store, P-256 key generation and a DER-built certificate, handshake from `curl` and a browser, in the native binary on Linux and macOS; request-time and idle limits (AC-07, AC-12, AC-24)
- [ ] T002 [P] Device spike: install a name-constrained CA on iOS and Android, open a leaf for a LAN address, and check that a leaf outside the constraints is refused (AC-10, AC-27)

## Group 1 — Answering once
- [ ] T003 Regression test first: the terminal's answer wins after the browser was told "Answered."; fails before the fix (AC-02)
- [ ] T004 `TerminalPrompter.claim(id, by, answer)`; the terminal read, the control link and held subagent questions all claim; the losing side is told (AC-01, AC-02, AC-04)
- [ ] T005 `permission.decided` `by`; `LogFormat` and `jharness log` show it (AC-03)

## Group 2 — Gate and roles
- [ ] T006 `RequestGate` and `Role` out of `SessionViewer`, with no behaviour change on loopback; the existing viewer tests pass unchanged (AC-21, AC-23)
- [ ] T007 The role table: device actions allowed and refused, `always` and `auto` refused, refused before `Control` runs (AC-19, AC-20, AC-21)

## Group 3 — Certificates
- [ ] T008 [P] `Der` and `CertMaker`: CA with name constraints, leaf with SAN and EKU; parse-back tests with `CertificateFactory` and a `PKIXCertPathValidator` check that a leaf outside the constraints fails (AC-10, AC-11, AC-12)
- [ ] T009 [P] `CertStore`: folder and file modes, refusal of readable files, leaf renewal, `reset-ca`; the file policy refuses `~/.jharness/web/` to the agent (AC-10, AC-11, AC-13)

## Group 4 — Listener and devices
- [ ] T010 `LanListener`: address choice and refusals, TLS 1.3 only, limits, idle stop, `/ca.crt` (AC-05, AC-06, AC-07, AC-08, AC-13, AC-24)
- [ ] T011 `DeviceRegistry`: pairing code, device secrets as hashes, `__Host-` cookie, address binding, revocation closing streams, 8 devices (AC-14, AC-15, AC-16, AC-17)
- [ ] T012 `Host`, `Origin`, JSON and token checks on the LAN listener; per-address blocking and the pairing rate (AC-18, AC-22, AC-23)

## Group 5 — TUI and page
- [ ] T013 `/remote` and its subcommands, off the reader thread; `remote` status item; notes above the prompt (AC-05, AC-09, AC-13, AC-17)
- [ ] T014 `WebSettings`: `web.lan.address`, `port`, `idleMinutes`, user settings only; a project setting is ignored with a note (AC-05, AC-06, AC-08)
- [ ] T015 `app.js`: role-aware controls, `409` winners shown, remote status in the header; the HTML-sink test still passes (AC-02, AC-09, AC-20)

## Group 6 — Events and tests
- [ ] T016 Events `web.lan`, `web.control` `device`, `pair`, `revoke`, `blocked`; a test that no code, token, cookie or key reaches the log (AC-25)
- [ ] T017 `RemoteSecurityTest`: every threat in the spec's model as a test on the JVM (AC-01, AC-02, AC-05 to AC-08, AC-10, AC-14 to AC-24, AC-26)
- [ ] T018 Native remote check in CI on every target: handshake, pairing, a refused `always`, a refused foreign `Origin` (AC-26)
- [ ] T019 Architecture test: `HttpsServer.create` and `SSLServerSocket`, allowed only in the viewer's listener files (AC-26)

## Group 7 — Manual checks
- [ ] T020 iOS Safari, Android Chrome and a desktop browser on another machine: install the CA, pair, answer, revoke; `viewer-check.mjs`; results in `docs/manual-checks.md` (AC-27)

## Group 8 — Docs
- [ ] T021 D-154 accepted, Article V amended, roadmap row, tech stack (web viewer section), README, Q165 (AC-28)

## Group 9 — Check
- [ ] T022 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T004, T017 |
| AC-02 | T003, T004, T015, T017 |
| AC-03 | T005 |
| AC-04 | T004 |
| AC-05 | T010, T013, T014, T017 |
| AC-06 | T010, T014, T017 |
| AC-07 | T001, T010, T017 |
| AC-08 | T010, T014, T017 |
| AC-09 | T013, T015 |
| AC-10 | T002, T008, T009, T017 |
| AC-11 | T008, T009 |
| AC-12 | T001, T008 |
| AC-13 | T009, T010, T013 |
| AC-14 | T011, T017 |
| AC-15 | T011, T017 |
| AC-16 | T011, T017 |
| AC-17 | T011, T013, T017 |
| AC-18 | T012, T017 |
| AC-19 | T007, T017 |
| AC-20 | T007, T015, T017 |
| AC-21 | T006, T007, T017 |
| AC-22 | T012, T017 |
| AC-23 | T006, T012, T017 |
| AC-24 | T001, T010, T017 |
| AC-25 | T016 |
| AC-26 | T017, T018, T019 |
| AC-27 | T002, T020 |
| AC-28 | T021 |
