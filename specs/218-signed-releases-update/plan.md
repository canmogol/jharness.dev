# Plan 218 — Signed releases and `jharness update`

Spec: `spec.md` · Status: Planned (D-253) · Created: 2026-12-21

Building starts after the 0.0.4 preview ships.

## Approach

- Check the three assumptions first (Group 1), before any workflow or update code. A failed check comes back to the
  user before the work goes on.
- Build the verifier, the manifest and the swap as plain Java with no new dependency, tested on the JVM first.
- Change `release.yml` so each signing step works alone and skips or fails by the rules in the spec.
- Prove the macOS steps with the manual dry run once the user's secrets exist. Until then they are proved only to skip.
- Native checks run in CI and on the Mac for macOS-only checks. No local native builds outside them.

## Design

| Piece | Where |
| --- | --- |
| Manifest and signature | `dev.jharness.cli.update.ReleaseManifest` (parse, the fields the spec names, unknown fields refused) and `ReleaseSignature` (JDK `Signature.getInstance("Ed25519")`, key ID, the built-in keys) |
| Built-in keys | `jharness-cli/src/main/resources/dev/jharness/cli/update/release-keys.txt`: two lines, `KEYID base64-public-key`. The same lines in `install.sh` and `docs/releasing.md`; a lint check keeps the three equal |
| Test keys | Tests pass their keys to `ReleaseSignature`. The `update-test` Maven profile adds a test key resource for `scripts/update-check.sh`; `release.yml` refuses a build with that profile, and its smoke step compares `jharness update --keys` with `docs/releasing.md` |
| Fetch | `UpdateFetcher`: `HttpClients` from `jharness-net` through an `EgressProxy` started for the command, whose rules allow only `github.com` and GitHub's release asset hosts. HTTPS only; redirects checked by host; size caps and timeouts from `update.*` settings. `--offline` and `"offline": true` refuse before any connection |
| Archive | `ReleaseArchive`: `GZIPInputStream` plus a small tar reader; only regular files at `jharness-TARGET/{jharness, jharness-model-helper, LICENSE, THIRD-PARTY-NOTICES.md, third-party-licenses/…, README.md}` |
| Install target | `InstallTarget`: the running binary's real path (`/proc/self/exe` on Linux, `ProcessHandle` command resolved on macOS), the Cellar test, the writable check, the doc folder, the `PATH` note |
| Swap | `BinarySwap`: lock file, `.new` files made with `O_EXCL` and no link followed, `.previous` copies, two renames, the helper put back on a failure; `--rollback` swaps `.previous` back. Each step can be made to fail in tests |
| Command | `UpdateCommand` in `jharness-cli`, called from `Main` as `jharness update` |
| Events | `update.checked`, `update.downloaded`, `update.installed`, `update.rolled_back`, `update.refused`, written with the session log's envelope writer from `jharness-events` to `~/.jharness/update/events.jsonl` (0600) |
| macOS signing | `release.yml` `build` job, macOS row only: temporary keychain, `codesign`, `jharness.entitlements` in `scripts/`, `notarytool submit --wait`, log printed |
| Manifest signing | `release.yml` `release` job: `scripts/release-manifest.py` writes `release.json`; `openssl pkeyutl -sign -rawin` signs it; both attested |
| Secrets gate | `scripts/release-secrets.sh STEP NAME…`, called by each signing step: all set means go on, none means skip with a warning (or fail when `REQUIRE_SIGNING` is `true`), some means fail. `scripts/release-secrets-check.sh` tests it in the `lint` job |
| Environment | The `build` and `release` jobs use `environment: release`, which only `v*` tags and `master` can use |
| Dry run | `workflow_dispatch` on `release.yml` with `dry-run: true`: build, sign, notarize and sign the manifest with a stand-in version, then publish nothing and skip the tap |
| `install.sh` | Signature check with `openssl pkeyutl -verify -rawin` when `openssl` supports Ed25519 (tested by verifying a known signature), the keys inline, `--require-signature` and `JHARNESS_SIGNATURE` |
| Docs | `docs/releasing.md`, `docs/user-guide.md`, `docs/testing/threat-model.md` (new T-71, T-60, T-61, F-04), `docs/testing/release-test.md`, `docs/testing/README.md` rows |

### Rejected alternatives

| Option | Why not |
| --- | --- |
| Run the new binary's `--version` before the swap | `jharness` isn't a `ProcessRunner` tool (Article IV); the signature, the hash and `--rollback` cover it |
| Check the Apple signature in update | Needs `codesign` or the Security framework through FFM; the manifest signature already covers the archive |
| A tar library (commons-compress) | A new dependency for a reader of a few dozen lines over a format we write ourselves |
| Sign `SHA256SUMS` instead of a manifest | It has no version or channel, so a signed old file could be served as the latest |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary or runtime. Update replaces the two shipped binaries in place | Yes |
| II Host owns side effects | Host code only; the agent has no `api` for update; the user runs the command | Yes |
| III Untrusted | No isolate, policy, engine or context change; no limit removed. Hardened runtime adds only the JIT entitlement GraalJS needs, proved by T001 | Yes |
| IV No shell | Update starts no process: no `tar`, `gh`, `brew`, `codesign` or self-run. Workflow scripts are CI only | Yes |
| V Proxy | Every update request goes through an egress proxy started for the command, allowing only GitHub's release hosts; offline refuses | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Only built-in keys are trusted; nothing installs without a valid signature and matching hash; no `sudo`; the private keys never reach the binary, logs or events | Yes |
| VIII Events | Each update step emits an `update.*` event with the host envelope | Yes |
| IX Native first | No new dependency. JDK Ed25519 under Native Image on Linux and macOS is checked first (T002) | Yes, after T002 |
| X Tested | Refusals, swap failures, proxy use, key list and secrets gate tested on the JVM; end to end on native Linux and macOS; `install.sh` cases | Yes |
| XI Spec first | Every task names its criteria | Yes |

## User setup steps

The user does these once, in this order. The workflow needs nothing else.

1. **Apple certificate**, once the Developer Program membership is active:
   1. On the Mac, Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority, saved to disk.
   2. developer.apple.com → Certificates → `+` → **Developer ID Application**, upload the request, download the certificate and open it.
   3. In Keychain Access export the certificate with its private key as a `.p12`, with a strong password.
   4. `base64 -i DeveloperID.p12 | pbcopy`, and save it as the secret `MACOS_CERTIFICATE_P12`.
   5. Save the export password as the secret `MACOS_CERTIFICATE_PASSWORD`.
2. **App Store Connect API key** for notarization:
   1. App Store Connect → Users and Access → Integrations → App Store Connect API → Team Keys → `+`, role **Developer**.
   2. Download `AuthKey_KEYID.p8` (it downloads only once) and save its text as the secret `NOTARY_API_KEY_P8`.
   3. Save the key ID as the secret `NOTARY_API_KEY_ID` and the issuer ID shown above the list as `NOTARY_API_ISSUER_ID`.
3. **Release keys** (on your own machine):
   1. CI key: `openssl genpkey -algorithm ed25519 -out release-ci.pem`. Save the file's text as the secret `RELEASE_SIGNING_KEY`, then delete the file.
   2. Backup key: `openssl genpkey -algorithm ed25519 -out release-backup.pem`. Keep it offline (a password manager or an encrypted drive), never on GitHub.
   3. Give the lead both public keys, `openssl pkey -in FILE -pubout`, to build in. The public keys are not secret.
      Done 2026-12-21. The keys to build in:
      - CI key: `MCowBQYDK2VwAyEA9U3u4EikXfCe2Ryv2u7QNiFBtrrN/ylJwj8u63m3W6k=`
      - Backup key: `MCowBQYDK2VwAyEA0H4GRUctm74znPLUJJvKxwuoJUbxw9rt/7/qiTXdLn0=`

      Both are base64 SubjectPublicKeyInfo (Ed25519), the body of each `-----BEGIN PUBLIC KEY-----` block.
4. **`release` environment**: GitHub → `canmogol/jharness.dev` → Settings → Environments → New environment `release`:
   1. Deployment branches and tags: selected only, tag pattern `v*` and branch `master`.
   2. No required reviewer.
   3. Add the six secrets there, not as repository secrets: `MACOS_CERTIFICATE_P12`, `MACOS_CERTIFICATE_PASSWORD`, `NOTARY_API_KEY_P8`, `NOTARY_API_KEY_ID`, `NOTARY_API_ISSUER_ID`, `RELEASE_SIGNING_KEY`.
   4. `HOMEBREW_TAP_TOKEN` stays a repository secret, as now.
5. **After the dry run passes**: Settings → Secrets and variables → Actions → Variables → add `REQUIRE_SIGNING` = `true`.

The release key (step 3) doesn't depend on Apple, so steps 3 and 4 can be done before the membership is active.

## Checks

- [ ] T001, T002, T003 results written below before Group 2 starts
- [ ] `mvn -B -ntp -pl jharness-cli -am verify`
- [ ] `scripts/install-check.sh`, `scripts/release-secrets-check.sh`, `scripts/update-check.sh` (Linux and macOS)
- [ ] The dry run once the secrets exist
- [ ] CI green

## Assumption checks

| Task | Result |
| --- | --- |
| T001 JIT entitlement | Not yet run |
| T002 Ed25519 under Native Image | Not yet run |
| T003 Release-test doc path | Found while planning: the file is `docs/testing/release-test.md` (`docs/releasing.md` links it there); D-137 still says `docs/release-test.md`. T003 confirms it and corrects D-137's text |
