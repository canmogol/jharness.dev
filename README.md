# JHarness on Bun

A terminal coding agent whose model acts only by writing JavaScript, run in a locked process of its own. This is a port of [JHarness 0.0.6](https://github.com/canmogol/jharness.dev) from Java to TypeScript on Bun. **It isn't finished:** use the original until a release here says otherwise.

| Where | What |
| --- | --- |
| `product/` | The rules, decisions, architecture, and [every difference from 0.0.6](product/differences.md) |
| `src/`, `test/` | The programs and their tests; `product/architecture.md` explains the folders |
| `compare/` | The original's own classes, asked the same questions as ours |
| `docs/` | The [user guide](docs/user-guide.md), [extending JHarness](docs/extensions.md) and the [`api` reference](docs/api.md) |
| `docs/spike/` | The experiment that came first, and what the port was expected to cost |

## What it does

The same as the original: [what JHarness can do, and its commands](assets/guide.md).

## Install

There are [previews](https://github.com/canmogol/bun-jharness/releases) for Linux x86-64, Linux ARM64 and macOS on Apple silicon. The [user guide](docs/user-guide.md#install) says how to install one, and [docs/releasing.md](docs/releasing.md) how one is made.

## Build

Linux x86-64, Linux ARM64 or macOS on Apple silicon; Git, curl and unzip. Agent code needs bubblewrap 0.5 or later on Linux (on Ubuntu 24.04 with [an AppArmor profile](docs/user-guide.md#install)), and a systemd user session for the hard memory limit. Processes that read something back of what the sandbox hides need 0.10, or the security update of Debian 12, Ubuntu 22.04 or Ubuntu 24.04 ([why](docs/user-guide.md#build-tools)).

```sh
scripts/setup.sh
. ./env.sh
bun check && bun test ./test
./build.sh                                          # for this system, into bin/here
./build.sh linux-x64 linux-arm64 darwin-arm64       # for all three
```
