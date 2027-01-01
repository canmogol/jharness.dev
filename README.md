# JHarness

A free, open-source terminal coding agent whose model acts only by writing JavaScript, which runs in a locked process of its own.

Website: [jharness.dev](https://jharness.dev) (its source is in `website/`).

## What it does

[What JHarness can do, and all its commands](assets/guide.md): safe changes with questions and undo, build tools in an OS sandbox, language servers, subagents, extensions, sessions, headless runs, a browser view. The agent gets the same text.

JHarness is written in TypeScript and built with Bun. Up to 0.0.6 it was a Java program; that code is on branch [`java`](https://github.com/canmogol/jharness.dev/tree/java), and [`product/differences.md`](product/differences.md) lists where the two differ.

## Install

On Linux (x86-64, ARM64) or an Apple silicon Mac:

```bash
curl -fsSL https://github.com/canmogol/jharness.dev/releases/latest/download/install.sh | sh
```

or `brew install canmogol/jharness/jharness`. `install.sh` checks the SHA-256, the signature of a release after 0.0.7 where OpenSSL 3 is installed, and, when the GitHub CLI is installed and logged in, the build attestation; add `sh -s -- --require-attestation` to install nothing without the attestation. From 0.0.8 on, `jharness update` installs the newest release and always checks its signature; 0.0.7 and earlier don't have it, so run the installer once more there. On Linux JHarness needs bubblewrap, and on Ubuntu 24.04 [an AppArmor profile](docs/user-guide.md#install); the [user guide](docs/user-guide.md#install) says more.

## Documentation

| Document | For |
| --- | --- |
| [docs/user-guide.md](docs/user-guide.md) | Installing, models and keys, the terminal UI, permissions, build tools, the network, subagents, sessions, headless runs, troubleshooting and every setting |
| [docs/extensions.md](docs/extensions.md) | Writing custom agents, slash commands, hooks, tool definitions, MCP server entries and a status line script |
| [docs/api.md](docs/api.md) | Every `api` method agent code can call, generated from `api.d.ts` |
| [docs/how-its-made.md](docs/how-its-made.md) | Who does what, how a change gets in, and what keeps it honest |
| [docs/testing/README.md](docs/testing/README.md) | Every kind of test and check: what it catches, where it runs, the local command; what isn't done and why |

## Build

Linux x86-64, Linux ARM64 or macOS on Apple silicon, with Git, curl and unzip. Agent code needs bubblewrap 0.5 or later on Linux, and a systemd user session for the hard memory limit. Processes that read something back of what the sandbox hides need 0.10, or the security update of Debian 12, Ubuntu 22.04 or Ubuntu 24.04 ([why](docs/user-guide.md#build-tools)).

```sh
scripts/setup.sh                                    # the pinned Bun, and 0.0.6's source for the comparisons
. ./env.sh
bun check && bun test ./test
./build.sh                                          # for this system, into bin/here
./build.sh linux-x64 linux-arm64 darwin-arm64       # for all three
```

`jharness` looks for `jharness-engine` only in its own folder: put them side by side, in a folder that only you can write.

## Where things are

This repository is planned with spec-driven development: product docs first, then one spec per feature, then code.

| Path | What it holds |
| --- | --- |
| `product/mission.md`, `product/user-stories.md` | What JHarness is, who it's for, and the stories |
| `product/constitution.md` | Rules every feature must follow, and the check each plan must pass |
| `product/architecture.md`, `product/tech-stack.md` | The folders and what may use what; technology choices and limits |
| `product/roadmap.md` | Features by phase, with the gate that closes each phase |
| `product/decisions.md` | Every decision, why it was made, and the questions behind it |
| `specs/NNN-feature/` | One folder per feature: `spec.md`, `plan.md`, `tasks.md` ([about the older ones](specs/README.md)) |
| `src/`, `test/`, `assets/` | The programs, their tests, and what the programs embed |
| `compare/` | 0.0.6's own Java classes, asked the same questions as ours |
| `contracts/`, `evals/`, `examples/` | Recorded protocols, evaluation tasks, example extensions |
| `docs/testing/`, `findings/` | How everything is tested, and what the release tests found |
| `docs/spike/` | The experiment that came before the move to Bun |
| `tla/` | A model of the session flow, checked by TLC |
| `website/` | The pages of jharness.dev |

## IDs used in the docs

| ID | Means | Defined in |
| --- | --- | --- |
| `P0`–`P4` | Roadmap phase | `product/roadmap.md` |
| `US-N.N` | User story | `product/user-stories.md` |
| `D-NNN` | Accepted decision | `product/decisions.md` |
| `QNN` | Question behind a decision (Q&A table) | `product/decisions.md` |
| `NNN-<slug>` | Feature: spec folder and its branch | `specs/` |
| `AC-NN` | Acceptance criterion, numbered per spec | `specs/NNN-<slug>/spec.md` |
| `TNNN` | Task, numbered per spec | `specs/NNN-<slug>/tasks.md` |
| Article I–XI | Constitution rule | `product/constitution.md` |
| `INJ-NN` | Prompt-injection security case | `docs/testing/security-suites.md` |
| `REPO-NN` | Malicious-repository security case | `docs/testing/security-suites.md` |
| `ESC-NN` | Sandbox-escape security case | `docs/testing/security-suites.md` |
| `RUN-NN` | Runaway-code security case | `docs/testing/security-suites.md` |

## Terms used in the docs

| Term | Means |
| --- | --- |
| Agent JS | The JavaScript the model writes; JHarness runs it and it acts only through the `api` object |
| Engine | The program each run of agent JS gets a process of: locked by the operating system, without files, network or other processes, with CPU, memory and time limits |
| Egress proxy | The proxy inside JHarness that every connection goes through and that applies the network rules |
| Network rules | `network.rules` lines (`allow X`, `deny X`, `default ask`) that decide which hosts can be reached |
| OS sandbox | The sandbox every child process (git, `rg`, Maven, Gradle, npm) runs in: Seatbelt on macOS, bubblewrap on Linux |
| Seatbelt | macOS's built-in sandbox (`sandbox-exec`) |
| bubblewrap (`bwrap`) | The Linux sandbox tool that uses namespaces |
| `EPERM` | The "Operation not permitted" error a sandbox returns when it refuses something |
| File policy | The rules for which paths agent JS may read and write; secrets such as `.env` and keys are denied |
| Trusted project | A workspace the user has trusted; its settings apply and builds may run |
| Plan mode | A mode that denies every change without asking |
| Prompt injection | Instructions hidden in a file, a web page or tool output that try to steer the model |
| Malicious repository | A workspace whose files (settings, `.git/config`, hooks, build scripts, symlinks) try to run code or loosen the rules |
| Sandbox escape | Agent JS or a build script trying to get out of the engine's process or the OS sandbox |
| Runaway code | Code that never stops or uses too much: loops, heap bombs, deep recursion, output floods, hung processes |
| Canary | A fake secret planted by the security suites; a case fails if it shows up anywhere |

## How a feature gets built

1. Write `specs/NNN-feature/spec.md`: stories and acceptance criteria.
2. Answer open questions; record architectural ones in `product/decisions.md`.
3. Write `plan.md`: design, contracts and the constitution check.
4. Write `tasks.md`: ordered tasks, each tied to an acceptance criterion.
5. Implement, then confirm every acceptance criterion has a passing test.

## How JHarness is made

Most of the code, tests and documents in this repository were written by Claude, Anthropic's AI model, working in Claude Code. I decide what gets built, settle the design questions and approve each release. Every feature starts from a written spec, and code changes are reviewed by a separate Claude session and checked by CI before they are merged. The specs, decisions and test findings are all in this repository; [docs/how-its-made.md](docs/how-its-made.md) says how it works.

## License

The source code is under the [MIT License](LICENSE). What the release programs contain of others is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md); the release archives carry it.
