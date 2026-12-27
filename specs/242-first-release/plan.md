# Plan 242 — What the first release on Bun still needs

Spec: `spec.md` · Status: In progress · Created: 2026-12-27

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II, IV, V, VI, VII | Unchanged | Yes |
| III | The lock is the same. The engine is still only the file beside the program, and no setting or variable names another. What it says of its version comes before any agent code runs and is taken only in a version's shape | Yes |
| VIII | Both messages are the session's existing notices, with their event | Yes |
| IX | No package. The script that fetches the texts is run by hand and isn't part of a build | Yes |
| X | Tests first: they fail for the templates, the missing texts, the missing message and the unnamed version | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The texts for Bun | `scripts/bun-licenses.py`, `third-party-licenses/bun/` |
| How to use a changed library | `third-party-licenses/bun/RELINK.md` |
| The helper's notices, the ported works | `THIRD-PARTY-NOTICES.md`, `third-party-licenses/` |
| Which Bun the texts are for | `third-party-licenses/bun/VERSION`, compared with `scripts/setup.sh` in `test/release.test.ts` |
| The missing engine | `lacksEngine` in `src/engine/engine.ts`, asked in `src/agent/sessionopen.ts` before the sandbox is |
| The version | `Kind.Ready`'s text, from `src/engine/worker/worker.ts`; read in `Worker` |

## Where each text comes from

| Text | Source |
| --- | --- |
| Bun's own LICENSE.md | github.com/oven-sh/bun, tag `bun-v1.5.0` |
| WebKit, TinyCC, BoringSSL, lol-html, lsquic, ls-qpack, Highway, rust-argon2 | The commits in Bun's `scripts/build/deps/` |
| Polyfills and what they need | npm, the versions in Bun's `src/node-fallbacks/bun.lock` |
| Rust crates | crates.io, the versions in Bun's `Cargo.lock` |
| Works that Bun ported or names without a version | The newest commit or version on the day the script first ran for that Bun; `works.txt` names it for each, and a later run takes it again |
| The model helper | JHarness, tag `v0.0.6` |
| JLine 4.7.1, java-diff-utils 4.18, jsoup 1.24.1, picocli 4.7.7 | Their repositories at the tags of those versions |

## What can go wrong

| Case | Answer |
| --- | --- |
| The next Bun links another library | The script follows the new LICENSE.md and `Cargo.lock`; the test asks for it by the version, and the difference shows what is new |
| A work has no license file | The script says so in its place, with what the package's manifest says; a work of which nothing is found stops it |
| A library that Bun's LICENSE.md and lock files don't name | Not found by the script. Notices anywhere in the source files are the second net, and a hand-kept list (`REMARKED`) names the works that only a remark mentions |
| `jharness` itself is replaced while it runs | Linux then names its old file, which is gone; the path is read at the start |
| `jharness` is a link in another folder | The folder of the real file is looked in and named, as before |
| The engine is taken away while a session runs, as by `brew upgrade`, which deletes the old version's folder | The next step says that JHarness was updated or removed while it ran, and how to go on. The session can't: macOS starts a program by its path only, and on Linux an open file of the engine would have to be handed through bubblewrap, whose options for that differ by version, or be bound from `/proc`, which the program closes to others (D-262) |
| The engine's file is there and can't run: not executable, a folder, a web page saved under its name | It is named with what is wrong, at the start |
| The program is Homebrew's | The messages say `brew reinstall jharness` in place of the installer's command |
| An update replaces both files while a session runs | The next step gets the new engine; the notice names both versions and says to start JHarness again |
| An engine that lies about its version | It is the file beside the program, which whoever wrote it controls anyway. Its text is shown only in a version's shape |

## For the owner to judge

| Question | What was done |
| --- | --- |
| LGPL section 6 lets a program that is offered for download offer the library's source "from the same place". Bun's, WebKit's and TinyCC's sources are in Bun's repositories on GitHub, not on JHarness's release page. Is naming them enough, or should a release carry source archives? | They are named, with the commits (`RELINK.md`) |
| Bun publishes no MIT text with a copyright line. Should the notice name a holder? | The notices say that there is none, and give the MIT text |
| Two packages and a crate in Bun (`postcss-media-query-parser`, `@handlebars/parser`, `selectors`) name a license without holding a text | `works.txt` says so in their place, with the license they name |
| `assets/charsets.zst` holds character tables read out of a JDK 25's decoders (`compare/host/charsets.sh`). Are such tables a part of the JDK, or facts? | No notice |
| The TypeScript follows JHarness 0.0.6's Java and the behavior of the Java libraries. Which of it is a derived work? | Those files that name a library's table, algorithm or messages are treated as derived |
| The GraalVM terms cover what Native Image puts into the model helper; GraalVM's own list of third-party works isn't in 0.0.6's notices | As in 0.0.6 |
| Works that Bun ported without naming a version have the text of the newest commit | `works.txt` names each commit |
| Bun's signal descriptions name a file of fish-shell, which is under the GPL version 2, as their source (`src/bun_core/Global.rs`). Are a few words for each signal a work? | Not listed; a question for Bun's authors |
