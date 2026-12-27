# Using a changed JavaScriptCore or TinyCC in JHarness

`jharness` and `jharness-engine` hold Bun 1.5.0, which is linked with two libraries under the GNU Lesser General Public License: JavaScriptCore with WTF and bmalloc from WebKit (parts under version 2, `LGPL-2.0.txt`, or later) and TinyCC (version 2.1, `LGPL-2.1.txt`). You may change these libraries and use JHarness with your copy, and you may take the programs apart to find mistakes in your changes. All the source is public:

| What | Where |
| --- | --- |
| JHarness, all of it (MIT) | https://github.com/canmogol/jharness.dev, the tag `v` and what `jharness --version` says |
| Bun (MIT), with the scripts that build it | https://github.com/oven-sh/bun, tag `bun-v1.5.0` |
| WebKit as Bun uses it | https://github.com/oven-sh/WebKit, commit `98ba5155977261a0fdb17431816ab17b7fff031b` |
| TinyCC as Bun uses it | https://github.com/oven-sh/tinycc, commit `05f0fafaa3be31e31d7b4b5c17dc60f62c991171` |

A program of `bun build --compile` is the Bun that built it with JHarness's code behind it. So the way has two steps: build Bun with your library, then build JHarness with your Bun.

## 1. Bun with your library

Bun's CONTRIBUTING.md names the tools this needs. In a clone of Bun at the tag:

```sh
git clone https://github.com/oven-sh/WebKit vendor/WebKit
bun sync-webkit-source              # checks out the commit above
# change vendor/WebKit
bun run build:release:local         # LICENSE.md says build:local, which makes a debug build
```

For TinyCC, clone it at the commit above, apply the patches in Bun's `patches/tinycc/`, change it, and name the folder: `bun scripts/build.ts --profile=release --local-deps=tinycc=FOLDER`.

## 2. JHarness with your Bun

In a clone of JHarness at the version's tag:

```sh
scripts/setup.sh --no-original      # fetches the published Bun into tools/
cp YOUR-BUN tools/bun-linux-x64/bun # or bun-linux-aarch64, bun-darwin-aarch64
./build.sh                          # writes bin/here/jharness and bin/here/jharness-engine
```

`./build.sh` for the system it runs on puts the `bun` in that folder into the programs. Put both programs in place of the installed ones, side by side.
