# Release test on clean machines

Spec 104, D-137, D-156, D-252. Before a release is tagged, a tester installs the release candidate on clean machines and uses it
the way a new user would.

When it runs (D-156):
- before every release tag;
- after a batch of merged changes that alter what a user sees or installs, as a dry run on a candidate from `master`'s CI
  (`gh run list --workflow ci --branch master`). Findings go to `findings/vX.Y.Z-SNAPSHOT-N.md`, `N` counting the
  rounds before that release.

Not for each pull request.

 The tester is a separate agent session or a person, never the session that wrote the release. It
gets only:
- this page;
- [user-guide.md](../user-guide.md);
- the draft release notes (`docs/releases/vX.Y.Z.md`);
- the `CHANGELOG.md` entries since the last release.

It doesn't read the code, the specs or the developer's notes. A tester who knows how the code works tests what they
expect to work.

Findings go to `findings/vX.Y.Z.md` on a branch, in the format of [findings/README.md](../../findings/README.md). They never
go to the issue tracker or anywhere else online.

## 1. The candidate

The candidate is what a CI run built and checked, not a new build. On the release branch, it comes from
the `ci` and `ci-macos` runs started by hand once both are green:

```sh
gh run list --workflow ci --branch release-vX.Y.Z --event workflow_dispatch --limit 1     # the run's id
scripts/release-candidate.sh RUN_ID candidate/                  # the macOS archive: the ci-macos run of the same commit
```

`candidate/` then holds the three archives, `SHA256SUMS`, `install.sh` and `CANDIDATE` (the runs and the commit). Its
layout is a GitHub release's, so `install.sh` installs from it as it would from the release.

## 2. The machines

| Machine | Target | Clean means |
| --- | --- | --- |
| Linux x86-64 container or VM | linux-amd64 | Restored from a snapshot before each run |
| Linux arm64 VM | linux-aarch64 | Restored from a snapshot, or a user created for the run |
| macOS, Apple silicon | macos-aarch64 | A standard (not admin) user with no `~/.jharness` and no earlier install on `PATH` |

Each machine has what users bring and JHarness doesn't install:
- git, a JDK with Maven and Gradle, Node with npm, Go, ripgrep, tmux;
- on Linux, bubblewrap, with the AppArmor profile from the user guide on Ubuntu 24.04 and later;
- optionally Playwright, for the viewer check (see [manual-checks.md](manual-checks.md)).

Rules:
- Never test in the developer's home folder or with their `~/.jharness`.
- A real model is required before a tag (spec 214, D-252). The developer gives the tester an Anthropic key for the round, from a workspace with its own low spend limit (about $10). Export it in the test shell only (`export ANTHROPIC_API_KEY=…` typed or pasted there); never write it to a file, print it, put it in a finding or a settings file, or pass it on a command line. Set up a profile such as `"models": {"sonnet": {"provider": "anthropic", "model": "claude-sonnet-5-6"}}`. The findings' header names the model.
- A dry run (`vX.Y.Z-SNAPSHOT-N`) may go without a key: then use a local OpenAI-compatible model if one is reachable, or `--replay`, and the header says `Model: none` or `local`. A round with `Model: none` can't clear a tag.
  - `--replay FILE` (for tests; not in `--help`) answers each model call with the next line of `FILE`, a JSON object:
    `{"reply": "..."}` is the model's reply, with any `js` blocks the agent should run, and `{"error": "..."}` a failed call.
    `"deltaMs": N` (at most 1000) streams the reply a line every N milliseconds, to watch it arrive.
    When the lines run out, the turn ends with an error.
- Nothing is posted anywhere: no issues, comments or messages.

### Setting up the machines

Done once per machine; each run then starts from the saved state.

| Step | Linux container or VM | macOS user |
| --- | --- | --- |
| 1. Keep a bare state | A `base` snapshot of the fresh OS, never overwritten | A new standard user |
| 2. Add the user tools above | Installed system-wide | Installed under the user's own folder, listed in a manifest file there |
| 3. Add the test tools below | Then a second snapshot (`tools`); a later round that adds tools takes a new one | Added to the same folder and manifest |
| Before each run | Restore the newest tools snapshot | Delete `~/.jharness` and any JHarness on `PATH` |

Test tools, so a round can cover every part of the product:

| For | Install |
| --- | --- |
| The viewer check | Node 22 and Playwright with its Chromium |
| Language-server diagnostics | jdtls (needs a recent JDK), typescript-language-server with TypeScript 6 (7 has no `tsserver`), gopls, pyright |
| Build tools | pnpm, Yarn, uv and Cargo besides npm |
| Dictation | whisper.cpp's `whisper-cli` with a small English model, and a microphone stand-in (below) |
| `/hook-from-rule` and runs without a key | A local OpenAI-compatible model on loopback, such as Ollama with a small coding model |

A microphone stand-in plays a recorded phrase as the default input:
- **Linux:** ALSA's `file` plugin as the default capture device, reading a raw 16 kHz mono recording of a known sentence.
- **macOS:** a loopback audio device (such as BlackHole) as the user's default input and output, with the phrase played into it. Start the playback a few seconds after dictation starts recording, or the start of the phrase is lost.

A logged-in `gh` isn't needed. Without it `install.sh` can't check the build attestation, and the findings say the check was skipped. A candidate has no signature either (`release.json.sig`): only a trial or a release is signed.

## 3. On each machine

Record the OS version, the architecture and the time. Then:

1. **Install** as the user guide says, with the candidate as the download folder:
   ```sh
   JHARNESS_DOWNLOAD_BASE="file://$PWD/candidate" sh candidate/install.sh
   ```
   - Follow what it prints, such as the `PATH` hint.
   - `jharness --version` matches the release notes. A dry run from a feature branch reports the version in its `package.json`.
   - Change one byte of an archive: the install refuses it. Then restore the archive.
2. **First run** in a new git project, with an empty home:
   - the trust question, the banner, `/help`, `jharness --help` and each subcommand's `--help`;
   - quitting with `/exit` and Ctrl-D; Ctrl-C at an empty prompt clears it and says how to quit.
3. **Scripted checks**, from a checkout of the commit in `candidate/CANDIDATE` (for the scripts only), against the installed programs:
   ```sh
   scripts/smoke.sh "$(dirname "$(command -v jharness)")"
   scripts/tui-tmux-check.py "$(command -v jharness)"
   node scripts/viewer-check.mjs "$(command -v jharness)"    # when Playwright is installed
   ```
4. **Build tools.** In a small Maven, Gradle, npm and Go project each:
   - `jharness tools` lists the tool;
   - with the model (required before a tag): ask the agent to run the tests, then to fix a test you broke. Note each project's outcome in the findings, as a finding when it fails.
5. **Explore** for about 30 minutes, guided by the release notes and the user guide. Try what a user would get wrong:
   - a settings file with a typo, a missing tool, no network;
   - Esc and Ctrl-C mid-turn, resizing the window, a very long reply;
   - a project that isn't a git repository.
6. **The container image** (spec 247), on the Linux machines, as [containers.md](../containers.md) says and nothing else. The release isn't out yet, so the image comes from the trial's artifact: `gh run download RUN_ID -n image-linux-amd64`, `docker load -i jharness-image-linux-amd64.tar.gz`, `docker tag jharness:check ghcr.io/canmogol/jharness:X.Y.Z`. A machine that is itself a container can't do this; use a VM.
   - Copy the script and the profiles out of the image, install them, `--check`, and `docker run` with your project: a change by the model, git, a build with an image of your own.
   - Leave each of the two `--security-opt` lines with a profile out, once: the message says what is missing.
   - With a cluster at hand: `check.yaml`, then a Job and the workspace pod with its terminal and browser view.
   - `install-node.sh --remove` while a container runs, and after it.
7. **A browser's download** (spec 218), on the Mac, with the files that a trial on `master` signed: `gh run download RUN_ID -n release-files -D signed`, and `-n release-signature -D signed`. The Mac must not have run these programs before.
   - Put `jharness-macos-aarch64.tar.gz` on a web server of your own, download it with Safari, and unpack it by a double click in Finder. `xattr jharness jharness-engine` names `com.apple.quarantine` for both; without it the step shows nothing.
   - In a terminal, `./jharness` starts without a warning, and a turn with agent code works. The first start needs the network.
   - Dictate a sentence, and allow the microphone when macOS asks: the text comes. A signed program without the right to it would hear silence.
   - On Linux and on the Mac, install from `signed/` as in step 1: Linux with OpenSSL 3 says "Checked the release's signature", and `--require-signature` installs. macOS's own `openssl` can't check it, and the script says so.
8. **Write the findings** as you go. A finding without steps that reproduce it is a note, not a finding.

## 4. After the test

The release's developer, not the tester, goes through `findings/vX.Y.Z.md`. Each finding is triaged:

| Status | Meaning |
| --- | --- |
| `confirmed` | Reproduced. Fixed with a regression test that fails first; the finding names the PR. |
| `docs` | The behaviour is right and the guide was wrong or silent. Fixed in the guide. |
| `not a bug` | The finding says why. |
| `later` | Real, but doesn't block this release. Goes on the roadmap. |

The release is tagged only when no `high` finding is open, the round used a real model (its header doesn't say
`Model: none`), and the live eval job on the candidate is green or each regression it named is fixed or explained in
the release notes ([evals.md](evals.md#the-live-eval-job)); a live eval with `no verdict` must be run again. A fix that changes the binary needs a new candidate, and
the machines it affects are tested again.
