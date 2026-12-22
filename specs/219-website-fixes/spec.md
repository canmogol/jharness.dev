# Spec 219 — Website fixes before the preview

Status: Done · Phase: After v0.1 · Created: 2026-12-21

## Summary

The website review of 2026-12-21 found that the page's quick start stops with `no model selected`, that it never says
it is open source, which version it describes or that this is a preview, and that its Install section clips its own
commands. This spec fixes what the user accepted from that review (D-254): the quick start, a release line for
v0.0.4, the installer from the release instead of `master`, six claims the docs contradict, the Install section, the
"no shell" message, link previews and search basics, the phone layout, and a few accessibility gaps. The page ships
with the 0.0.4 release, which is cut from `master`, so everything it shows is then in the release.

## Roadmap items

- Website fixes before the preview: the quick start writes a model profile; "Open source (MIT) · v0.0.4 preview · Linux and macOS"; the installer from `releases/latest/download/install.sh`; six claims corrected; full-width install commands with Copy; "No shell. One typed `api`." in the hero; Open Graph, canonical URL, favicon fallback, 404 page and sitemap; the phone header, themes grid, tap targets and labels (D-254, spec 219)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | An engineer who follows the page's quick start on a fresh machine gets a working first run | Website review H1, user 2026-12-21 |
| — | An engineer sees at once that it is open source, which version it is and that it is a preview | Review H2, M4 |
| — | An engineer learns in the first screen why it differs from other agents: no shell, one typed `api` | Review M5 |
| — | A link to the page posted in chat or on a forum shows a title card | Review M8 |
| — | On a phone the header, the themes and the buttons are easy to use | Review M9, L4, L5, L9 |

## Design

| Part | Choice |
| --- | --- |
| Quick start (H1) | The Install section's steps: install, then write `~/.jharness/settings.json` with `"model": "claude"` and the user guide's `claude` profile, then `export ANTHROPIC_API_KEY=...` and `jharness`. The Models snippet gains `"model": "claude"` |
| Release line (H2, M4) | Under the hero's sub: "Open source (MIT) · v0.0.4 preview · Linux and macOS", MIT linking the license. Checked against `master`: every feature the page names is on `master`, and 0.0.4 ships from it |
| Installer (H2) | `curl -fsSL https://github.com/canmogol/jharness.dev/releases/latest/download/install.sh \| sh` on the page, in the README, the user guide and `install.sh`'s own usage lines; the release publishes `install.sh` as an asset (`docs/releasing.md`). The website check already pins the page's command to the README's |
| Claims (M7) | "Plain files and settings, in `~/.jharness/` or a project's `.jharness/`. Most reload without a restart."; hooks "around every `api` call"; the Web UI "(`/view`)"; offline: "of the models, only those on your machine or LAN answer"; bubblewrap "(Ubuntu 24.04 also needs an AppArmor profile: see the guide)"; the diagram's box "enforced by the jharness binary" |
| Install section (M6) | One block per command, full width on a wide screen (the two run steps side by side), so no command is cut off at 1440 px, each with a Copy button that copies the commands without the comment lines; `--require-attestation` in the note never breaks |
| Message (M5) | The hero's sub starts "No shell. One typed `api`."; a threat-model link under the step-flow diagram |
| Link previews (M8) | `og:*` and `twitter:card` tags; `og.png`, 1200 × 630, black and white, under 40 KB, in the page's fonts; `<link rel="canonical" href="https://jharness.dev/">` |
| Search and errors (M8, L12) | `favicon.ico` (16 and 32 px) beside `favicon.svg`; `404.html` with a link home; `sitemap.xml` with the one URL; `robots.txt` naming the sitemap |
| Phone (M9, L4, L5) | Under 640 px the header scrolls away; below 900 px the menu is its own row while GitHub and the toggle stay on row one; the themes wrap so no row has an empty cell, and names wrap at their hyphens |
| Accessibility (L7, L8, L9, L11) | `aria-label` on both videos; every `<pre>` is a labelled, focusable region; links and buttons are at least 44 px tall on touch screens and under 640 px; the menu says "How it works" for "How a step runs" |
| Video seeking (M2) | The host answers a Range request with the whole file (200), so a streamed video can't seek in Chromium and fails in Safari. At the first play `site.js` fetches the chosen file once from the same origin and plays it from a `blob:` URL; if the fetch fails, the plain sources play. Nothing is fetched before the play, nothing autoplays. The CSP gains `blob:` in `media-src` and `connect-src 'self'` (a `fetch` needs it); nothing else changes |
| Default model | The 5.6 models become the documented default (user, 2026-12-21): `claude-opus-5-6` in the quick start, the Models snippet, the user guide's profiles and `examples/settings.json`; `claude-sonnet-5-6` where a page lists Sonnet (none does today). `DEMO_MODEL`, past eval rows and test fixtures keep 5.5 |
| Cheap speed-ups (L1, L3) | Preload Inter Regular (`type="font/woff2"`); the Web UI tab's poster is set when the tab first opens |
| Check | `website-check.py` also checks `404.html` (CSP, nothing from another host, its files), the canonical URL, `og:url` and `og:image` (the file exists, is a 1200 × 630 PNG under 40 KB), the sitemap's URL, and that each Copy block holds a `<pre>`; the preview image is outside the page budget, since the page never loads it |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The Install section's steps write `~/.jharness/settings.json` with `"model": "claude"` and the guide's `claude` profile before `jharness`; the Models snippet has `"model": "claude"`. |
| AC-02 | The hero shows "Open source (MIT) · v0.0.4 preview · Linux and macOS" and starts its sub with "No shell. One typed `api`."; a threat-model link sits under the diagram. |
| AC-03 | The page, README.md, the user guide and `install.sh`'s usage lines use `https://github.com/canmogol/jharness.dev/releases/latest/download/install.sh`; no `raw.githubusercontent.com/.../install.sh` remains outside past release notes and the changelog. |
| AC-04 | The six claims say what the docs say (Design, Claims). |
| AC-05 | Each install command is in its own block with a Copy button that copies only its commands; at 1440 px no install command is clipped; `--require-attestation` doesn't break; the Ubuntu 24.04 note links the guide. |
| AC-06 | The page has Open Graph and Twitter card tags, a canonical URL and a favicon fallback; `og.png` is 1200 × 630, black and white, under 40 KB; `404.html`, `sitemap.xml` and `robots.txt` exist. |
| AC-07 | At 375 px the header scrolls away; at 768 px the toggle is on the first row; the themes grid has no empty cell and no cut name; links and buttons are 44 px tall at 375 px. |
| AC-08 | Both videos have an `aria-label`; every `<pre>` is focusable with a label; the menu's "How it works" matches its section. |
| AC-09 | `website-check.py` fails, naming the problem, on a broken `404.html`, a wrong or missing canonical, `og:url` or `og:image`, an image of the wrong size or over 40 KB, a sitemap without the URL, a Copy block without a `<pre>`, and `blob:` anywhere but `media-src`; its tests cover each case; the page stays within its budget. |
| AC-11 | Against a server that answers Range requests with 200, a played demo video seeks to 20 s in Playwright Chromium and WebKit and starts within a second; with the fetch blocked it still plays from its sources; no video file is fetched by the page's script before a play. |
| AC-12 | The page's quick start and Models snippet, the user guide's profiles and `examples/settings.json` name `claude-opus-5-6`; `SettingsTest` still parses the example. |
| AC-10 | Screenshots at 1440, 768 and 375 px in light and dark show the changes; no sideways overflow; no console error. |

## Out of scope

- Host settings (review M1, M3, L2, `www`): the user changes them in Cloudflare. M2 is solved in the page, since the host can't answer Range requests (the user, 2026-12-21).
- The live-site check and the deploy spec (proposal 8), font subsetting and a phone-width demo take: after the preview.
- L6, L10, L13 and L14.

## Dependencies and assumptions

- Merged at the 0.0.4 release: the page names v0.0.4, and the installer URL needs that release's `install.sh`.
- `docs/user-guide.md`, `README.md` and `docs/extensions.md` are the source of the copy.

## Questions

Answered by the user on 2026-12-21 (D-254, Q265): build the review's proposals 1 to 7 as listed in the Design table;
the version line names v0.0.4 since this merges at that release; host settings and proposal 8 are not in this spec.
