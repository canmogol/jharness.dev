# Making a release

Releases are made by hand, by the owner. Nothing in this repository starts one by itself, and `.github/workflows/release.yml` ends in a draft that only the owner publishes.

1. Choose the version: `X.Y.Z`, or `X.Y.Z-preview.N` for one that people may try but that isn't offered as the latest. Set it with `scripts/set-version.sh 0.1.0-preview.1`.
2. Write `docs/releases/v0.1.0-preview.1.md`, the notes of the release.
3. Check it here: `scripts/release-version.sh v0.1.0-preview.1`, `scripts/smoke.sh bin/here`, `scripts/release-check.sh bin/here linux-amd64` and `scripts/install-check.sh`.
4. Merge both files into `master`. On the Actions page choose **release**, **Run workflow**, `master`, and give the same version. It builds, tests and packs on Linux x86-64, Linux ARM64 and macOS ARM64, attests the archives, and makes a draft. A version with a `-` is marked as a prerelease.
5. Look at the draft and its files, then publish it. That makes the tag at the commit that was built. `install.sh` can't install from a draft, as its files need a login.
6. Try it on a clean machine: `JHARNESS_VERSION=0.1.0-preview.1 sh scripts/install.sh --require-attestation`.
7. For a Homebrew tap: `scripts/homebrew-formula.sh 0.1.0-preview.1 SHA256SUMS > jharness.rb`. Nothing updates one by itself.

`install.sh` without a version takes GitHub's latest release, which is never a draft or a prerelease. It asks `gh` that an archive was built by `release.yml` from `master`, and when a version is named, it checks that the archive says that version, so that an older one can't be given in its place.

The archives also have `jharness-model-helper`, which the local reviewer needs. It is JHarness 0.0.6's own program, the last Java version's, unchanged: `scripts/model-helper.sh` takes it from that release's archive, by the checksum in `scripts/model-helper.sha256`. To check a package with it here: `scripts/release-check.sh bin/here linux-amd64 $(scripts/model-helper.sh linux-amd64 work/helper)`.
