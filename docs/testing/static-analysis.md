# Static analysis and lint checks

What the build and the `lint`, `spotbugs`, `codeql (java)` and `dependency-check` jobs check (spec 102, D-135). The index of every test type is [README.md](README.md).

| Check | Where | Fails on |
| --- | --- | --- |
| javac `-Xlint:all` (but `serial` and `processing`) | every compile | any warning |
| Error Prone | every compile | its errors, and the warnings the root `pom.xml` leaves on |
| `ArchitectureTest` | `jharness-testkit` tests | a process, HTTP client, socket, engine, context or event built outside its own file; an isolate widened; a shell named |
| shellcheck (`-S warning`) | CI `lint` job | `scripts/*.sh` |
| actionlint, with shellcheck on `run:` blocks | CI `lint` job | `.github/workflows/` |
| ruff (`ruff.toml`) | CI `lint` job | `scripts/*.py` |
| `scripts/action-pins.py` (spec 156) | CI `lint` job, after its own cases (`scripts/action-pins-test.py`) | a `uses:` in `.github/` not pinned to a full commit SHA with a `# vX.Y.Z` comment; local `./` actions are exempt |
| `scripts/perf-bench.py` (spec 158, [benchmarks.md](benchmarks.md)) | `native smoke` and `native jharness` jobs, every target; its cases in the `lint` job | a start-up, isolate or replayed-turn median over 1.5× the target's baseline in `scripts/perf-baselines/` and more than its floor above it; start-up at 2 s or isolate creation at 300 ms |
| CodeQL `security-extended` | `codeql.yml` | a new alert on a pull request |
| Checkstyle (`config/checkstyle.xml`, spec 107) | `validate` in every module | tabs, trailing spaces, unused or star imports, empty statements, fall-through, code lines over 210 characters (not Javadoc, imports or URLs) and a few more |
| OWASP dependency-check (spec 107) | `dependencies.yml`: nightly, and on pull requests that change a pom | a dependency with a known vulnerability at CVSS 7 or higher |
| SpotBugs with FindSecBugs (spec 107; a gate since spec 160, D-196) | CI `spotbugs` job | any finding that `config/spotbugs-exclude.xml` doesn't name |

Reports that never fail a build: JaCoCo coverage (linux-amd64 CI job, spec 103). SonarQube Cloud ran as a report from spec 106 until spec 156 dropped it (D-192): its few real findings were fixed, and the rest is covered by the checks above.

A finding that is right in general but wrong in one place gets `@SuppressWarnings("Name")` with a comment that says why. A SpotBugs finding that isn't a bug gets a `<Match>` in `config/spotbugs-exclude.xml` naming the class, the methods or fields and the pattern, under a comment with the reason; never a package or a whole pattern. A dependency-check finding that doesn't apply goes in `config/dependency-check-suppressions.xml` with notes and an `until` date at most 90 days ahead. To run the linters locally, install shellcheck, actionlint and ruff, then:

```sh
shellcheck -S warning scripts/*.sh
SHELLCHECK_OPTS="-S warning" actionlint
ruff check scripts/*.py
python3 -I scripts/action-pins-test.py && python3 -I scripts/action-pins.py
python3 -I scripts/perf-bench-test.py
mvn -DskipTests package spotbugs:check && scripts/spotbugs-summary.py
NVD_API_KEY=… mvn -DskipTests package dependency-check:aggregate   # an NVD API key makes the first download minutes, not hours
```

## Pinned actions (spec 156, D-192)

Every `uses:` in `.github/workflows/` and `.github/actions/` that isn't a local `./` action names a full commit SHA, with its release as a comment: `uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`. A tag can be moved to other code; a commit can't. The `lint` job's `action pins` step fails on anything else.

Dependabot (`github-actions`, weekly, for `/` and `/.github/actions/*`) moves the SHA and the comment together. To update or add one by hand:

1. Find the release's tag, then its commit: `gh api repos/OWNER/REPO/git/ref/tags/vX.Y.Z --jq .object`.
2. If `type` is `tag` (an annotated tag), read the commit it points to: `gh api repos/OWNER/REPO/git/tags/SHA --jq .object.sha`.
3. Put the commit's 40-hex SHA after `@` and `# vX.Y.Z` after it, in every place that uses the action (`grep -rn OWNER/REPO .github`).
4. Run `python3 -I scripts/action-pins.py`.
