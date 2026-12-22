# Static analysis and lint checks

What the build and the `lint`, `Maven pins`, `spotbugs`, `codeql (java)` and `dependency-check` jobs check (spec 102, D-135), the unused-code check and the Java formatter (spec 182). The index of every test type is [README.md](README.md).

| Check | Where | Fails on |
| --- | --- | --- |
| javac `-Xlint:all` (but `serial` and `processing`) | every compile | any warning |
| Error Prone | every compile | its errors, and the warnings the root `pom.xml` leaves on |
| `ArchitectureTest` | `jharness-testkit` tests | a process, HTTP client, socket, engine, context or event built outside its own file; an isolate widened; a shell named |
| shellcheck (`-S warning`) | CI `lint` job | `scripts/*.sh` |
| actionlint, with shellcheck on `run:` blocks | CI `lint` job | `.github/workflows/` |
| ruff (`ruff.toml`) | CI `lint` job | `scripts/*.py` |
| `scripts/action-pins.py` (spec 156) | CI `lint` job, after its own cases (`scripts/action-pins-test.py`) | a `uses:` in `.github/` not pinned to a full commit SHA with a `# vX.Y.Z` comment; local `./` actions are exempt |
| Maven trusted checksums (spec 178) | every Maven build (`.mvn/maven.config`); CI `Maven pins` job | an artifact missing from `.mvn/checksums/checksums.sha256` or not matching it |
| `scripts/reproducible-check.py` (spec 178) | CI `Maven pins` job, its comparison checked in `lint` (`scripts/reproducible-check-test.py`) | a jar that differs between two builds of the same commit |
| `scripts/install-check.sh` (spec 178) | CI `lint` job | `install.sh` installing after a failed attestation, or without one under `--require-attestation` |
| `scripts/third-party-notices.py` (spec 199) | CI `Maven pins` job, its cases in `lint` (`scripts/third-party-notices-test.py`); release tags | `THIRD-PARTY-NOTICES.md` or `third-party-licenses/` out of date, or a license not in `config/license-allowlist.json` |
| `scripts/perf-bench.py` (spec 158, [benchmarks.md](benchmarks.md)) | `native smoke` and `native jharness` jobs, every target; its cases in the `lint` job | a start-up, isolate or replayed-turn median over 1.5× the target's baseline in `scripts/perf-baselines/` and more than its floor above it; start-up at 2 s or isolate creation at 300 ms |
| CodeQL `security-extended` | `codeql.yml` | a new alert on a pull request |
| Checkstyle (`config/checkstyle.xml`, spec 107) | `validate` in every module | tabs, trailing spaces, unused or star imports, empty statements, fall-through, code lines over 210 characters (not Javadoc, imports or URLs) and a few more |
| OWASP dependency-check (spec 107) | `dependencies.yml`: nightly, and on pull requests that change a pom | a dependency with a known vulnerability at CVSS 7 or higher |
| SpotBugs with FindSecBugs (spec 107; a gate since spec 160, D-196) | CI `spotbugs` job | any finding that `config/spotbugs-exclude.xml` doesn't name |
| `scripts/UnusedCode.java` (spec 182, D-218) | CI `spotbugs` job, after its own cases (`scripts/UnusedCodeTest.java`) | a class, method, constructor or field of the main code that nothing uses and `config/unused-code-allowlist.txt` doesn't name; a listed line it no longer finds, or one without a reason |
| palantir-java-format through Spotless (spec 182, D-218) | CI `spotbugs` job (`spotless:check`) | a Java file under a module's `src/main/java` or `src/test/java`, or `scripts/*.java`, not laid out as the formatter writes it |

Reports that never fail a build: JaCoCo coverage (linux-amd64 CI job, spec 103). SonarQube Cloud ran as a report from spec 106 until spec 156 dropped it (D-192): its few real findings were fixed, and the rest is covered by the checks above.

A finding that is right in general but wrong in one place gets `@SuppressWarnings("Name")` with a comment that says why. A SpotBugs finding that isn't a bug gets a `<Match>` in `config/spotbugs-exclude.xml` naming the class, the methods or fields and the pattern, under a comment with the reason; never a package or a whole pattern. A dependency-check finding that doesn't apply goes in `config/dependency-check-suppressions.xml` with notes and an `until` date at most 90 days ahead. To run the linters locally, install shellcheck, actionlint and ruff, then:

```sh
shellcheck -S warning scripts/*.sh
SHELLCHECK_OPTS="-S warning" actionlint
ruff check scripts/*.py
python3 -I scripts/action-pins-test.py && python3 -I scripts/action-pins.py
python3 -I scripts/maven-pins-test.py && python3 -I scripts/reproducible-check-test.py && scripts/install-check.sh
python3 -I scripts/third-party-notices-test.py
python3 -I scripts/perf-bench-test.py
mvn -DskipTests package spotbugs:check && scripts/spotbugs-summary.py
mvn -DskipTests package dependency:build-classpath -Dmdep.outputFile=target/unused-code-classpath.txt && java scripts/UnusedCodeTest.java && java scripts/UnusedCode.java
mvn spotless:check   # spotless:apply formats
NVD_API_KEY=… mvn -DskipTests package dependency-check:aggregate   # an NVD API key makes the first download minutes, not hours
```

## Unused code (spec 182, D-218)

`scripts/UnusedCode.java` is a JDK-only program (`java.lang.classfile`) over the compiled classes of every module the root pom names, main and test. It finds what nothing refers to; it doesn't follow reachability from entry points, so a chain of dead code shows one link per run.

| Counts as a use | Not reported |
| --- | --- |
| A reference from another class: code, descriptors, signatures, annotations | Private members (Error Prone's `UnusedMethod` and `UnusedVariable` fail the compile on those) |
| A call through a supertype or a subtype (dynamic dispatch, both ways); a bridge method's target | Synthetic and bridge members; anonymous and local classes |
| An override of a JDK or library method (from `target/unused-code-classpath.txt`; without it, a class with an unknown supertype counts as overriding) | Enum constants, `values`, `valueOf`; record components and canonical constructors |
| From main code only (never test classes or test resources): a class named in a resource file or a string constant (the class, not its members); a Native Image file's (`reflect-config.json`, `reachability-metadata.json`) class, listed fields and methods, and constructors when asked (`allDeclaredMethods` keeps no method: picocli writes it for every command); a pom's `<mainClass>` (pitest globs and lists keep nothing) | No-arg and private constructors; serialization hooks |
| A method looked up by a name string on a class the same class loads as a constant (`MethodHandles.lookup().findVirtual(C.class, "name", …)`) | `static final` constants: javac copies them into the classes that read them |
| A runtime annotation on the member; a non-JDK runtime annotation on the class (picocli, Native Image substitutions) keeps the class and its constructors; `main` | |

What it finds:

| Kind | Gate |
| --- | --- |
| Unused | Fails unless `config/unused-code-allowlist.txt` names it as `KEY  # reason` (the key as `--list` prints it). A listed line that is no longer found fails too, so the list only shrinks |
| Used only by tests | Listed in the job summary and by `--list`; no gate. Most are package-private hooks the tests are built around (`Tui.idle()`, `Session.runner()`) |

Remove unused code rather than list it; a line needs a reason a reviewer accepts. `java scripts/UnusedCode.java --list` prints every finding.

## Java format (spec 182, D-218)

One formatter: palantir-java-format (style `PALANTIR`: 4 spaces, 120 columns, imports in one sorted block; Javadoc left as written), run by `spotless-maven-plugin`, versions in the root pom. It covers every module's `src/main/java` and `src/test/java` and `scripts/*.java`, not `spike/`. CI only checks (`com.diffplug.spotless:spotless-maven-plugin:check` in the `spotbugs` job); format before pushing with `mvn com.diffplug.spotless:spotless-maven-plugin:apply` (or `mvn spotless:apply`). It isn't bound to a build phase, so local and native builds don't run it. The codebase was formatted once in one commit; `.git-blame-ignore-revs` names it, and `git config blame.ignoreRevsFile .git-blame-ignore-revs` makes `git blame` look past it. Python scripts keep ruff (`ruff.toml`).

## Pinned actions (spec 156, D-192)

Every `uses:` in `.github/workflows/` and `.github/actions/` that isn't a local `./` action names a full commit SHA, with its release as a comment: `uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`. A tag can be moved to other code; a commit can't. The `lint` job's `action pins` step fails on anything else.

Dependabot (`github-actions`, weekly, for `/` and `/.github/actions/*`) moves the SHA and the comment together. To update or add one by hand:

1. Find the release's tag, then its commit: `gh api repos/OWNER/REPO/git/ref/tags/vX.Y.Z --jq .object`.
2. If `type` is `tag` (an annotated tag), read the commit it points to: `gh api repos/OWNER/REPO/git/tags/SHA --jq .object.sha`.
3. Put the commit's 40-hex SHA after `@` and `# vX.Y.Z` after it, in every place that uses the action (`grep -rn OWNER/REPO .github`).
4. Run `python3 -I scripts/action-pins.py`.

## Pinned Maven artifacts (spec 178, D-214)

Every artifact Maven resolves (dependencies, plugins and their dependencies, POMs) must match its SHA-256 in `.mvn/checksums/checksums.sha256`. `.mvn/maven.config` turns this on for every build, local and CI, with Maven Resolver's trusted checksums; artifacts already in `~/.m2` are checked too. An artifact with no line fails the build (`Missing from summaryFile trusted checksum(s)`), and so does one whose file changed (`trusted checksum mismatch`). The `Maven pins` CI job names either, with what to do.

After a dependency or plugin change (a Dependabot pull request, a new dependency):

1. Check out the branch and run `python3 -I scripts/maven-pins.py update` (about 4 minutes). It runs what CI's builds run, records what they resolve in an empty folder, and adds the new lines. Maven 3.9 (CI's runners) and 3.10 read different POMs, and pins recorded with one miss what the other needs: always name both, `MVN=mvn:/path/to/maven-3.9/bin/mvn` (3.9.12, as CI), then run `check` with each (`MVN=/path/to/maven-3.9/bin/mvn python3 -I scripts/maven-pins.py check`).
2. For a change to `native-maven-plugin`, add `--native`: it also runs the three native builds (about 20 minutes in all), which fetch the reachability metadata only when they really build.
3. Read the added lines in `git diff`: each one trusts the file Maven Central serves now. Commit the file with the pom change.
4. If `update` says a pinned artifact changed, it wrote nothing. A released artifact never changes on Maven Central; find out why (a mirror, a corrupt file in `~/.m2`) before you delete its line.

`python3 -I scripts/maven-pins.py check` resolves CI's builds against the pins; `selftest` shows that a changed or missing pin fails a build. Old versions' lines stay until someone deletes them; they trust nothing the build uses. A one-off plugin that isn't in the build, such as `help:effective-pom`, has no pin: run it with `-Daether.artifactResolver.postProcessor.trustedChecksums=false`, never in CI. The spike (`spike/`) has its own empty `.mvn/maven.config` and isn't pinned.

### The release version and the pins

Maven Resolver's trusted checksums skip snapshots and want a pin for everything else, this build's own modules included. Those can't have one: a jar's checksum isn't known before it is built, and in a `compile` build a module is a folder. So the modules' Maven version is always `internal-SNAPSHOT`, and JHarness's version is `jharness.version` in the root pom, which `scripts/set-version.sh` sets. Don't give a module another version: at one that isn't a snapshot every build fails. Nothing in `dev.jharness` is ever pinned: `maven-pins.py` refuses to add such a line, and `check` refuses a file with one.

What the pins cover, at every JHarness version:

| Artifact | Checked |
| --- | --- |
| From outside, not a snapshot, one in `dev.jharness` included | Yes: a missing or wrong pin fails the build |
| A snapshot in a remote repository | Never taken: Maven's own `central` and `.github/maven-settings.xml` turn snapshots off |
| A snapshot already in `~/.m2` | No. No pom here asks for one from outside, but a build of some modules without `-am` takes the other modules from `~/.m2` (`mvn install` puts them there; CI's JVM test and nightly jobs do this), whoever wrote them, and one that stops before `test-compile` takes their test jars from there. The release's builds use `-am` and go further, so they take every module from the build itself |

`python3 -I scripts/release-build-check.py [COMMIT]` (2 to 5 minutes) builds a copy of the commit at the release version, then shows at that version and its `-SNAPSHOT` that a missing pin, a wrong pin and an outside artifact claiming the group each fail the build. The `Maven pins` CI job runs it on every pull request.

### The SBOM in the binaries

Native Image embeds a CycloneDX SBOM in each binary. The native Maven plugin writes it from the Maven model to `target/base_sbom.json`, and `native-image` drops what the image doesn't reach and embeds the rest. Since the model has the modules at `internal-SNAPSHOT`, the native profiles of `jharness-cli` and `jharness-model-helper` make that file in a dry run first, put JHarness's version in it (the root pom's `sbom-version` step), and then build the image with it.

`python3 -I scripts/sbom-check.py BIN MODULE [VERSION]` reads the SBOM out of a built binary and fails when a component of ours has another version, or `internal-SNAPSHOT` is anywhere in the file. Every native build in CI runs it, and the release does before it packs, attests or publishes anything. The two versions always differ, so a broken step shows on the pull request. A build with `NATIVE_IMAGE_OPTIONS` set fails it: the plugin then can't read `native-image`'s version and writes no SBOM. For a quick build set `GRAALVM_QUICK_BUILD=true` instead.

## Third-party notices (spec 199, D-230)

`THIRD-PARTY-NOTICES.md` lists every library in the release binaries with its version, license and copyright, and carries each library's NOTICE file; `third-party-licenses/` holds the license texts and the license files the jars carry. `scripts/third-party-notices.py` writes the libraries part from the Maven build: `dependency:list` (runtime scope) for `jharness` on each release target and for `jharness-model-helper`, each POM's licenses (from its parents when it names none) and the jars' `META-INF` license and notice files. The `Maven pins` CI job runs `check`, which fails when the files are out of date or a library's license isn't in `config/license-allowlist.json`; a pull request that edits only `THIRD-PARTY-NOTICES.md` runs it too, and a release tag runs it before any build.

After a dependency change (a Dependabot pull request, a new dependency):

1. Run `python3 -I scripts/third-party-notices.py update` (it compiles the modules first; about a minute); add `--offline` when `~/.m2` already has all three targets' artifacts.
2. Read `git diff THIRD-PARTY-NOTICES.md third-party-licenses/` and commit it with the pom change.
3. If it says a license isn't mapped or allowed, don't add it to the allowlist yourself. Raise it in the pull request: a license joins the list only after it is checked as one an MIT project may ship in a free binary, with its text in `third-party-licenses/`.

The theme credits above the generated part and the license texts at the top of `third-party-licenses/` are kept by hand.

## Reproducible jars (spec 178, D-214)

Two builds of one commit give byte-identical jars. `project.build.outputTimestamp` in the root `pom.xml` fixes every entry's time (the jar plugin's own default did too); the jar plugin sorts the entries. The `Maven pins` CI job runs `python3 -I scripts/reproducible-check.py`: two `mvn package -DskipTests` builds in two copies of the commit, two seconds apart, and every `*/target/*.jar` compared; a jar that differs fails the job with each differing entry named (content, timestamp, order, in one build only). About 4 minutes; locally it checks `HEAD`, so commit first.

A change that breaks it usually writes the time, the build folder or a random value into a resource; take it from `project.build.outputTimestamp` or leave it out. Native images aren't byte-stable from build to build (GraalVM's image layout), so they aren't compared.
