# Releasing

How a JHarness release is made (spec 062, D-095; spec 240). `version` in `package.json` is the only place the version lives; the programs, the bill of materials, the `User-Agent` and `jharness --version` take it from there.

## Once

1. Create the public repository `canmogol/homebrew-jharness` (empty, with a README if you like). Homebrew finds it as the tap `canmogol/jharness`.
2. Create a fine-grained personal access token with **Contents: read and write** on `canmogol/homebrew-jharness` only.
3. In `canmogol/jharness.dev` → Settings → Secrets and variables → Actions, add it as `HOMEBREW_TAP_TOKEN`.

Without the secret a release still publishes; the workflow warns that the tap wasn't updated.

**Signing** (spec 218, D-253) has its secrets in the environment `release`, which admits `master` and every tag that begins with `v`, on whatever commit. Each secret goes to one step of `release.yml`:

| Secret | What | Used by |
| --- | --- | --- |
| `MACOS_CERTIFICATE_P12`, `MACOS_CERTIFICATE_PASSWORD` | A Developer ID Application certificate with its key, as base64 of a `.p12`, and that file's password | `sign-macos` |
| `NOTARY_API_KEY_P8`, `NOTARY_API_KEY_ID`, `NOTARY_API_ISSUER_ID` | An App Store Connect API key: the file's text, its ID and the issuer's | `sign-macos` |
| `RELEASE_SIGNING_KEY` | The private half of the key `release` below, as PEM | `sign-release` |

Where none of a job's secrets is set, the release goes out without that signature, and the run warns and says so in its summary. Some set and some not fails the release. With the repository variable `REQUIRE_SIGNING` = `true` a missing one fails it too; it is set since 2026-12-30.

`release.yml` refuses a tag whose commit isn't on `master`. That holds back a mistake, not somebody who may push tags: a tag brings its own `release.yml` along, which could leave the check out and use the secrets. So two rule sets hold for every tag that begins with `v`, since 2026-12-31 (Settings → Rules → Rulesets):

| Rule set | What it says |
| --- | --- |
| `version tags: created by admins` | Only an admin of the repository creates one |
| `version tags: never moved or deleted` | Nobody moves or deletes one, admins included |

A tag that was pushed therefore stays, and its number is used up, also when no release comes of it ([what to do then](#when-a-tagged-release-is-held-up)).

**The container image** (spec 247) needs no secret. After the first release that pushed it, make it public, once: github.com/users/canmogol/packages/container/jharness → Package settings → Change visibility → Public. Until then nobody else can pull it. The same page should name this repository under "Manage Actions access"; the first push does that by itself.

## Each release

1. Check, by hand, on Linux and macOS:
   - the manual checks (D-086, [manual-checks.md](testing/manual-checks.md));
   - the live Claude run (D-045): the live eval job's runs cover it (D-252).
2. On a branch `release-vX.Y.Z`:
   1. Run `scripts/set-version.sh X.Y.Z`. It changes one line of `package.json`. Move `SNAPSHOT` in `containers/Dockerfile` to today, such as `20270115T000000Z`: the image then has Debian's fixes up to that moment. Take a moment before the archive's newest import: for a later one the archive gives what it has now, and something else later. Then run the whole test suite, as some tests may hold only for a `-SNAPSHOT` version.
   2. Write the release notes in `docs/releases/vX.Y.Z.md`, from `CHANGELOG.md`.
   3. Push the branch once and open the PR right away: a push alone doesn't start `ci`, and the live eval that the push starts waits at most an hour for it. Every push to `release-*` starts another paid live eval, also one that changes only Markdown. Then start the builds for the release test, of the branch's commit itself: `gh workflow run ci --ref release-vX.Y.Z` and `gh workflow run ci-macos --ref release-vX.Y.Z`. Wait for all of it to be green.
   4. Live eval (spec 214, D-252): the push to `release-vX.Y.Z` starts the live eval job on that CI run's candidate, with Sonnet 5.6 and Opus 5.6 ([evals.md](testing/evals.md#the-live-eval-job)). It must end green, or each regression it names must be fixed or explained in the release notes. A run that ends with `no verdict` clears nothing: start another (or use "Re-run all jobs").
   5. Release test (spec 104, D-137, D-252): a separate tester installs the candidate from the two runs started by hand (`scripts/release-candidate.sh`) on clean machines and writes `findings/vX.Y.Z.md`, as [release-test.md](testing/release-test.md) says, with a real model: a round with `Model: none` can't clear the tag. Triage each finding; fix the `high` ones on the branch, then test a new candidate.
   6. Merge the PR. Before tagging, put the findings file and any later change to the release notes on `master` too, in a PR from a branch whose name doesn't start with `release-`.
3. Run [a trial](#a-trial) on `master`, which signs as a release does. Its summary must name both signatures. Then the step "A browser's download" of [release-test.md](testing/release-test.md#3-on-each-machine), on a clean Mac, with the trial's files.
4. Tag the merge commit on `master` and push the tag, as an admin of the repository. It can't be moved or deleted afterwards, so the second line first checks what `release.yml` asks of the version and the notes:
   ```bash
   git checkout master && git pull
   scripts/release-version.sh vX.Y.Z    # prints X.Y.Z, or says what is wrong
   git tag -a vX.Y.Z -m "JHarness X.Y.Z"
   git push origin vX.Y.Z
   ```
5. `.github/workflows/release.yml` then:
   1. refuses the tag unless it matches `package.json`, the notes exist and its commit is on `master`;
   2. builds, tests and checks the programs on linux-amd64, linux-aarch64 and macos-aarch64, with the same jobs as CI (`build.yml`), and packs them;
   3. signs the two programs in the macOS archive with the Developer ID and has Apple notarize them; anything but `Accepted` ends the release, with the notary's log;
   4. makes `SHA256SUMS`, `release.json` and the Homebrew formula from the signed archive and the other two, and checks each archive's bill of materials against the commit and the version;
   5. signs `release.json` and checks the signature with the key in the repository;
   6. installs the files over 0.0.6 on each system, on Linux with `--require-signature`;
   7. makes the container image for both processors from the same archives, checks it in a container and in pods on k3s, and looks for known vulnerabilities (`image.yml`);
   8. attests the archives, `release.json` and its signature, the bills of materials, `SHA256SUMS`, `install.sh` and the notices for the tag;
   9. pushes the image to `ghcr.io/canmogol/jharness` as `X.Y.Z`, attests it, checks the attestation, and then gives it the names `X.Y` and `latest` when no higher version is tagged;
   10. publishes the release, which `jharness update` then finds;
   11. commits `Formula/jharness.rb` to the tap.
6. From the release after 0.0.8 on: on a machine with the version before, run `jharness update`, then `jharness --version`. Only a published release can show this.
7. Open a PR that runs `scripts/set-version.sh X.Y+1.0-SNAPSHOT`.
8. Optional, when the release changed what JHarness sends, asks or prints: record the page [JHarness message flow](https://jharness.dev/message-flow) anew ([manual-checks.md](testing/manual-checks.md#the-message-flow-of-the-website)), and run `scripts/website-figures.py` for the figures of [How JHarness is built](https://jharness.dev/how-its-built).

## A trial

`gh workflow run release --ref BRANCH -f systems=all` does steps 5.1 to 5.7 for a branch and stops: the jobs that attest, push the image, publish and update the tap run only for a pushed tag. `systems=linux` leaves out macOS, whose runners are scarce, and with it the formula. A branch other than `master` may not use the keys: its trial leaves the signatures out, says so, and goes on with the unsigned macOS archive. A trial's `release.json` has the channel `trial`, so that nothing takes it for a release. It warns when a tag of the version would be refused. The files are in the run's artifact `release-files`, the images in `image-linux-amd64` and `image-linux-aarch64` (`docker load`).

What a trial can't show: the attestations, the push of the image, the page of the release, and the push to the tap.

## When a tagged release is held up

- **Something outside failed,** such as a download or a runner: run the failed jobs again.
- **A file must change:** take the next number. The tag can't be moved, and `release.yml` takes only a tag that `package.json` and the notes match. Don't switch the rule set off to move it: the job that attests doesn't wait for the image, so files of the first commit may be attested for that tag already.
  1. On a branch whose name doesn't start with `release-`: the change, `scripts/set-version.sh` with the next number, and `git mv` of the notes to its name, with the number and the links in them.
  2. A PR to `master`, then the new tag on its merge commit. When the programs change too, not just the image, begin again at step 2 of [Each release](#each-release) instead.
  3. The old tag stays without a release. Nothing takes it for one: `install.sh` and `jharness update` ask for releases, and the image's names `X.Y` and `latest` go to the new, higher number.

When it is the image:

| What failed | What to do |
| --- | --- |
| "Known vulnerabilities": one rated high or critical has a fix | Move `SNAPSHOT` in `containers/Dockerfile` to a moment after the fix, and take the next number, as above |
| A download: the step "Debian's packages, from elsewhere", or "couldn't be fetched" in the log | Nothing was checked. Run the failed jobs again |
| "had run out by …", "is newer than …" or "isn't signed" | snapshot.debian.org gave other lists than those of `SNAPSHOT`. Don't run it again blindly: look at what it gives |
| "is there already, from another commit" | The version was pushed from another commit before. A version is never replaced: take the next number |

A job that runs again finds what it has pushed before and goes on. Between releases the nightly run looks at the newest published image and warns; the answer is a new patch release.

## Release files

| File | What |
| --- | --- |
| `jharness-linux-amd64.tar.gz`, `jharness-linux-aarch64.tar.gz`, `jharness-macos-aarch64.tar.gz` | `jharness-TARGET/{jharness, jharness-engine, sbom.cdx.json, LICENSE, THIRD-PARTY-NOTICES.md, third-party-licenses/, README.md}` |
| `sbom-TARGET.cdx.json` | Each archive's bill of materials (CycloneDX), the same as in it |
| `release.json` | The version, the channel (`stable`), the time, and each archive's SHA-256 and size |
| `release.json.sig` | The 64 bytes of an Ed25519 signature over `release.json`. A release up to 0.0.7 has neither |
| `SHA256SUMS` | `sha256sum` lines for the three archives |
| `install.sh` | The installer, the same as `scripts/install.sh` at the tag |
| `THIRD-PARTY-NOTICES.md` | The notices, the same as in the archives |

An archive holds plain files and folders below `jharness-TARGET/` and nothing else, no pax headers and no `._` files: `jharness update` refuses any other. `scripts/archive-headers.py` checks it, on the signed macOS archive too.

A field that is added to `release.json` goes after `files`: `install.sh` reads what comes before it with `sed`.

Names carry no version, so `releases/latest/download/NAME` always gives the newest release. `jharness` needs `jharness-engine` beside it, of the same version.

The license texts are in the repository, in `third-party-licenses/`, and each archive has them all. For another Bun, `python3 -I scripts/bun-licenses.py write work/licenses` writes `third-party-licenses/bun/` anew ([static-analysis.md](testing/static-analysis.md#what-the-programs-are-made-of)).

0.0.7 and earlier had a third program, `jharness-model-helper`. `scripts/install.sh` lists the SHA-256 of each one that a release had, and an update removes a file beside `jharness` only when it is one of them. The installer still places it from an archive that has it, so `JHARNESS_VERSION=0.0.7` works.

The image is no file of the release: `docker pull ghcr.io/canmogol/jharness:X.Y.Z` ([containers.md](containers.md#the-image)).

## Checking a download

```bash
sha256sum -c SHA256SUMS --ignore-missing     # macOS: shasum -a 256 -c SHA256SUMS --ignore-missing
gh attestation verify jharness-linux-amd64.tar.gz --repo canmogol/jharness.dev \
  --signer-workflow canmogol/jharness.dev/.github/workflows/release.yml --source-ref refs/tags/v0.0.7
```

The signature, with OpenSSL 3 (macOS's own `openssl` can't) and `KEY` from the table below; then the archive's SHA-256 must be the one in `release.json`:

```bash
printf '%s\n' '-----BEGIN PUBLIC KEY-----' KEY '-----END PUBLIC KEY-----' > key.pem
openssl pkeyutl -verify -rawin -pubin -inkey key.pem -in release.json -sigfile release.json.sig
```

On a Mac, for a program that was unpacked: `codesign --verify --strict --check-notarization -R=notarized jharness`, and `codesign --display --verbose=2 jharness` for who signed it.

The attestation shows that the file was built by this repository's release workflow from the tag. `install.sh` runs the same check when `gh` is installed and logged in, for the tag of the version that the archive's bill of materials names, and refuses a failing one (spec 178); `--require-attestation` also refuses a missing one. When a version is asked for, the archive must hold that one.

`jharness update` always checks the signature, with the keys built into it. `install.sh` checks it when `openssl` can, and then takes only the archive that `release.json` names. A release from the web without a signature it refuses, so one that went out without its signature could be installed only where `openssl` can't check: `REQUIRE_SIGNING` stays `true`. Two may lack it: 0.0.7, the last one without, when `JHARNESS_VERSION` names it, and a `file://` folder, such as a candidate's. `--require-signature` installs nothing without it, whatever the case. The two options can be given together.

`install.sh` puts all programs in place or none: what an update replaces is kept until everything is there, and comes back if the update breaks off. It updates 0.0.6 in place. It doesn't install 0.0.6 or earlier: those releases have an installer of their own, `https://github.com/canmogol/jharness.dev/releases/download/vX/install.sh`, run with `JHARNESS_VERSION=X`, and it says so before it fetches anything.

## The release keys

| Key | ID | Public key |
| --- | --- | --- |
| `release` | `012eebe6b64d530c` | `MCowBQYDK2VwAyEA9U3u4EikXfCe2Ryv2u7QNiFBtrrN/ylJwj8u63m3W6k=` |
| `backup` | `4ddd2abc7da22544` | `MCowBQYDK2VwAyEA0H4GRUctm74znPLUJJvKxwuoJUbxw9rt/7/qiTXdLn0=` |

- Either signs a valid release. The workflow has `release`; the private half of `backup` is kept offline and signs nothing until it is needed.
- An ID is the first 16 hex digits of the SHA-256 of the key's DER form.
- The keys are in `assets/release-keys.txt`, in `scripts/install.sh` and here; `scripts/signing-check.sh` holds the three to each other.
- **When `release` is lost or leaked,** a new key takes its place in all three, and its private half becomes the secret. What is installed knows only the old two, so the first release with the new key is signed with `backup`, by hand. A leaked key stays trusted by every JHarness that hasn't been updated since.

## Trying the scripts

`scripts/release-check.sh bin/here TARGET` packs the programs that `./build.sh` made and installs them from a `file://` folder. It also checks that a tampered checksum is refused and that the formula names the three archives, signs `release.json` with a key of its own, and refuses an archive that isn't the signed one's. On a Mac it signs a copy of the programs as for a release, without an identity, and runs `scripts/smoke.sh` on it: the hardened runtime and the entitlements are then the release's. CI runs it on every target. `scripts/update-check.sh bin/here TARGET`, on every target too, has a built program update itself to an archive that was packed, on a Mac signed, and named in a `release.json` by the scripts of a release, and go back. `scripts/install-check.sh` runs `install.sh` against a stand-in `gh` and checks each attestation outcome, each case of the signature, an update of 0.0.6 and one that breaks off. `scripts/signing-check.sh` runs the signing scripts against stand-ins for Apple's tools, with all, some and none of the secrets. The lint job runs both.
