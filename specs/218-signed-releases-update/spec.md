# Spec 218 — Signed releases and `jharness update`

Status: Planned · Phase: Context and release (v0.1) · Created: 2026-12-21 · Decision: D-253

## Summary

Releases today carry `SHA256SUMS` and GitHub build attestations (D-095, D-214). Two v0.1 roadmap rows are still open:
macOS binaries aren't signed or notarized, and there is no `jharness update`. The v0.1 gate asks for "signed binaries
for Linux and macOS". This spec signs and notarizes the macOS binaries with a Developer ID Application certificate. It
adds one release signature that every target checks the same way: a signed release manifest. And it adds `jharness
update`, which finds, downloads, verifies and swaps in a new binary. Each signing step stays off, with a warning, until
its secrets exist, as the Homebrew tap step does today. 0.0.4 ships unsigned before this spec is built; 0.1.0 is the
first signed release and the first that `jharness update` can install.

## Roadmap items

- macOS code signing and notarization (waits for an Apple Developer account)
- `jharness update` with signature verification

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I download JHarness on a Mac, from a browser too, and it runs without a Gatekeeper warning | Roadmap, v0.1 gate |
| — | I run `jharness update` and get the newest release, checked against a key built into the JHarness I already trust, without `gh` | Roadmap |
| — | A failed or interrupted update leaves my working `jharness` in place, and I can go back one version | This spec |
| — | With Homebrew, `jharness update` tells me to use `brew upgrade` and touches nothing | This spec |
| — | A release made before the secrets exist still publishes, and says it isn't signed | The lead, 2026-12-21 |

## Design

### What "signed" means per target

| Target | What is signed | Checked by |
| --- | --- | --- |
| macos-aarch64 | `jharness` and `jharness-model-helper`: Developer ID Application signature, hardened runtime, secure timestamp; notarized by Apple | Gatekeeper at first run; `codesign --verify` by hand |
| Every target | `release.json`, a manifest that names the version and the SHA-256 of each archive, signed with the JHarness release key (Q-1) | `jharness update` with the public keys built into the binary; by hand with the command the user guide gives |
| Every target | Each file, as today: GitHub build provenance, now `release.json` and its signature too | `gh attestation verify`, `install.sh` (D-214) |

ELF binaries have no standard embedded signature that Linux checks, so the Linux binaries are signed through the
manifest. That makes the release key the one mechanism `jharness update` uses on every target. On macOS the Apple
signature comes on top; update doesn't check it, because that needs `codesign` (not a `ProcessRunner` tool) or the
Security framework.

### macOS signing and notarization (release.yml, `build` job, macos-aarch64)

| Step | What it does |
| --- | --- |
| Keychain | Imports the Developer ID Application certificate (`.p12` from a secret) into a temporary keychain that the job deletes at the end, whatever the result |
| Sign | `codesign --sign "Developer ID Application: …" --options runtime --timestamp --entitlements …` on `jharness` and `jharness-model-helper`, before the smoke check, so the smoke check runs the signed binaries |
| Entitlements | Only what the hardened runtime needs for GraalJS's compiler on Native Image (expected: `com.apple.security.cs.allow-jit`), shown by the smoke check failing without it. No other entitlement |
| Notarize | Puts both binaries in a zip (Q-7), `xcrun notarytool submit --wait` with the notary credentials (Q-8), fails the job unless the status is `Accepted`, and prints the notary log |
| Staple | A bare Mach-O binary can't hold a stapled ticket (`stapler` works on apps, disk images and installer packages). With a zip, nothing is stapled: Gatekeeper looks the ticket up online the first time a quarantined copy runs. `curl`, `install.sh` and Homebrew don't set quarantine, so they never ask; a browser download does, and needs the network once |
| Package | The tar.gz keeps the signature (it lives inside the Mach-O file). `scripts/package.sh` and `release-check.sh` are unchanged in what they check |
| PR CI | Nothing is signed on pull requests; the secrets stay in `release.yml` |
| Dry run | `release.yml` gets a manual run (`workflow_dispatch`) that builds, signs, notarizes and signs the manifest, then publishes nothing, so the secrets can be tried before a tag |

### The release manifest

| Piece | What it is |
| --- | --- |
| `release.json` | `{"name": "jharness", "version": "0.1.0", "channel": "stable", "published": "…", "files": {"jharness-linux-amd64.tar.gz": "<sha256>", …}}`, written by the `release` job from the archives it publishes |
| `release.json.sig` | An Ed25519 signature over the exact bytes of `release.json`, naming its key ID (Q-1). The CI key is the `RELEASE_SIGNING_KEY` secret of a `release` environment that only `v*` tags and `master` (for the dry run) can use (Q-5); the job writes it to a file only for the signing step and removes it |
| Trusted keys | Two public keys built into the binary as a resource (Q-6): the CI key and a backup key the user keeps offline; either signs a valid release, and a release signed with one may drop the other. No setting, environment variable or file adds a key. `jharness update --keys` prints their IDs; the release smoke check compares them with the IDs in `docs/releasing.md` |
| Test keys | Tests sign with a test key passed to the verifier. A test-only build profile can embed a test key for the native end-to-end check; release builds refuse that profile |

### `jharness update`

| Command | What it does |
| --- | --- |
| `jharness update` | Checks for a newer release on the channel (Q-3); if there is one, downloads, verifies and installs it |
| `jharness update --check` | Says whether a newer release exists; downloads only `release.json` and its signature; changes nothing |
| `jharness update --version X.Y.Z` | Installs that version, older too (a downgrade asked for by name) |
| `jharness update --rollback` | Puts back the binaries the last update replaced |
| `jharness update --keys` | Prints the trusted key IDs |

| Step | Rule |
| --- | --- |
| Find | `https://github.com/canmogol/jharness.dev/releases/latest/download/release.json` (or `releases/download/vX.Y.Z/` for `--version`), plus `.sig`. No GitHub API, so no token and no API rate limit |
| Network | The host `HttpClient` from `jharness-net`, through the egress proxy (Article V). HTTPS only; redirects only to GitHub's release asset hosts; the proxy lets these hosts through for this command only, without adding a rule to the user's files. Size caps and timeouts come from configuration. `--offline` and `"offline": true` refuse (D-033) |
| Verify the manifest | The signature must verify with a trusted key; the name must be `jharness`; the version must be the one asked for (`--version`), or newer than the running one; the channel must match. Otherwise nothing is downloaded |
| Download | The archive for the running target into a private temp file (0600, no link followed) in the install folder; its SHA-256 must match the manifest before anything is unpacked |
| Unpack | In Java (the JDK's gzip and a small tar reader in our code, no `tar` process): only regular files at the paths `package.sh` writes; links, devices, `..`, absolute names and unexpected entries refuse the archive |
| Where | The running binary's real path, links resolved. A path in a Homebrew Cellar (`…/Cellar/jharness/…`, macOS or Linux) is a Homebrew install (Q-4). A folder the user can't write: says so with the `install.sh` line and changes nothing; never `sudo` |
| Swap | Writes `.jharness.new` and `.jharness-model-helper.new` (0755) beside the old ones; keeps the old ones as `.jharness.previous` and `.jharness-model-helper.previous`; renames the helper, then `jharness`, each with one `rename(2)` in the same folder. If the second rename fails the helper is put back. A lock file stops two updates at once. One previous version is kept |
| No self-run | Update doesn't start the new binary to test it: `jharness` isn't a `ProcessRunner` tool (Article IV). The signature, the hash and `--rollback` cover a bad download |
| Docs | The license and notices go to the doc folder `install.sh` uses (`../share/doc/jharness`) when it exists; otherwise a note says where they are |
| Running sessions | Keep the old binary (the replaced file stays open) until they restart; update says so |
| PATH | As `install.sh` does, a note when another `jharness` comes first on `PATH` |

### `install.sh` (Q-10)

| Case | What it does |
| --- | --- |
| `openssl` that supports Ed25519 | Checks `release.json.sig` against the two public keys written into `install.sh`, then the archive's SHA-256 against `release.json`; installs nothing on a failure |
| No such `openssl` | Says the signature wasn't checked and gives the hand check; the checksum and attestation checks run as before (D-214) |
| `--require-signature` or `JHARNESS_SIGNATURE=require` | Refuses to install without a passing signature check |
| A release without `.sig` (0.0.4 and older) | As "no such `openssl`" unless required |

### Events

Every step writes a JSON event with the host-stamped envelope to an update log in the JHarness home (Article VIII):
`update.checked` (current, latest, channel, key ID), `update.downloaded` (file, bytes, SHA-256), `update.installed`
(from, to, path), `update.rolled_back`, `update.refused` (reason). No event carries a secret or a full URL query.

### When secrets are missing

| Secrets | Behaviour (Q-9) |
| --- | --- |
| None of a step's secrets | The step is skipped with a `::warning::` naming the missing secret and `docs/releasing.md`; the release still publishes. Once the repository variable `REQUIRE_SIGNING` is `true`, a missing secret fails the release instead |
| Some of a step's secrets | The job fails: a half-configured step is a mistake, not a choice |
| No release key (and `REQUIRE_SIGNING` not `true`) | `release.json` is published without `.sig`; `jharness update` refuses that release and points to `install.sh` |
| No Apple secrets | macOS binaries ship unsigned, as today |
| Always | The release's job summary and the notes' last line say which signatures it carries |

The release key doesn't depend on Apple: it can be added before the Developer ID account is active, so 0.1.0 can carry
the manifest signature even if notarization isn't ready.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | With the Apple secrets set, the macOS release binaries carry a Developer ID Application signature with the hardened runtime and a secure timestamp, and the entitlements file holds only what the smoke check needs. Proof: `release.yml` runs `codesign --verify --strict --verbose=2` and prints `codesign -d --entitlements -`; the smoke check (GraalJS replay, charsets, `tools check`) passes on the signed binary and fails without the entitlement |
| AC-02 | With the notary secrets set, both macOS binaries are notarized: the job fails unless `notarytool` says `Accepted`, and prints the log. Proof: the dry run's job log |
| AC-03 | On a fresh macOS user (release test, D-137), a release archive downloaded with a browser, unpacked with Archive Utility, runs `jharness --version` with no Gatekeeper prompt; `install.sh` and Homebrew installs run as before. Proof: `docs/testing/release-test.md` step and the findings file |
| AC-04 | The release publishes `release.json` naming the version, channel and each archive's SHA-256, and `release.json.sig`; both are attested. Proof: `scripts/release-check.sh` checks the manifest against the archives and the signature against a test key |
| AC-05 | `jharness update` installs a newer release signed with a trusted key: the binary and the helper are replaced, the old ones kept as `.previous`, and events `update.checked`, `update.downloaded`, `update.installed` are logged. Proof: `UpdateTest#aSignedNewerReleaseIsInstalled` |
| AC-06 | Nothing is installed, and `update.refused` names why, for: a missing or bad signature, an unknown key, a changed manifest, an archive whose SHA-256 differs, a manifest for another name or channel, an older version without `--version`, a `--version` whose manifest names another version, an archive over the size cap, a redirect to another host, plain HTTP, and an archive with a link, a device, `..`, an absolute name or an unexpected entry. Proof: `UpdateTest#refusals`, `ReleaseArchiveTest#onlyTheExpectedRegularFilesAreUnpacked` |
| AC-07 | A failure at any point of the swap (each write and rename made to fail in turn) leaves a working `jharness` and helper of one version; `--rollback` puts the previous ones back. Two updates at once: one waits or refuses. Proof: `UpdateSwapTest#aFailureAtEveryStepLeavesOneWholeVersion`, `UpdateSwapTest#rollbackPutsThePreviousBack`, `UpdateSwapTest#oneUpdateAtATime` |
| AC-08 | All update traffic goes through the egress proxy; `--offline` refuses with no connection; no new `HttpClient` or socket outside `jharness-net` (architecture test). Proof: `UpdateNetworkTest#everyRequestGoesThroughTheProxy`, `UpdateNetworkTest#offlineRefuses` |
| AC-09 | A binary whose real path is in a Homebrew Cellar, on macOS and Linux, changes nothing and says to run `brew upgrade jharness`, exit 0 (Q-4). A folder the user can't write changes nothing and gives the `install.sh` line. Proof: `UpdateTargetTest#homebrewInstallsAreLeftToBrew`, `UpdateTargetTest#anUnwritableFolderChangesNothing` |
| AC-10 | No setting, environment variable or file adds a trusted key; `jharness update --keys` prints the built-in IDs, and the release smoke check refuses a binary whose IDs differ from `docs/releasing.md`'s. Proof: `UpdateKeysTest#onlyBuiltInKeysAreTrusted`, `release.yml` smoke step |
| AC-11 | Native end to end, on linux-amd64 and macos-aarch64: a test-key build updates itself from a local release folder, then rolls back; a tampered archive is refused. Proof: `scripts/update-check.sh` in the `native jharness` CI job, with its row in `docs/testing/README.md` |
| AC-12 | Missing secrets: a release with none of a step's secrets publishes with a warning per step and says which signatures it carries; one with only some of a step's secrets fails; with `REQUIRE_SIGNING=true` a missing secret fails. Proof: `scripts/release-secrets-check.sh` run by the `lint` job against the workflow's steps with stand-in values, with its row in `docs/testing/README.md` |
| AC-13 | `install.sh` checks the release signature with an Ed25519-capable `openssl` and installs nothing on a bad signature, an unknown key or an archive the manifest doesn't match; without such an `openssl` it says so and goes on; `--require-signature` refuses then. Proof: `scripts/install-check.sh` cases for each, run by the `lint` job |
| AC-14 | Docs: `docs/releasing.md` gives the once-only steps (certificate, notary credentials, release key, key IDs) and the dry run; the user guide documents `jharness update` and the macOS signature and drops "not signed or notarized yet"; `docs/testing/threat-model.md` adds a T row for update, updates T-60 and T-61 and narrows F-04; `product/decisions.md` records the answers. `ThreatModelTest` passes |

## Out of scope

- Windows signing (Windows comes after v0.1).
- Checking the Apple signature inside `jharness update`.
- A `/update` command or an update notice inside the TUI or the browser view (Q-2: on request only).
- Delta or partial updates; more than one previous version.
- Signing the Homebrew formula or checking the attestation inside Homebrew (F-04's tap part stays open).
- Updating 0.0.4 or older: they have no `jharness update`; their users reinstall with `install.sh` or `brew upgrade`.
- Reproducible native images (D-214).

## Questions

Behaviour questions, answered by the user before the plan was written (D-253, Q264).

**Q-1. How are the release files signed for `jharness update` on every target?**

| Option | What it means |
| --- | --- |
| A | Ed25519 signature over `release.json`, with our own key; the JDK verifies it (`Signature "Ed25519"`), no new dependency; users check by hand with `openssl pkeyutl -verify` |
| B | minisign format: users check with `minisign -V`. Its default signatures prehash with BLAKE2b, which the JDK lacks, so we add a small BLAKE2b in our code |
| C | Sigstore keyless (cosign) or the GitHub attestations, verified inside the binary: no key to keep, but a Sigstore verifier in Java (TUF root, Fulcio chain, Rekor proofs), a large dependency with no Native Image record |
| D | Run `gh attestation verify` from `jharness update`: needs `gh` installed and logged in, and a constitution change to add `gh` to `ProcessRunner` |

Recommendation: A. It is one small check with the JDK alone, works offline from the manifest on, and keeps the attestations as a second, independent proof.

Answer: answered by the user, 2026-12-21: recommended (A).

**Q-2. Does JHarness check for updates by itself?**

| Option | What it means |
| --- | --- |
| A | Only on request: `jharness update` and `jharness update --check` |
| B | At most once a day at start, a one-line notice when a newer release exists; on by default, off with a setting and in offline mode |
| C | As B, but off by default |

Recommendation: A. D-033 promises no required network use and nothing sent unasked; a notice can come later.

Answer: answered by the user, 2026-12-21: recommended (A).

**Q-3. Which releases does update offer?**

| Option | What it means |
| --- | --- |
| A | Stable only: the latest release that isn't a pre-release |
| B | Stable and preview: tags such as `v0.2.0-rc.1` publish pre-releases, and `jharness update --channel preview` (or a setting) takes them |
| C | B, plus nightly builds from `master` |

Recommendation: A. There is one release line today; the manifest carries a channel field, so B can be added without a format change.

Answer: answered by the user, 2026-12-21: recommended (A).

**Q-4. What does `jharness update` do for a Homebrew install?**

| Option | What it means |
| --- | --- |
| A | Changes nothing, says "installed with Homebrew: run `brew upgrade jharness`", exits 0 |
| B | The same message, exit 1 (a script sees that nothing was updated) |
| C | Runs `brew upgrade jharness` itself: needs a constitution change to add `brew` to `ProcessRunner` |

Recommendation: A. Homebrew owns its Cellar, and no new process type is needed; `--check` still reports a newer version.

Answer: answered by the user, 2026-12-21: recommended (A).

**Q-5. Where does the private release key live?**

| Option | What it means |
| --- | --- |
| A | A repository Actions secret |
| B | A secret of a `release` environment that only `v*` tags can use |
| C | As B, with you as required reviewer: each release waits for your click in GitHub |
| D | Off GitHub: you sign `release.json` on your machine and upload the `.sig`, one manual step per release |

Recommendation: B. A pull request's or another branch's workflow can't read it, and releases stay one tag push.

Answer: answered by the user, 2026-12-21: recommended (B).

**Q-6. How are keys rotated or revoked?**

| Option | What it means |
| --- | --- |
| A | One built-in key. A new key ships in a release signed with the old one; a stolen key is replaced the same way, and anyone who already took a bad release must reinstall |
| B | Two built-in keys: the CI key (Q-5) and a backup key you keep offline. Either signs a valid release; a lost or stolen CI key is replaced by a release signed with the backup key that drops the old one |
| C | B, plus a signed revocation list fetched by each update |

Recommendation: B. It survives a leaked CI key without a reinstall for everyone, at the cost of keeping one key offline.

Answer: answered by the user, 2026-12-21: recommended (B).

**Q-7. In what form is the macOS binary notarized and shipped?**

| Option | What it means |
| --- | --- |
| A | Submitted to Apple as a zip; the release keeps the tar.gz. No stapled ticket: a browser download needs the network once at first run |
| B | Also an installer package (`.pkg`), signed with a Developer ID Installer certificate and stapled, so it works offline at first run; a second certificate and a second install path to test |
| C | Also a disk image (`.dmg`), stapled; drag-to-install doesn't suit a command-line tool |

Recommendation: A. `install.sh`, Homebrew and `jharness update` never set quarantine, so stapling only helps browser downloads made offline.

Answer: answered by the user, 2026-12-21: recommended (A).

**Q-8. Which notary credentials does the workflow use?**

| Option | What it means |
| --- | --- |
| A | An App Store Connect API key (`.p8`, key ID, issuer ID) with the Developer role |
| B | Your Apple ID with an app-specific password and the team ID |

Recommendation: A. It is a team key you can revoke alone, isn't tied to your Apple ID's password or two-factor sign-in, and is what Apple advises for CI.

Answer: answered by the user, 2026-12-21: recommended (A).

**Q-9. What does a release do when signing secrets are missing?**

| Option | What it means |
| --- | --- |
| A | Always skip with a warning, like the Homebrew tap; the release says it is unsigned |
| B | Skip with a warning until a repository variable `REQUIRE_SIGNING` is `true`; then a missing secret fails the release. You set it once signing works |
| C | Fail from 0.1.0 on: no unsigned release after 0.0.4 |

Recommendation: B. Releases keep working while the Apple account is pending, and once signing works a lost secret can't ship an unsigned release by accident.

Answer: answered by the user, 2026-12-21: recommended (B).

**Q-10. Does `install.sh` check the release signature too?**

| Option | What it means |
| --- | --- |
| A | No: `install.sh` keeps the checksum and the attestation (D-214); only `jharness update` checks the signature |
| B | Yes when it can: it checks `release.json.sig` with `openssl` when that `openssl` supports Ed25519 (the public keys written into `install.sh`), and says so when it can't. A `--require-signature` flag refuses without the check |
| C | B, and the check is required by default |

Recommendation: B. It closes the "without `gh` only the same-release checksum" part of F-04 for most Linux machines; macOS's LibreSSL may not support it, which the plan checks.

Answer: answered by the user, 2026-12-21: recommended (B).

## Dependencies and assumptions

- Spec 062 (releases, D-095), spec 104 (release test, D-137), spec 178 (attestations, D-214), spec 199 (notices in the archives).
- The Apple Developer Program membership is paid; the Developer ID Application certificate and notary credentials come once it is active. Until then AC-01 to AC-03 are proved only by the dry run once the secrets exist.
- 0.0.4 ships unsigned, from master, before this spec is built. 0.1.0 is the first release built with it.
- GraalJS on Native Image runs under the hardened runtime with the JIT entitlement; the plan proves it on the Mac before the workflow changes.
- The JDK's Ed25519 works in Native Image on Linux and macOS (Article IX); the plan checks it first.
- No new dependency, process type or network path outside the egress proxy.
