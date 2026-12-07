# Spec 104 — Release test on clean machines

Status: Draft · Phase: After v0.1 · Created: 2026-12-07

## Summary

Before a release is tagged, a separate tester installs the release candidate on clean machines and uses it as a new user would. Its findings go to `findings/vX.Y.Z.md` on a branch, never to the issue tracker.
- The tester is a separate agent session or a person. It gets the user guide, the release notes and a checklist, not the code.
- The candidate is the archives a CI run built and checked, installed with `install.sh` as users install it.
- The machines: a Linux x86-64 container, a Linux arm64 VM and a fresh standard macOS user, each clean before a run.
- The developer triages each finding; a confirmed one is fixed with a regression test that fails first.

The third of four testing specs.

## Roadmap items

- Release test on clean machines by a separate tester, with findings in a file (D-137, spec 104)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Someone who didn't write the release tries it on a machine like mine before I get it | User, 2026-12-07 (a separate session or subagent that tests every release; "Let's do the findings go to a file") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Each CI target uploads its packed archive (`candidate-TARGET`). `scripts/release-candidate.sh RUN_ID OUTDIR` refuses a run that didn't succeed, and writes the three archives, `SHA256SUMS`, `install.sh` and `CANDIDATE` (run and commit) in a release's layout. |
| AC-02 | `docs/release-test.md` is the tester's checklist: inputs, machines and what clean means, rules (no developer home, keys only in the test shell, nothing posted), per-machine steps (install, tampered archive refused, first run, scripted checks, build tools, 30 minutes of exploration), and triage. |
| AC-03 | `findings/README.md` defines a findings file: candidate, tester, model, machines, a summary table and one section per finding (severity, machine, steps, expected, actual, evidence, status). |
| AC-04 | `docs/releasing.md` puts the release test between a green CI run and the merge; a `high` finding blocks the tag. |
| AC-05 | A dry run: a separate agent, given only the inputs of AC-02, tests a candidate from this branch's CI run on the three machines and writes `findings/v0.1.0-SNAPSHOT.md`. Every finding is triaged; confirmed ones are fixed in this spec with a regression test, or recorded as `later`. |
| AC-06 | D-137, Q148 and the roadmap say so. Project files don't name the machines' hosts or the developer's tooling. |

## Out of scope

- Running the release test in CI: it needs clean machines and judgement, and costs a model's time.
- A bot account that files findings as issues; findings stay files.
- `jharness update` from one release to the next: it needs two published releases; the checklist adds it when the update command ships.

## Dependencies and assumptions

- The machines exist and are reset by their owner's tools (snapshots, a fresh user). The checklist says what clean means, not how a given host does it.
- `install.sh` already installs from a `file://` folder (`JHARNESS_DOWNLOAD_BASE`), as `release-check.sh` uses it.

## Open questions

None.
