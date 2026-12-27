# Releasing

How a JHarness release is made (spec 062, D-095; spec 240). `version` in `package.json` is the only place the version lives; the programs, the bill of materials, the `User-Agent` and `jharness --version` take it from there.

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
   1. Run `scripts/set-version.sh X.Y.Z`. It changes one line of `package.json`.
   2. Write the release notes in `docs/releases/vX.Y.Z.md`, from `CHANGELOG.md`.
   3. Push the branch once and open the PR right away: a push alone doesn't start `ci`, and the live eval that the push starts waits at most an hour for it. Every push to `release-*` starts another paid live eval, also one that changes only Markdown. Then start the builds for the release test, of the branch's commit itself: `gh workflow run ci --ref release-vX.Y.Z` and `gh workflow run ci-macos --ref release-vX.Y.Z`. Wait for all of it to be green.
   4. Live eval (spec 214, D-252): the push to `release-vX.Y.Z` starts the live eval job on that CI run's candidate, with Sonnet 5.6 and Opus 5.6 ([evals.md](testing/evals.md#the-live-eval-job)). It must end green, or each regression it names must be fixed or explained in the release notes. A run that ends with `no verdict` clears nothing: start another (or use "Re-run all jobs").
   5. Release test (spec 104, D-137, D-252): a separate tester installs the candidate from the two runs started by hand (`scripts/release-candidate.sh`) on clean machines and writes `findings/vX.Y.Z.md`, as [release-test.md](testing/release-test.md) says, with a real model: a round with `Model: none` can't clear the tag. Triage each finding; fix the `high` ones on the branch, then test a new candidate.
   6. Merge the PR. Before tagging, put the findings file and any later change to the release notes on `master` too, in a PR from a branch whose name doesn't start with `release-`.
3. Run [a trial](#a-trial) on `master`.
4. Tag the merge commit on `master` and push the tag:
   ```bash
   git checkout master && git pull
   git tag -a vX.Y.Z -m "JHarness X.Y.Z"
   git push origin vX.Y.Z
   ```
5. `.github/workflows/release.yml` then:
   1. refuses the tag unless it matches `package.json` and the notes exist;
   2. builds, tests and checks the programs on linux-amd64, linux-aarch64 and macos-aarch64, with the same jobs as CI (`build.yml`), and packs them;
   3. makes `SHA256SUMS` and the Homebrew formula, checks each archive's bill of materials against the commit and the version, and installs the files over 0.0.6 on each system;
   4. attests the archives, the bills of materials, `SHA256SUMS` and `install.sh` for the tag, and publishes the release;
   5. commits `Formula/jharness.rb` to the tap.
6. Open a PR that runs `scripts/set-version.sh X.Y+1.0-SNAPSHOT`.

## A trial

`gh workflow run release --ref BRANCH -f systems=all` does steps 5.1 to 5.3 for a branch and stops: the jobs that attest, publish and update the tap run only for a pushed tag. `systems=linux` leaves out macOS, whose runners are scarce, and with it the formula. It warns when a tag of the version would be refused. The files are in the run's artifact `release-files`.

What a trial can't show: the attestation, the page of the release, and the push to the tap.

## Release files

| File | What |
| --- | --- |
| `jharness-linux-amd64.tar.gz`, `jharness-linux-aarch64.tar.gz`, `jharness-macos-aarch64.tar.gz` | `jharness-TARGET/{jharness, jharness-engine, jharness-model-helper, sbom.cdx.json, LICENSE, THIRD-PARTY-NOTICES.md, third-party-licenses/, README.md}` |
| `sbom-TARGET.cdx.json` | Each archive's bill of materials (CycloneDX), the same as in it |
| `SHA256SUMS` | `sha256sum` lines for the three archives |
| `install.sh` | The installer, the same as `scripts/install.sh` at the tag |
| `THIRD-PARTY-NOTICES.md` | The notices, the same as in the archives |

Names carry no version, so `releases/latest/download/NAME` always gives the newest release. `jharness` needs `jharness-engine` beside it, of the same version.

The license texts are in the repository, in `third-party-licenses/`, and each archive has them all. For another Bun, `python3 -I scripts/bun-licenses.py write work/licenses` writes `third-party-licenses/bun/` anew ([static-analysis.md](testing/static-analysis.md#what-the-programs-are-made-of)).

`jharness-model-helper`, which the local reviewer needs, is JHarness 0.0.6's own program, the last Java version's, unchanged: `scripts/model-helper.sh` takes it from that release's archive, by the checksum in `scripts/model-helper.sha256`.

## Checking a download

```bash
sha256sum -c SHA256SUMS --ignore-missing     # macOS: shasum -a 256 -c SHA256SUMS --ignore-missing
gh attestation verify jharness-linux-amd64.tar.gz --repo canmogol/jharness.dev \
  --signer-workflow canmogol/jharness.dev/.github/workflows/release.yml --source-ref refs/tags/v0.0.7
```

The attestation shows that the file was built by this repository's release workflow from the tag. `install.sh` runs the same check when `gh` is installed and logged in, for the tag of the version that the archive's bill of materials names, and refuses a failing one (spec 178); `--require-attestation` also refuses a missing one. When a version is asked for, the archive must hold that one.

`install.sh` puts all programs in place or none: what an update replaces is kept until everything is there, and comes back if the update breaks off. It updates 0.0.6 in place. It doesn't install 0.0.6 or earlier: those releases have an installer of their own.

## Trying the scripts

`scripts/release-check.sh bin/here TARGET $(scripts/model-helper.sh TARGET work/helper)` packs the programs that `./build.sh` made and installs them from a `file://` folder. It also checks that a tampered checksum is refused and that the formula names the three archives. CI runs it on every target. `scripts/install-check.sh` runs `install.sh` against a stand-in `gh` and checks each attestation outcome, an update of 0.0.6 and one that breaks off; the lint job runs it.
