# Spec 198 — More built-in themes

Status: Draft · Phase: After v0.1 · Created: 2026-12-15

## Summary

Ten more built-in themes for the terminal UI and the browser view, in spec 121's design: six dark (SynthWave '84, Vue Theme High Contrast, Slack Theme Dark Mode, Solarized Dark, Best Themes Darcula Darker, Poimandres) and four light (PowerShell ISE, GitHub Light, Gruvbox Material Light, Firefox Light). Each is a theme file with every role, taken from the theme's own published JSON under the MIT License, with a stylesheet rule, a picker entry and a credit. FlatUI, also asked for, is held back: its license is CC BY-NC-SA 4.0.

## Roadmap items

- Ten more built-in themes: SynthWave '84, Vue Theme High Contrast, Slack Theme Dark Mode, Solarized Dark, Best Themes Darcula Darker, Poimandres; PowerShell ISE, GitHub Light, Gruvbox Material Light, Firefox Light, each MIT; FlatUI left out (CC BY-NC-SA 4.0) (D-155, spec 198)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I pick one of the VS Code themes I use for the TUI and the browser view | User, 2026-12-15 (twelve vscodethemes.com pages; Ayu Light is already built in) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Each new theme's source is MIT-licensed, read from its LICENSE file; the plan records the license, the copyright line and the exact theme JSON file the colors come from. A theme under another license is left out. |
| AC-02 | Each new theme is `jharness-config/.../themes/NAME.json` with every role (spec 121's twelve and spec 127's five syntax roles), each value from the theme's own published JSON; `source` names the author, the repository, the license and the file, and every color that isn't the file's own value as it stands (an alpha dropped, a color darkened or lightened). |
| AC-03 | Contrast as for the existing themes: text 4.5:1 on the background; the other text roles at least 2:1; the syntax roles at least 3:1 on the background and the card, darkened (light) or lightened (dark) just enough where the source's color is under, the original named in `source`. |
| AC-04 | `UiSettings.THEMES` lists them, dark after the existing dark themes and light after the existing light ones, so `dracula` and `catppuccin-latte` stay the first of each kind; `/theme` lists them and Tab completes them. |
| AC-05 | The browser view's stylesheet has a `body[data-theme=NAME]` rule per new theme with the file's values, and the Settings panel's Theme select lists them. |
| AC-06 | `ThemesTest` and `ThemeStyleTest` cover every new theme (roles, kinds, contrast, stylesheet values, picker); `TuiTest` checks `/theme`'s list and Tab; `viewer-check.mjs` picks every built-in theme and checks the page's colors against the theme files, with screenshots of two dark and two light themes. |
| AC-07 | The user guide lists the themes, their changed syntax colors and their credits. It says PowerShell ISE and GitHub Light are their makers' own themes (Microsoft's PowerShell extension, GitHub's VS Code theme), and that Slack Theme Dark Mode, Firefox Light and Darcula Darker, made by others and named after a product, are not affiliated with Slack, Mozilla or JetBrains. |
| AC-08 | Review R4 and R5: text is at least 4.5:1 on the card too in every built-in theme (the browser view shows text there), moved just enough where it isn't, the original named; `THIRD-PARTY-NOTICES.md` has every built-in theme's copyright notice and the MIT License's text, linked from the user guide and packed in the release archives. |

## Out of scope

- FlatUI (lkytal.FlatUI): CC BY-NC-SA 4.0, not MIT (spec 121 AC-01). The user hasn't asked for it under that license.
- Ayu Light: already built in.
- Each theme's other variants (SynthWave's glow, Poimandres Storm, GitHub Light Default, and so on).

## Dependencies and assumptions

- Spec 121 (themes, D-155) and spec 127 (syntax roles, D-162).
- Theme files as published on the VS Code Marketplace on 2026-12-15, checked against each source repository.

## Open questions

None.
