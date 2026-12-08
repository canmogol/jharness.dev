# Spec 108 — CI build speed and reliability

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

Three CI changes:
- **`-Ob` on pull requests.** Native images in pull requests build in quick build mode, so checks finish sooner; what ships is still built fully optimized.
- **A nightly `--future-defaults=all` report.** Shows early what the next GraalVM's defaults would break.
- **Maven Central's 429s.** A Maven cache that survives pom changes, and a retried read of the build, so a rate limit costs a minute instead of a failed job.

## Roadmap items

- CI build speed and reliability: `-Ob` native builds on pull requests, a nightly `--future-defaults=all` report, a Maven cache with a fallback and retries for Maven Central's 429s (D-143, spec 108)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Pull request checks finish sooner | User, 2026-12-08 (native-image build hints; "make the `-Ob` and the nightly future-defaults check a small spec (108)") |
| — | I hear about the next GraalVM's breaking defaults before upgrading | Same |
| — | A pull request doesn't fail because Maven Central rate-limited the runner | User, 2026-12-08 (#203's failure; "Do what is meaningful, and fold that into spec 108") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | On pull requests, the smoke and `jharness` images build with `-Ob`; on `master`, in `release.yml` and for the model helper they don't. |
| AC-02 | The nightly workflow builds the smoke and `jharness` images with `--future-defaults=all`, runs the smoke binary and a headless replay session, and writes each outcome to the job summary; it never fails the run. |
| AC-03 | Every Maven job in `ci`, `nightly`, `dependencies` and `release` restores `~/.m2/repository` with a fallback key, so a pom change starts from the last cache. |
| AC-04 | Those jobs run `scripts/maven-resolve.sh` first: `mvn validate`, tried up to four times, 30, 60 and 120 s apart. |
| AC-05 | `-march` is unchanged. |
| AC-06 | `CONTRIBUTING.md`, D-143, Q154 and the roadmap say so. |

## Out of scope

- A maximum heap (`-R:MaxHeapSize`), until P0 benchmarks measure peak memory.
- Profile-guided optimization from real profiles.
- `spike.yml` (throwaway code).

## Dependencies and assumptions

- Oracle GraalVM 25.0 reads `NATIVE_IMAGE_OPTIONS` and supports `-Ob` and `--future-defaults=all` (checked on 25.0.5.1).

## Open questions

None.
