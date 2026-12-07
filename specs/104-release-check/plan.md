# Plan 104 — Release test on clean machines

Spec: `spec.md` · Status: Draft · Created: 2026-12-07

## Approach

- **Candidate (AC-01).** After `Release scripts`, each target's CI job runs `package.sh` on the binary and model helper it just checked and uploads `candidate-TARGET` (14 days). `release-candidate.sh` uses `gh run view` to refuse an unsuccessful run, `gh run download --pattern 'candidate-*'`, then writes `SHA256SUMS`, copies `install.sh` and records the run and commit.
- **Checklist (AC-02).** `docs/release-test.md`, written for a tester who knows only the user guide. It says what clean means per machine and leaves how to the machine's owner, so no host names are in the repo.
- **Findings (AC-03).** `findings/README.md` with the template and severities. One file per candidate.
- **Release steps (AC-04).** `docs/releasing.md` step 2 gains the release test before the merge.
- **Dry run (AC-05).** A fresh agent with no context from the developer's session gets the candidate folder, `docs/release-test.md`, `docs/user-guide.md` and the changelog, and runs the checklist on the three machines through the access its operator gives it. No model key: `--replay` and the scripted checks; the findings say so. Then each finding is triaged.
- **Docs (AC-06).** D-137, Q148, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | The candidate is the CI-built binary, unchanged | Yes |
| II Host owns side effects | No runtime change | Yes |
| III Untrusted | No runtime change; the tester checks the sandbox on clean machines | Yes |
| IV No shell | No process change | Yes |
| V Proxy | No network change | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | The checklist checks that a tampered archive is refused and that the first run asks for trust | Yes |
| VIII Events | No new action | Yes |
| IX Native first | Tests the native binary on all three targets | Yes |
| X Tested | Adds a release gate; confirmed findings get regression tests | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [ ] `release-candidate.sh` against this branch's CI run
- [ ] The dry run on the three machines; findings triaged
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| The tester reports noise | Steps that reproduce, or it's a note; the developer triages every finding |
| A key leaks into a findings file | The checklist forbids it; findings are reviewed in the PR |
| Machines drift from clean | Reset before each run; the findings record each machine's OS and time |
