# Third-party notices

The works below are in the release programs (`jharness` and `jharness-engine`) or in the built-in color themes. The license texts are in [third-party-licenses/](third-party-licenses/), which the release archives carry next to this file.

## Bun, in jharness and jharness-engine

Both programs are JHarness's own source, compiled into Bun by `bun build --compile`. There is no package from npm in them but those that Bun itself holds. `sbom.cdx.json` in each archive says the same for programs to read.

| Work | Version | License |
| --- | --- | --- |
| Bun, github.com/oven-sh/bun | 1.5.0 | "Bun itself is MIT-licensed", says its [LICENSE.md](third-party-licenses/bun/LICENSE.md). It publishes no copyright line of its own; the text of the MIT License is [below](#mit-license) |
| JavaScriptCore, WTF and bmalloc from WebKit, github.com/oven-sh/WebKit | Bun 1.5.0's | [LGPL version 2](third-party-licenses/bun/LGPL-2.0.txt) or later, BSD and others: [the notices of its files](third-party-licenses/bun/webkit.txt) |
| TinyCC, github.com/oven-sh/tinycc | Bun 1.5.0's | [LGPL version 2.1](third-party-licenses/bun/LGPL-2.1.txt) |
| The libraries, ports, polyfills, type declarations and Rust crates in Bun | Bun 1.5.0's | [Each work's own text](third-party-licenses/bun/works.txt) |
| Files of others in Bun's own source | 1.5.0 | [The notices of the files](third-party-licenses/bun/source-files.txt) |

- **The LGPL libraries.** JHarness uses JavaScriptCore and TinyCC, which are covered by the GNU Lesser General Public License. [RELINK.md](third-party-licenses/bun/RELINK.md) says where their source is, and how to build JHarness with a changed copy.
- **Files under the Mozilla Public License 2.0.** Bun's CSS code, which derives from Lightning CSS and Servo; the parser of values that Bun took from `postcss-values-parser`; the Rust crates `cssparser`, `dtoa-short` and `selectors`; a few files of WebKit's; and the list of root certificates from Mozilla. The source of the parts in Bun and WebKit is in their repositories above, that of the crates at crates.io.
- **Independent JPEG Group.** Bun's JPEG code is based in part on the work of the Independent JPEG Group.

[VERSION](third-party-licenses/bun/VERSION) names the commits. `scripts/bun-licenses.py` in JHarness's source collected these texts.

## The container image

`ghcr.io/canmogol/jharness` has more in it than the two programs: Debian 13 with bubblewrap, git, ripgrep, CA certificates, tini and what they need, as Debian made them, unchanged. Many of these packages are under the GNU GPL or LGPL.

- **License texts:** in the image, `/usr/share/doc/PACKAGE/copyright` for each package, and the texts they refer to in `/usr/share/common-licenses`. This file and its texts are in `/usr/share/doc/jharness`.
- **Which packages:** the image's bill of materials, attested with it, names each with its version and its source package.
- **Sources:** each at its version on [snapshot.debian.org](https://snapshot.debian.org/), at the moment that the image's label `dev.jharness.debian-snapshot` names; `apt-get source PACKAGE=VERSION` gets them from there.

## Works that JHarness's own code follows

The code of `jharness` was written anew, but these files take over tables, an algorithm or messages of the Java libraries that 0.0.6 used, or do a computation in the steps of another work. The works were changed: only the parts that JHarness needs are there, in another language.

| Work | What is taken over, and where | Copyright | License |
| --- | --- | --- | --- |
| JLine 4.7.1, github.com/jline/jline3 | The widths of characters, from Unicode 16's data, in `src/cli/width.ts`; what the keys do, in `src/cli/linereader.ts` and `src/cli/editbuffer.ts` | Copyright (c) 2002-2023, the original author or authors | [BSD-3-Clause](third-party-licenses/org.jline/LICENSE.txt) |
| java-diff-utils 4.18, github.com/java-diff-utils/java-diff-utils | The search for the changes between two texts, in `src/host/diffs.ts` | Copyright 2009-2017 java-diff-utils | [Apache-2.0](third-party-licenses/Apache-2.0.txt) |
| jsoup 1.24.1, jsoup.org | How a page is read, in `src/net/html.ts`, `src/net/htmltokens.ts` and `src/net/pagetext.ts`, and the names of characters in `assets/entities.json` | Copyright (c) 2009-2026 Jonathan Hedley | [MIT](third-party-licenses/org.jsoup/jsoup/jsoup_LICENSE) |
| picocli 4.7.7, github.com/remkop/picocli | What is said about a wrong option, in `src/cli/options.ts` | Copyright 2017 Remko Popma | [Apache-2.0](third-party-licenses/Apache-2.0.txt) |
| ModelJars 0.5.24, github.com/integrallis/models | The steps in which the local reviewer's model is computed, with their order and roundings, its question's layout and its tokenizer's rules, in `src/reviewer/kernel.c`, which `kernel.wasm` beside it is built from, and in `forward.ts`, `laya.ts`, `prompt.ts` and `tokenizer.ts` there. Its NOTICE files name works of which nothing is taken over | Copyright 2025-2026 Integrallis Software, LLC | [Apache-2.0](third-party-licenses/Apache-2.0.txt) |
| ggml, github.com/ggml-org/ggml | How numbers are kept and rounded in 8 bits (Q8_0), in `src/reviewer/kernel.c` | Copyright (c) 2023-2026 The ggml authors | [MIT](third-party-licenses/ggml/LICENSE.txt) |
| Laya, github.com/NandhaKishorM/laya | The words around a question, from the template in the model's file, in `src/reviewer/prompt.ts` | Its authors, who name no one | [Apache-2.0](third-party-licenses/Apache-2.0.txt) |

The model's weights aren't in the programs: `jharness models pull laya` downloads them, under the Apache License 2.0, from [ggml-org/Laya-GGUF](https://huggingface.co/ggml-org/Laya-GGUF).

## Color themes

JHarness's built-in color themes (`assets/themes/`) and the browser view's
default syntax colors take their colors from the works below. Each is under the MIT License, whose text follows the list.
Each theme file's `source` names the work and the file its colors come from.

| Theme in JHarness | Work | Copyright notice |
| --- | --- | --- |
| `dracula` | Dracula, draculatheme.com and github.com/dracula/visual-studio-code | Copyright (c) 2023 Dracula Theme; Copyright (c) 2016 Dracula Theme |
| `night-owl` | Night Owl, github.com/sdras/night-owl-vscode-theme | Copyright (c) 2018 Sarah Drasner |
| `catppuccin-mocha`, `catppuccin-latte` | Catppuccin, github.com/catppuccin/palette | Copyright (c) 2021 Catppuccin |
| `ayu-light` | ayu, github.com/ayu-theme/ayu-colors and github.com/ayu-theme/vscode-ayu | Copyright (c) Konstantin Pschera; Copyright (c) 2016 Ike Kurghinyan |
| `solarized-light`, `solarized-dark` | Solarized, ethanschoonover.com/solarized | Copyright (c) 2011 Ethan Schoonover |
| `solarized-light` (syntax colors) | Visual Studio Code's Solarized Light, github.com/microsoft/vscode | Copyright (c) 2015 - present Microsoft Corporation |
| `solarized-dark` | Solarized Dark+, github.com/ryanolsonx/vscode-solarized-theme | Copyright (c) 2018 Ryan Olson |
| `synthwave-84` | SynthWave '84, github.com/robb0wen/synthwave-vscode | Copyright (c) 2019 Robb Owen |
| `vue-high-contrast` | Vue Theme, github.com/mariorodeghiero/vue-theme-vscode | Copyright (c) 2018 Mário Antônio do Amaral Rodeghiero |
| `slack-dark-mode` | Slack Theme, github.com/felipemendes/slack-theme | Copyright (c) 2017 Felipe Mendes |
| `darcula-darker` | Best Themes Redefined, VS Code Marketplace `lakshits11.best-themes-redefined` | Copyright (c) 2024 Lakshit Somani |
| `poimandres` | Poimandres, github.com/drcmda/poimandres-theme | Copyright (c) 2023 drcmda |
| `powershell-ise` | PowerShell for Visual Studio Code, github.com/PowerShell/vscode-powershell | Copyright (c) Microsoft Corporation |
| `github-light`, the browser view's default syntax colors | GitHub's VS Code theme, github.com/primer/github-vscode-theme | Copyright (c) 2020 Primer |
| `gruvbox-material-light` | Gruvbox Material, github.com/sainnhe/gruvbox-material-vscode | Copyright (c) 2020 sainnhe |
| `firefox-light` | Firefox Theme, github.com/eronh/firefox-theme-vscode | Copyright (c) 2018 Firefox Theme |

Themes by third parties named after a product (Slack Theme, Firefox Theme, Darcula Darker) are not made by or affiliated
with Slack, Mozilla or JetBrains.

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
