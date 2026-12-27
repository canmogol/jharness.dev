# Spec 242 — What the first release on Bun still needs

Status: In progress · Phase: Bun · Created: 2026-12-27

## Summary

Two findings of the review of pull request 402, to settle before 0.0.7.

| Case | Now | After |
| --- | --- | --- |
| License texts of what is in Bun | A link to Bun's list, which itself mostly links | The texts, in each archive, with how to use a changed copy of the LGPL libraries |
| License texts of the model helper, 0.0.6's own program | A link to 0.0.6's notices | Its part of those notices, in each archive |
| Texts in `third-party-licenses/` | Three are templates (`Copyright (c) <year> <owner>`) | Each is a work's own text |
| What JHarness took over from Java libraries: JLine's width table, java-diff-utils' search, jsoup's parser, picocli's words | No notice | Each work with its notice and license |
| `jharness` without `jharness-engine` beside it | It starts itself as the engine, and each step says "the engine's process did not start" | It says once at the start what is missing, where, and how to install it |
| `jharness-engine` of another version | Nothing says so | A notice says once which versions they are |

## Roadmap items

- The first release on Bun: licenses, and an engine that is missing or of another version

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When I get the programs, I get the licenses of what is in them, without looking for them elsewhere | D-230, review of pull request 402 |
| — | When I copied only one of the two programs, JHarness tells me what to do | Review of pull request 402 |

## Design

- **Bun.** `third-party-licenses/bun/` is written by `scripts/bun-licenses.py` from Bun's source at the pinned version: Bun's LICENSE.md, the license files of each work it names, those of the packages and Rust crates that LICENSE.md leaves out, and the notices at the top of the source files of Bun and of WebKit's JavaScript engine. `RELINK.md` there is written by hand.
- **The model helper.** The parts of 0.0.6's notices that name `jharness-model-helper`, unchanged. The program is frozen, so nothing writes them anew.
- **A missing engine.** A built `jharness` looks for `jharness-engine` in its own folder, links resolved, when a session opens. Without it, the session says so by the way that a system without bubblewrap does: a notice at the start (on stderr with `-p`), the same reason in the step, and exit code 1 with `stopReason` `no_action`.
- **Another version.** The engine says its version when it is ready. One that isn't the program's gives a notice, once in a session, and the run goes on: both check every frame, and a session that an update caught halfway isn't lost.
- Nothing new chooses an engine: no setting, no variable, no option.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The archive holds every text that `THIRD-PARTY-NOTICES.md` names |
| AC-02 | No text there is a template with places to fill in, but for a license's own appendix and what a work's own file holds |
| AC-03 | Each component of the bill of materials has a notice, and each work that Bun's LICENSE.md names has its text |
| AC-04 | Another Bun in `scripts/setup.sh` fails the tests until the texts are that version's |
| AC-05 | The installer puts the texts, folders in it included, into its docs folder |
| AC-06 | A program built with a changed Bun holds that Bun, as `RELINK.md` says |
| AC-07 | `jharness` alone says once at the start that `jharness-engine` is missing in its folder, that both must lie side by side, and the install command; with `-p` on stderr, with exit code 1 |
| AC-08 | From source, JHarness starts as before |
| AC-09 | An engine of another version, or one that doesn't say its version, is named once with both versions, and the code runs |

## Out of scope

- Whether the license texts say what the law asks: `plan.md` lists what the owner has to judge.
- Source archives of Bun and WebKit on the release page.
