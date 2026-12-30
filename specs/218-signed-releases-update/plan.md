# Plan 218 — Signed releases and `jharness update`

Spec: `spec.md` · Status: Planned (D-253) · Created: 2026-12-21 · Rewritten for Bun: 2026-12-30

## Two pull requests

| | Holds | Branch |
| --- | --- | --- |
| 1 | Signing, `release.json`, the workflow, `install.sh` | `218-signed-releases` |
| 2 | `jharness update` | `218-jharness-update` |

They share `assets/release-keys.txt` and the form of `release.json`, both settled here. After both: a trial on `master` with the real secrets (T016).

## Checked first (2026-12-30)

| Question | Result |
| --- | --- |
| Which entitlements do Bun programs need under the hardened runtime? macOS 27.2.1, signed without an identity | None: neither starts (`bun:ffi requires the JIT`), and the reviewer's WebAssembly doesn't load. `allow-jit` alone: smoke, a loop of 300 million steps in agent code (0.7 s), start-up (0.02 s) and the local reviewer pass |
| Does dictation need `audio-input`? | Not decided by a test: over SSH macOS refuses the microphone to every variant. Apple's documentation asks for it. To be heard once on a Mac with a signed build, in the release test |
| Can Bun check what `openssl pkeyutl -sign -rawin` signed? | Yes, as source and built: `createPublicKey` and `verify(null, …)`, 0.3 ms; a cut signature gives `false` |
| Can macOS's own `openssl` (LibreSSL 3.3.6)? | No: "unable to load Public Key" |
| Which hosts does a download use? | `github.com`, twice, then `release-assets.githubusercontent.com` |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I | No new program or process | Yes |
| II | Host code, started by the user's command; agent code has no `api` for it | Yes |
| III | The engine's lock and limits stay. Its signature allows the JIT that it has today, and no microphone | Yes |
| IV | Update starts no process: no `tar`, `gh`, `brew`, `codesign`, nor the new program | Yes |
| V | Through an egress proxy with two hosts; offline refuses | Yes |
| VI | Nothing crosses to the engine | Yes |
| VII | Only built-in keys count; nothing is installed unchecked. The private key exists in one job, which runs nothing that was built | Yes |
| VIII | An event for each step | Yes |
| IX | No package: `node:crypto`, Bun's gzip, a tar reader of ours | Yes |
| X | Refusals, failed swaps, the proxy and the keys are tested, on the built program too | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The keys | `assets/release-keys.txt`: a line each, the name, a space, base64 of the DER form |
| Entitlements | `scripts/macos/jharness.entitlements`, `scripts/macos/jharness-engine.entitlements` |
| Signing | `scripts/macos-sign.sh ARCHIVE IDENTITY OUTDIR`: unpacks, signs with `--options runtime --timestamp` and the identifiers `dev.jharness.jharness` and `dev.jharness.jharness-engine`, verifies, packs. Identity `-` signs without one and without a timestamp, for pull requests |
| Notarization | `scripts/macos-notarize.sh ARCHIVE`: a zip, `notarytool submit --wait` with a time limit, the log |
| Secrets | `scripts/release-secrets.sh STEP NAME…`: says `sign=true` or `false`, or fails |
| Manifest | `scripts/release-manifest.py write VERSION CHANNEL FOLDER`, and `check` |
| Checking a release | `src/net/release.ts`: keys, signature, manifest, versions |
| Fetching | `src/net/releasefetch.ts`; what it shares with `modelstore.ts` (redirects, time limits, the size) is in `src/net/download.ts` |
| Reading an archive | `src/net/releasearchive.ts`: streams, so that 300 MB are never in memory at once |
| Install folder, swap, lock | `src/cli/updatefolder.ts`. What was cut off shows on the disk alone: `.jharness.previous` is the same file as `jharness` only between the first change and the last rename |
| The command | `src/cli/updatecommand.ts`, in `options.ts`, `assets/help-update.txt` and `program.ts`; the log and the proxy that it shares with `modelscommand.ts` are in `src/cli/ownlog.ts`; the license files in `src/cli/updatelicenses.ts` |
| Built program's check | `test/support/updatemain.ts` calls `run()` with test keys and a base address; `scripts/update-check.sh` builds it and runs it in the `programs` job |

## What could go wrong or be attacked

| Attack or fault | Answer |
| --- | --- |
| A signed older release is given as the newest | Without `--version` only a newer one is installed |
| A signed release of another version is given for `--version X` | The manifest must name X |
| A trial's manifest, signed with the real key, is given as a release | Its channel is `trial` |
| `release.json` is read one way for the signature and another for the content | The bytes that were checked are the bytes that are parsed; a name twice in the JSON is refused |
| The archive is changed between hashing and unpacking | One descriptor for both |
| The archive names files outside, or is a bomb | Only expected names; sizes are counted while unpacking, with a limit from the entry's own header and one for the whole |
| `.jharness.new` or `.previous` is planted as a link in a folder others can write | Files are made new and never followed; a `.previous` that isn't a regular file of the user is refused at `--rollback` |
| A pull request or another branch asks for the secrets | The environment admits `master` and any tag that begins with `v`, on whatever commit, and nothing else |
| A tag on a commit that was never merged is signed and published | `release.yml` ends before it builds anything unless `master` has the commit |
| Somebody who may push a tag pushes one whose own workflow leaves that check out and uses the secrets | Nothing here stops it: the tag brings its workflow along. Today the owner's account alone may push. A rule for `v*` tags is recommended before anybody else may (`docs/releasing.md`) |
| The workflow writes `stable` into a trial's manifest | `release-sign.sh` signs that channel for a pushed version tag alone |
| A test's build changes what a later job signs | Signing starts from the artifact of the `programs` job, as publishing does today |
| A secret reaches the log or an artifact | It is given in the environment of one step, piped, never printed; no `set -x` |
| The keychain stays on the machine | Deleted in a step that always runs |

## Rejected

| Option | Why not |
| --- | --- |
| Signing in `build.yml` | Pull requests run it, and it runs tests: the secrets would lie beside code that they shouldn't |
| A key's ID in the signature file | With two keys both are tried; a plain signature is checked with one `openssl` line |
| Refusing unknown fields in `release.json` | An older JHarness could then not update to a release that adds one |
| A build option that puts in test keys | Then a release could be built with it. An entry point under `test/` can't be shipped by mistake |
| `gh attestation verify` in update | Needs `gh`, logged in, and a change of Article IV |

## The user's part

Done on 2026-12-21: the certificate, the App Store Connect key, the two release keys, the environment `release` with six secrets. Left: `REQUIRE_SIGNING` = `true` after the trial of T016.
