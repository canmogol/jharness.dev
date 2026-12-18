# Plan 207 — The jharness.dev website

Spec: `spec.md` · Status: Done · Created: 2026-12-17

## Approach

- Turn the agreed design canvas into hand-written `website/index.html`, `style.css` and `site.js`: the same sections, copy, links, `network.rules` example, step row and theme colors, with the design's inline styles moved into the stylesheet (the CSP allows no inline style).
- Palette as CSS custom properties: `prefers-color-scheme` picks it, `data-theme` on `<html>` overrides it; one inline `<head>` script applies a stored choice before the first paint, and its hash goes in the CSP.
- Theme swatches as inline SVG `<rect fill>` per role, so the colors sit next to each name in the HTML where the check reads them, and show without JavaScript.
- The demo slot for spec 208 is built now (tabs, panels, captions, the tab script) and stays `hidden`, with no `src` or `poster` yet, so nothing loads or warns; spec 208 adds the sources and removes `hidden`, which the check then requires.
- Fonts from the official releases (Inter 4.1, JetBrains Mono 2.304) with their OFL texts. Subsetting tools aren't available, and the full files for every weight would break the 400 KB budget, so the page ships Inter 400 and 700 and JetBrains Mono 400; the design's 500 and 600 become 400 and 700, and the browser draws JetBrains Mono's few bold labels from its regular face.
- `scripts/website-check.py` parses the page with `html.parser` and compares it with `README.md`, the theme files and the page's own files; its cases build small trees as the other `*-test.py` scripts do.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Static files and a lint script; nothing joins the binary or adds a process | Yes |
| II Host owns side effects | No product change | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No product process; the check is a CI script | Yes |
| V Proxy | No product network change; the page loads nothing from another host (CSP `default-src 'self'`) | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval, trust or secret change; the page stores only the theme choice, in the browser | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency added; the fonts ship only with the site | Yes |
| X Tested | The check has its own cases; the page's rules (no outside loads, CSP hash) are checked in CI | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Page | `website/index.html`, `website/style.css`, `website/site.js`, `website/favicon.svg` |
| Fonts | `website/fonts/Inter-Regular.woff2`, `Inter-Bold.woff2`, `JetBrainsMono-Regular.woff2`, `Inter-OFL.txt`, `JetBrainsMono-OFL.txt` |
| Check | `scripts/website-check.py`, `scripts/website-check-test.py`, `website check` step in `ci.yml`'s `lint` job |
| Docs | `README.md` (link), `docs/testing/README.md` (rows), `docs/testing/manual-checks.md` (browser check), `product/roadmap.md` |

## Checks

- [x] `python3 -I scripts/website-check-test.py && python3 -I scripts/website-check.py .`
- [x] `python3 -I scripts/testing-docs-check-test.py && python3 -I scripts/testing-docs-check.py .`
- [x] `mvn -o -q -pl jharness-cli -am test -Dtest='DocsTest,GuideTest' -Dsurefire.failIfNoSpecifiedTests=false`
- [x] Playwright: Chromium, Firefox and WebKit, light and dark, 360, 768 and 1440 px, from disk: no sideways overflow, no console error, no outside request; the theme switch, its stored choice, Copy, menu links with reduced motion, focus and the demo tabs
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| Whole font files instead of subsets | Three files, 318 KB; the page is 365 KB in all, under the 400 KB budget, and the check holds it there |
| Weights 500 and 600 and JetBrains Mono bold aren't shipped | The page uses Inter 400 and 700; the mono labels (brand, step boxes, folder names) are drawn bold by the browser. Adding JetBrains Mono Bold (95 KB) would break the budget |
| `website/` changes run the whole CI | Accepted: the website check runs in `lint`; spec 199's `paths` list keeps Markdown alone out |
| The default theme has no file | Its swatch shows the Web UI's light default (background, text and syntax colors from the first `:root` of `jharness-web`'s `app.css`), and the check reads them from there |
