# Third-party notices

The works below are in the release programs (`jharness` and `jharness-engine`), beside them, or in the built-in color themes. The license texts are in [third-party-licenses/](third-party-licenses/), which the release archives carry next to this file.

## In the programs

| Work | Version | In | License |
| --- | --- | --- | --- |
| Bun, github.com/oven-sh/bun, with the libraries it is built from | 1.5.0 | jharness, jharness-engine | [MIT](third-party-licenses/MIT.txt); its libraries' licenses are listed in Bun's own [LICENSE.md](https://github.com/oven-sh/bun/blob/bun-v1.5.0/LICENSE.md) |
| JavaScriptCore and WebKit's WTF, github.com/oven-sh/WebKit, inside Bun | Bun 1.5.0's | jharness, jharness-engine | LGPL-2.1 and BSD-2-Clause, as Bun's LICENSE.md says, with how to link the program again with a changed copy |

There is no package from npm in them. `sbom.cdx.json` in each archive says the same for programs to read.

## The model helper

`jharness-model-helper`, which the release archives have, is JHarness 0.0.6's own program, unchanged. The notices of its libraries are those of that release: [THIRD-PARTY-NOTICES.md of 0.0.6](https://github.com/canmogol/jharness.dev/blob/v0.0.6/THIRD-PARTY-NOTICES.md).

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
