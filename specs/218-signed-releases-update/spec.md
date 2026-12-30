# Spec 218 — Signed releases and `jharness update`

Status: Planned · Phase: Context and release (v0.1) · Created: 2026-12-21 · Rewritten for Bun: 2026-12-30 · Decision: D-253

## Summary

A release has checksums and build attestations (D-095, D-214). Two rows of the v0.1 gate are open: the macOS programs aren't signed by Apple's rules, and there is no `jharness update`. This spec signs and notarizes the macOS programs, signs each release as a whole with a key of our own, and adds `jharness update`, which finds, checks and installs a release. A signing step whose secrets are missing is left out with a warning, until `REQUIRE_SIGNING` is set.

## Roadmap items

- macOS code signing and notarization
- `jharness update` with signature verification

## User stories

| ID | Story | From |
| --- | --- | --- |
| US-1.1 | I download JHarness on a Mac with a browser, and it runs without a warning | v0.1 gate |
| — | I run `jharness update` and get the newest release, checked against a key that the JHarness I trust already holds, without `gh` | Roadmap |
| — | An update that fails or is cut off leaves a working JHarness, and I can go back one version | This spec |
| — | With Homebrew, `jharness update` tells me to use `brew upgrade` and touches nothing | D-253 |

## Design

### What is signed

| Files | How | Who checks |
| --- | --- | --- |
| `jharness`, `jharness-engine` for macOS | Developer ID Application, hardened runtime, secure timestamp, notarized | Gatekeeper, at the first run of a browser's download |
| `release.json`, which names the version and each archive's SHA-256 and size | Ed25519, with the release key | `jharness update`; `install.sh` where `openssl` can; anybody by hand |
| Every file, `release.json` and its signature too | GitHub's build attestation, as today | `install.sh` with `gh` |

Linux has no signature of its own for programs, so `release.json` is what "signed" means there.

### Entitlements

| Program | Entitlement | Why |
| --- | --- | --- |
| Both | `com.apple.security.cs.allow-jit` | Without it neither starts (measured, `plan.md`) |
| `jharness` only | `com.apple.security.device.audio-input` | Dictation records in the program itself; Apple gives a hardened program without it no sound (Q-11) |

No other. The engine, which runs the agent's code, never gets the microphone's.

### `release.json`

```json
{"name": "jharness", "version": "0.0.8", "channel": "stable", "published": "2027-01-05T10:00:00Z",
 "files": {"jharness-linux-amd64.tar.gz": {"sha256": "…", "bytes": 186451511}}}
```

| Point | Rule |
| --- | --- |
| Signature | `release.json.sig`: the 64 bytes of the Ed25519 signature over the exact bytes of `release.json` |
| Keys | `assets/release-keys.txt` holds two public keys: the one the workflow signs with, and a backup that the user keeps offline. Either signs a valid release. No setting, variable, option or file adds one. A key's ID is the first 16 hex digits of the SHA-256 of its DER form |
| Channel | `stable` for a pushed tag, `trial` for a trial. Nothing installs a trial's, but `install.sh` from a folder named in `JHARNESS_DOWNLOAD_BASE` |
| Fields that JHarness doesn't know | Passed over, so that a later release may add some |

### The workflow

| Job | What it does |
| --- | --- |
| `sign-macos`, new | On a Mac, after the build: signs both programs of the finished archive, has them notarized (one zip; anything but `Accepted` fails, and the notary's log is printed), packs them again. Its keychain is made for it and deleted at its end. It builds nothing and runs neither program |
| `files` | As today, from the signed archive; writes `release.json` too |
| `sign-release`, new | Signs `release.json` and checks the result with the key in the repository, so that a wrong secret fails |
| `install` | As today, with the signed files; on a Mac also `codesign --verify --strict` |
| `attest`, `release` | `release.json` and `release.json.sig` too |

- Only the two new jobs use the environment `release`, which admits `master` and `v*` tags. A trial of another branch leaves them out and says so.
- Neither checks out more than the scripts it runs, and neither runs what the build made.

| Secrets of a step | What happens |
| --- | --- |
| All | It signs |
| None | A warning that names them; the release goes out without this signature. With the variable `REQUIRE_SIGNING` = `true` the release fails |
| Some | The release fails |

The run's summary says which signatures the release carries.

### `jharness update`

| Command | What it does |
| --- | --- |
| `jharness update` | Installs the newest stable release, if it is newer than this one |
| `jharness update --check` | Says whether there is a newer one; downloads `release.json` and its signature only |
| `jharness update --version X.Y.Z` | Installs that one, an older one too |
| `jharness update --rollback` | Puts back what the last update replaced; no network |
| `jharness update --keys` | Prints the IDs of the keys it trusts |

Exit codes: 0 done or nothing to do, 1 it failed or was refused, 2 a wrong command line or offline.

| Step | Rule |
| --- | --- |
| Where | The folder of the running program's real path. In a Homebrew Cellar: says `brew upgrade jharness`, exit 0. Not a built `jharness`, or a folder that can't be written: says how to install instead, changes nothing. Never `sudo` |
| Network | Through an egress proxy of its own, as `jharness models pull` does. Allowed by itself: `github.com` and `release-assets.githubusercontent.com`, port 443, and nothing else, also when a redirect asks for it. A `deny` line in the user's `network.rules` holds. `--offline` and the user's `"offline": true` refuse before any connection |
| Check first | Signature by a trusted key, then name, channel, version (the one asked for, else newer than this one), then the archive's entry. Only then is the archive fetched |
| Download | To a file of its own in the install folder (0600, made new, no link followed), at most the size that `release.json` names; then its SHA-256. It is unpacked from the descriptor that was hashed |
| Unpack | A small reader of our own, no `tar`. Only regular files and folders below `jharness-TARGET/`; a link, a device, `..`, an absolute name, a name twice, or a missing program refuses the archive |
| Put in place | `jharness-engine`, then `jharness`, each by one rename in the folder. What they replace stays as `.jharness-engine.previous` and `.jharness.previous`. When a step fails, both are put back. One update at a time, by a lock that goes with the process |
| Not run | Update doesn't start the new program (Article IV) |
| Licenses | Into `share/doc/jharness` beside the folder, when it is there; a failure is a warning |
| Afterwards | Says the version, that sessions still open should be started again (`jharness --resume` goes on), how to go back, and when another `jharness` comes first on `PATH` |

- A session that is open keeps its host and starts the engine from the folder for each run. So after an update it uses the new engine from one of its next runs on (one may have been started ahead), says once that the two may not fit each other, and should be started again.
- A process killed between the two renames leaves programs of two versions. The next `jharness update`, or `--rollback`, mends it.

**Events**, in a session log of their own, as `models pull` has: `update.checked` (`current`, `latest`, `key`), `update.downloaded` (`file`, `bytes`, `sha256`), `update.installed` (`from`, `to`, `path`), `update.rolled_back` (`from`, `path`), `update.refused` (`reason`).

### `install.sh`

| Case | What it does |
| --- | --- |
| `openssl` that can check Ed25519 (3.0 or later) | Checks the signature with the two keys written into it, then the archive against `release.json`; installs nothing when either fails |
| No such `openssl`; macOS's own is none | Says that the signature wasn't checked, and goes on with the checksum and the attestation, as today |
| It could check, but the release at a web address has no signature | Installs nothing: a release after 0.0.7 always has one (since 2026-12-30, once `REQUIRE_SIGNING` was set). A download that fails for another reason than "not found" ends the install too |
| The same, and `JHARNESS_VERSION` names 0.0.7, the last release without one | Says that the release has none, and goes on. Never for the newest release, also when what comes back is 0.0.7 |
| `JHARNESS_VERSION` names 0.0.1 to 0.0.6, at a web address, whatever `openssl` there is | Fetches nothing, and names that release's own installer: this one takes no archive that doesn't say its version, and theirs don't |
| It could check, but a `file://` folder has no signature | Says so, and goes on: builds, candidates and trials of other branches have none |
| `--require-signature`, `JHARNESS_SIGNATURE=require` | Installs nothing unless the check passes |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | With the secrets, both macOS programs in the release carry the Developer ID signature with hardened runtime, timestamp and exactly the entitlements above. On every pull request the macOS job signs copies the same way without an identity, and `smoke.sh` passes on them |
| AC-02 | Both are notarized: the job fails on anything but `Accepted`. Proof: a trial on `master` |
| AC-03 | A browser's download of a release runs on a clean Mac without a warning: a step of the release test |
| AC-04 | A release has `release.json` and `release.json.sig`, both attested, and they fit the archives. `scripts/release-check.sh` proves it with a key made for the test |
| AC-05 | `jharness update` replaces both programs with those of a newer signed release, keeps the old ones, writes its events; the same or an older newest release changes nothing |
| AC-06 | Refused, with the reason in `update.refused` and nothing changed: no or a wrong signature, an unknown key, another name, channel or version than expected, no entry for this system, a wrong size or checksum, a redirect to another host or to plain HTTP, an archive with anything that "Unpack" refuses |
| AC-07 | Each write and rename made to fail in turn leaves both programs of one version that work; `--rollback` puts the previous ones back, and again forth; a second update at the same time refuses |
| AC-08 | Every request goes through the proxy; offline and a `deny` line refuse; no new owner of a socket or of `fetch` (`test/lint.test.ts`) |
| AC-09 | In a Cellar, in a folder that can't be written, and run from source, nothing changes, and the message says what to do |
| AC-10 | Only the keys of `assets/release-keys.txt` are trusted. A check in the `lint` job holds `install.sh` and `docs/releasing.md` to the same two |
| AC-11 | The built program updates itself on all three systems from a folder's server on 127.0.0.1, goes back, and refuses a changed archive. Its test keys and address come from an entry point under `test/`, which no release has |
| AC-12 | Missing secrets do what the table says: a check in the `lint` job runs the step's script with stand-ins for none, some, all, and `REQUIRE_SIGNING` |
| AC-13 | `install.sh` does what its table says, a missing signature included: cases in `scripts/install-check.sh` |
| AC-14 | Guide, `docs/releasing.md`, the release test, the website's install section, the threat model (a new row for update; T-60, T-61, F-04) and `product/decisions.md` say all this |

## Limits

- Whoever can answer for GitHub can hold back a new release: `jharness update` then says that there is none. It can't bring an older one.
- `install.sh` comes from the release itself, so its check helps against a changed archive, not against a changed `install.sh`.
- Whoever can answer for GitHub can give `install.sh` an older release as the newest when that one is signed: its signature holds. The last lines name the version that was installed.
- 0.0.7 has no signature, so a changed one that is asked for by its version is noticed by the attestation alone. So is any changed release where `openssl` can't check, as on a Mac as it comes.
- An update that is killed or fails after it began to put the programs in place leaves the version that was there, but the one before that is gone: `--rollback` then says that there is no earlier one. The same for a `--rollback` that is killed: it leaves the version it began with.
- A change that another user's update left cut off isn't undone, as only files of one's own are put back. The next update puts a whole release in place.
- After such a change, or one that was cut off in a folder without an engine, the next update may keep programs of two versions as the earlier one. They run, with a notice that they may not fit each other. If the installer then puts exactly that `jharness` back, the next update or rollback takes it for a change that was cut off and puts the kept engine beside it; that runs with the notice too, and the installer or a newer release puts it right.
- `--rollback` puts back the two programs only: the license files in `share/doc/jharness` stay those of the newer version.
- An archive that `tar` on macOS wrote with extended attributes (`._` files, pax headers) is refused, as those of 0.0.7 have none. `scripts/macos-sign.sh` leaves them out, and `scripts/archive-headers.py` looks at every archive of a release.
- Notarization isn't stapled: programs in an archive can't carry the ticket, so a browser's download needs the network at its first run.

## Out of scope

Checks for updates by itself, other channels, partial downloads, more than one version back, a `/update` command, Windows, the Homebrew formula's signature.

## Questions

Q-1 to Q-10 were answered by the user on 2026-12-21 (D-253, Q264).

**Q-11. May `jharness` carry the microphone entitlement?** The answers of 21 December allow only what the JavaScript engine needs. Since then dictation records inside `jharness`. Without the entitlement a signed JHarness would record silence. macOS still asks the user before a terminal may use the microphone. Recommendation: yes, for `jharness` alone.

Answer: yes, for `jharness` alone (the user, 2026-12-30).
