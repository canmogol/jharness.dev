# Plan 198 — More built-in themes

Spec: `spec.md` · Status: Draft · Created: 2026-12-15

## Approach

- Licenses first: each theme's LICENSE file read in its repository (`gh api repos/OWNER/REPO/license`) and in the published package (the Marketplace's VSIX). Best Themes Redefined names no repository; its package's LICENSE.txt is the source.
- Colors from the published package's theme JSON: each role takes one value the file has, the role named after the file's own key or scope where it can be (`editor.background`, `markup.heading`, `comment`, and so on). Where the file has no such key, another of its colors stands in, and `source` says which.
- A small script (not committed) computes the WCAG ratios and darkens (light) or lightens (dark) a color in 0.5 % steps until it meets its ratio, the same way the existing files were adjusted; `source` names each original.
- No code change beyond `UiSettings.THEMES`: `Themes`, `/theme`, Tab, `session.started` and the browser view read that list and the files.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Theme files are resources under the existing `reachability-metadata.json` glob | Yes |
| II Host owns side effects | No change | Yes |
| III Untrusted | No sandbox change; the agent can't change the theme | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Default theme unchanged; colors are `#rrggbb` only; CSP unchanged | Yes |
| VIII Events | No new action; `ui.theme` and `session.started` as before | Yes |
| IX Native first | No dependency; resources already registered; native build in CI | Yes |
| X Tested | `ThemesTest`, `ThemeStyleTest`, `TuiTest`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Licenses

| Theme | Marketplace | Version | License | Copyright | Repository | Colors from |
| --- | --- | --- | --- | --- | --- | --- |
| SynthWave '84 | `RobbOwen.synthwave-vscode` | 0.1.20 | MIT | Copyright (c) 2019 Robb Owen | robb0wen/synthwave-vscode | `themes/synthwave-color-theme.json` |
| Vue Theme High Contrast | `mariorodeghiero.vue-theme` | 2.0.3 | MIT | Copyright (c) 2018 Mário Antônio do Amaral Rodeghiero | mariorodeghiero/vue-theme-vscode | `themes/vue-theme-color-theme-high-contrast.json` |
| Slack Theme Dark Mode | `felipe-mendes.slack-theme` | 1.9.17 | MIT | Copyright (c) 2017 Felipe Mendes | felipemendes/slack-theme | `themes/dark-mode.json` |
| Solarized Dark | `ryanolsonx.solarized` | 3.0.0 | MIT | Copyright (c) 2018 Ryan Olson | ryanolsonx/vscode-solarized-theme | `themes/solarized-dark-color-theme.json` ("Solarized Dark+") |
| Best Themes Darcula Darker | `lakshits11.best-themes-redefined` | 0.4.6 | MIT | Copyright (c) 2024 Lakshit Somani | none named; the package's LICENSE.txt | `themes/Best Themes - Darcula Darker.json` |
| Poimandres | `pmndrs.pmndrs` | 0.3.7 | MIT | Copyright (c) 2023 drcmda | drcmda/poimandres-theme | `themes/poimandres-color-theme.json` |
| PowerShell ISE | `ms-vscode.PowerShell` | 2026.1.2 | MIT | Copyright (c) Microsoft Corporation | PowerShell/vscode-powershell | `themes/theme-psise/theme.json` |
| GitHub Light | `GitHub.github-vscode-theme` | 6.6.1 | MIT | Copyright (c) 2020 Primer | primer/github-vscode-theme | `themes/light.json` |
| Gruvbox Material Light | `sainnhe.gruvbox-material` | 6.5.2 | MIT | Copyright (c) 2020 sainnhe | sainnhe/gruvbox-material-vscode | `themes/gruvbox-material-light.json` |
| Firefox Light | `Heron.firefox-devtools-theme` | 4.10.8 | MIT | Copyright (c) 2018 Firefox Theme | eronh/firefox-theme-vscode | `themes/light.json` |
| FlatUI (held back) | `lkytal.FlatUI` | 1.4.9 | CC BY-NC-SA 4.0 | — | lkytal/vscode-theme-flatui | — |

Poimandres's package has no LICENSE file; its repository's LICENSE and its `package.json` say MIT.

## Design

The `/theme` list's name column is 22 characters wide (was 18), for `gruvbox-material-light`. `viewer-check.mjs` takes the four screenshots after the page is judged, as WebKit's screenshot style is refused by the CSP.


| Name | Kind | Roles not under their own key or scope |
| --- | --- | --- |
| `synthwave-84` | dark | warning `terminal.ansiBrightYellow` (its `editorWarning.foreground` is green with an alpha) |
| `vue-high-contrast` | dark | heading `textLink.foreground`, code `support.function`, added `contrastBorder`, card `editor.lineHighlightBackground`, line `activityBarBadge.background`, number `constant.numeric.decimal` without its alpha |
| `slack-dark-mode` | dark | removed and error `invalid` (its `markup.deleted` is the string color), dim `titleBar.inactiveForeground`, step `activityBarBadge.background`, warning the git decoration yellow |
| `solarized-dark` | dark | Solarized's palette as the file has it; number the `constant` scope, function its Python function color (no general one); comment lightened |
| `darcula-darker` | dark | added and removed the gutter colors, line `editorRuler.foreground` |
| `poimandres` | dark | keyword `storage.type` and `keyword.operator` (its `keyword` is the text color), card `editorHoverWidget.statusBarBackground` |
| `powershell-ise` | light | background and text the file's default token colors; step `constant.language`, added the comment green, removed and warning the variable color, error `invalid.illegal`, line the input borders, card `activityBar.background` |
| `github-light` | light | code the string color (its `markup.inline.raw` is the heading color), warning `notificationsWarningIcon.foreground` |
| `gruvbox-material-light` | light | heading `terminal.ansiBlue`, warning the orange of `keyword.operator`; comment darkened |
| `firefox-light` | light | string the quoted-string color (its `string` is the text color), added its `constant.languageon` green as `markup.inserted` is under 2:1; warning and comment darkened |

## Review fixes

| ID | Change |
| --- | --- |
| R1, R2 | PowerShell ISE and GitHub Light credited as Microsoft's and GitHub's own; `ThemesTest` requires that wording and no "not affiliated" for them |
| R3 | Darcula Darker: not affiliated with JetBrains |
| R4 | Text on the card at least 4.5:1 for every theme (`ThemesTest`, `viewer-check.mjs`): Solarized Dark's text `#839496` lightened to `#8b9b9d`, Solarized Light's `#586e75` darkened to `#576c73` |
| R5 | `THIRD-PARTY-NOTICES.md` at the root, linked from the user guide's Credits, copied into the release archives by `package.sh`; `release-check.sh` checks the archive has it |

## Checks

- [x] `mvn -B -ntp -pl jharness-config,jharness-web,jharness-cli -am verify`
- [x] `viewer-check.mjs` in Chromium, Firefox and WebKit on Linux, and on macOS
- [x] `/theme` and Tab in tmux
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A theme named after a product reads as the company's own | The makers' own themes (PowerShell ISE, GitHub Light) say whose they are; third-party ones (Slack, Firefox, Darcula) say they aren't affiliated, in `source` and the user guide |
| A color is guessed rather than taken | Every value before adjustment is in the theme's file; the adjustments are listed in `source` and the guide |
| Twenty-odd themes make the picker long | Grouped as today: default, dark, light |
