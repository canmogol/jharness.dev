# Releasing

How a JHarness release is made (spec 062, D-095). `jharness.version` in the root `pom.xml` is the only place
the version lives; the binary, its SBOM, the `User-Agent` and `jharness --version` read it from there. The modules' own
Maven version is always `internal-SNAPSHOT` ([why](testing/static-analysis.md#the-release-version-and-the-pins)).

## Once

1. Create the public repository `canmogol/homebrew-jharness` (empty, with a README if you like). Homebrew finds it as the tap `canmogol/jharness`.
2. Create a fine-grained personal access token with **Contents: read and write** on `canmogol/homebrew-jharness` only.
3. In `canmogol/jharness.dev` → Settings → Secrets and variables → Actions, add it as `HOMEBREW_TAP_TOKEN`.

Without the secret a release still publishes; the workflow warns that the tap wasn't updated.

## Each release

1. Check, by hand, on Linux and macOS:
   - the manual checks (D-086, [manual-checks.md](testing/manual-checks.md));
   - the live Claude run (D-045): the live eval job's runs cover it (D-252).
2. On a branch `release-vX.Y.Z`:
   1. Run `scripts/set-version.sh X.Y.Z`. It changes one line of the root `pom.xml`.
   2. Write the release notes in `docs/releases/vX.Y.Z.md`, from `CHANGELOG.md`.
   3. Push the branch once and open the PR right away: a push alone doesn't start `ci`, and the live eval that the push starts waits at most an hour for it. Every push to `release-*` starts another paid live eval, also one that changes only Markdown. Then start the fully optimized builds for the release test, since pull requests build with `-Ob` (D-143): `gh workflow run ci --ref release-vX.Y.Z` and `gh workflow run ci-macos --ref release-vX.Y.Z`. Wait for all of it to be green.
   4. Live eval (spec 214, D-252): the push to `release-vX.Y.Z` starts the live eval job on that CI run's candidate, with Sonnet 5.6 and Opus 5.6 ([evals.md](testing/evals.md#the-live-eval-job)). It must end green, or each regression it names must be fixed or explained in the release notes. A run that ends with `no verdict` clears nothing: start another (or use "Re-run all jobs").
   5. Release test (spec 104, D-137, D-252): a separate tester installs the candidate from the two runs started by hand on clean machines and writes `findings/vX.Y.Z.md`, as [release-test.md](testing/release-test.md) says, with a real model: a round with `Model: none` can't clear the tag. Triage each finding; fix the `high` ones on the branch, then test a new candidate.
   6. Merge the PR. Before tagging, put the findings file and any later change to the release notes on `master` too, in a PR from a branch whose name doesn't start with `release-`.
3. Tag the merge commit on `master` and push the tag:
   ```bash
   git checkout master && git pull
   git tag -a vX.Y.Z -m "JHarness X.Y.Z"
   git push origin vX.Y.Z
   ```
4. `.github/workflows/release.yml` then:
   1. refuses the tag unless it matches the pom and the notes exist;
   2. builds the native binary on linux-amd64, linux-aarch64 and macos-aarch64, checks that the SBOM in each names the version, and smoke-checks each;
   3. publishes the release with the archives, `SHA256SUMS`, `install.sh` and build attestations;
   4. commits `Formula/jharness.rb` to the tap.
5. Open a PR that runs `scripts/set-version.sh X.Y+1.0-SNAPSHOT`.

## Release files

| File | What |
| --- | --- |
| `jharness-linux-amd64.tar.gz`, `jharness-linux-aarch64.tar.gz`, `jharness-macos-aarch64.tar.gz` | `jharness-TARGET/{jharness, jharness-model-helper, LICENSE, THIRD-PARTY-NOTICES.md, third-party-licenses/, README.md}` |
| `SHA256SUMS` | `sha256sum` lines for the three archives |
| `install.sh` | The installer, the same as `scripts/install.sh` at the tag |

Names carry no version, so `releases/latest/download/NAME` always gives the newest release.

## Checking a download

```bash
sha256sum -c SHA256SUMS --ignore-missing     # macOS: shasum -a 256 -c SHA256SUMS --ignore-missing
gh attestation verify jharness-linux-amd64.tar.gz --repo canmogol/jharness.dev \
  --signer-workflow canmogol/jharness.dev/.github/workflows/release.yml --source-ref refs/tags/v0.1.0
```

The attestation shows that the file was built by this repository's release workflow from the tag. `install.sh` runs the same check when `gh` is installed and logged in, and refuses a failing one (spec 178); `--require-attestation` also refuses a missing one. Signing keys for `jharness update` come with that roadmap item.

## Trying the scripts

`scripts/release-check.sh BIN TARGET` packs a local binary and installs it from a `file://` folder. It also checks that a tampered checksum is refused and that the formula names the three archives. CI runs it on every target. `scripts/install-check.sh` runs `install.sh` against a stand-in `gh` and checks each attestation outcome; the lint job runs it.
