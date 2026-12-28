# Static analysis and lint checks

What is checked without running the program (spec 102, D-135). The index of every test type is [README.md](README.md).

| Check | Where | Fails on |
| --- | --- | --- |
| `bun check` | CI `lint` job; every `./build.sh` | A type error in `src/`, `test/` or `compare/`. `tsconfig.json` is strict: unchecked index access, unused locals and imports, missing `override` and fall-through in a `switch` are errors |
| `ArchitectureTest` (`test/architecture.test.ts`) | with the tests, every target | A process, HTTP client, socket, native call or evaluated code outside the files that may; a shell named; TLS checks turned off; the environment or `$HOME` read elsewhere; a folder that imports one above it; the engine's program importing the host's; a package at run time |
| `WorkflowSafetyTest` (`test/release.test.ts`) | with the tests, every target | A workflow without `permissions:`, `pull_request_target`, a `github.*` expression inside a `run:` block, a secret named by another step than the two that may, a checkout that leaves its token, a setup that goes on with a Bun of another checksum |
| CodeQL `security-extended` | `codeql.yml` | A new alert on a pull request, in the TypeScript and JavaScript that ships or that CI runs (`.github/codeql-config.yml`): not in tests and comparisons, which hold attacks on purpose |
| shellcheck (`-S warning`) | CI `lint` job | `scripts/*.sh`, `scripts/demo/*.sh`, `build.sh` |
| actionlint, with shellcheck on `run:` blocks | CI `lint` job | `.github/workflows/` |
| ruff (`ruff.toml`) | CI `lint` job | `scripts/*.py`, `scripts/demo/*.py` |
| `scripts/action-pins.py` (spec 156) | CI `lint` job, after its own cases (`scripts/action-pins-test.py`) | A `uses:` in `.github/` not pinned to a full commit SHA with a `# vX.Y.Z` comment; local `./` actions are exempt |

To run the linters locally, install shellcheck, actionlint and ruff, then:

```sh
. ./env.sh && bun check
bun test ./test/architecture.test.ts ./test/release.test.ts
shellcheck -S warning scripts/*.sh scripts/demo/*.sh build.sh
SHELLCHECK_OPTS="-S warning" actionlint
ruff check scripts/*.py scripts/demo/*.py
python3 -I scripts/action-pins-test.py && python3 -I scripts/action-pins.py
```

## Not here yet

The Java version also had Error Prone, SpotBugs, Checkstyle, a formatter and a check for unused code. What takes their place is
planned ("Code checks for TypeScript" in the [roadmap](../../product/roadmap.md)): a formatter, a linter, a check for promises nobody
awaits, one for unused exports, and an architecture test that can't be fooled. Until then:

- A promise that nobody awaits ends the program when it rejects, and only a review or a test finds it.
- `ArchitectureTest` looks for patterns in the text. It stops an honest mistake; code that means to get past it could. It is no control against a hostile change, which is what the [adversarial review](adversarial-review.md) is for.

## Pinned actions (spec 156, D-192)

Every `uses:` in `.github/workflows/` and `.github/actions/` that isn't a local `./` action names a full commit SHA, with its release as a comment: `uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`. A tag can be moved to other code; a commit can't. The `lint` job's `action pins` step fails on anything else.

Dependabot (`github-actions`, weekly, for `/` and `/.github/actions/*`) moves the SHA and the comment together. To update or add one by hand:

1. Find the release's tag, then its commit: `gh api repos/OWNER/REPO/git/ref/tags/vX.Y.Z --jq .object`.
2. If `type` is `tag` (an annotated tag), read the commit it points to: `gh api repos/OWNER/REPO/git/tags/SHA --jq .object.sha`.
3. Put the commit's 40-hex SHA after `@` and `# vX.Y.Z` after it, in every place that uses the action (`grep -rn OWNER/REPO .github`).
4. Run `python3 -I scripts/action-pins.py`.

## What the programs are made of

The programs hold no package: only this repository's source, and Bun. So the Java version's Maven pins, dependency
check and license allowlist have nothing to check here. What is fetched is checked instead:

| Fetched | Checked by |
| --- | --- |
| Bun, by `scripts/setup.sh` | Its SHA-256 in `scripts/bun.sha256`, before it is unpacked (`WorkflowSafetyTest#whatIsFetchedToBuildWithIsChecked`) |
| Bun for another system, by `./build.sh TARGET` | Bun itself, not us (F-36 in [threat-model.md](threat-model.md)). Releases build each system's programs on that system |
| The development packages: `@types/bun` and what it needs | `bun.lock`; `scripts/setup.sh` installs with `--frozen-lockfile` |
| Zig, by `scripts/kernel-check.sh`, which only that check and a change of the module need | Its SHA-256 in `scripts/zig.sha256`, before it is unpacked |
| 0.0.6's source, for the comparisons | Its commit, in `scripts/setup.sh` |

To move to another Bun: the version in `scripts/setup.sh`, its checksums in `scripts/bun.sha256`, `@types/bun` in `package.json`,
the version in `THIRD-PARTY-NOTICES.md`, and its licenses; then every test on every system, as limits and the lock of the engine rest on how Bun
behaves. Nobody is told of a new Bun yet (planned).

The licenses of what is in Bun: `python3 -I scripts/bun-licenses.py write work/licenses` fetches the license files of each work that Bun's
LICENSE.md and lock files name, and the notices of its source files, into `third-party-licenses/bun/` (a minute, half a GB in `work/`).
Read the difference: a library under a new license may ask for something else than its text. Then bring `RELINK.md` there and Bun's
table in `THIRD-PARTY-NOTICES.md` up to date by hand. `test/release.test.ts` fails until the texts are the pinned version's.

`scripts/sbom.py` writes the bill of materials of each archive from these files, and `THIRD-PARTY-NOTICES.md` is written by hand (spec 199,
D-230): Bun and what it holds, the works that our own code follows and the themes, with the license texts in `third-party-licenses/`.
`test/release.test.ts` checks that both name the pinned Bun, that every theme and every work whose code was followed is credited, that each
component has its texts, that the archive holds each of them, and that none is a template to fill in.

## The local reviewer's module

`src/reviewer/kernel.wasm` is the one built file in the repository (spec 244, D-311): 8 kB, from `src/reviewer/kernel.c` beside it. `scripts/kernel-check.sh`
builds it again with Zig 0.17.1 and compares the bytes; the `lint` job runs it. After a change of `kernel.c`: `scripts/kernel-check.sh write`, then the tests in
`test/reviewer` and all stored cases (`scripts/reviewer-cases.py`), as another order of additions gives other scores.

- **Another Zig:** its version in the script, its checksums from ziglang.org/download/index.json in `scripts/zig.sha256`, and `write`. Other bytes are expected then; other scores aren't.
- **What it needs:** WebAssembly's 128-bit SIMD, atomics and bulk memory, none of the relaxed instructions. Bun's engine has them on every ARM64 processor and on x86-64 with AVX, and the Bun in `jharness` needs AVX2 itself. An engine that refuses the module is a load that fails with that reason, and every review asks.

## Builds aren't reproducible

Two builds of one commit differ in some bytes, so nobody can check a program by building it again. The release's attestation
ties an archive to the workflow and the commit, and that is all there is (F-37 in [threat-model.md](threat-model.md)).
