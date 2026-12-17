# Spec 207 — The jharness.dev website

Status: Draft · Phase: After v0.1 · Created: 2026-12-17

## Summary

https://jharness.dev is a placeholder. This spec adds a one-page site to `website/`, built from the design the user
agreed on 2026-12-17: plain static files (HTML, CSS, a little JavaScript), no build step and no server-side code. It is
black and white, follows the visitor's light or dark setting, has an icon to switch, and has a menu that scrolls to
each section. It is written for software engineers, with little text. A check in CI keeps the page's facts (install
command, themes, links) in step with the repository.

## Roadmap items

- The jharness.dev website: one static page in `website/` (HTML, CSS, a little JavaScript, no build), black and white with light and dark, sections for the binary, sandboxing, the proxy, the reviewer, models, extensions and themes, kept in step with the repository by a CI check (spec 207)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A software engineer who lands on jharness.dev sees in a minute what JHarness is, why it is safe to run, and how to install it | User, 2026-12-17 |
| — | A visitor reads the page in light or dark, as their computer is set, and can switch with one click | User, 2026-12-17 |

## Design

| Part | Choice |
| --- | --- |
| Files | `website/index.html`, `website/style.css`, `website/site.js`, `website/favicon.svg`; fonts under `website/fonts/` (see Q-1) |
| Sections | Header (name, menu, GitHub, theme icon); hero (one line, one sentence, the install command with Copy, Get started); What you get (9 tiles); How a step runs (one row: model → isolate → api → permission → reviewer → OS sandbox or egress proxy) with the four security notes and a `network.rules` example; Reviewer (Laya, Jev); Models; Make it yours (8 tiles, agent-written functions, the 17 themes in their colors); Install; footer |
| Menu | Features, Security, Reviewer, Models, Extend, Install: `href="#id"` links; smooth scrolling unless the visitor asks for reduced motion; it stays at the top and wraps on a phone |
| Light and dark | CSS custom properties for the black-and-white palette; `prefers-color-scheme` picks the first one; the icon (sun or moon, a real `<button>` with `aria-label`) sets `data-theme` on `<html>`; a small inline script in `<head>` applies a stored choice before the first paint, so the page never flashes the other theme (see Q-2) |
| Copy | The install command's button copies it with the Clipboard API and says "Copied"; without the API the command stays selectable |
| Facts | Taken from `README.md`, `docs/user-guide.md` and `examples/`: the install URL is the raw GitHub `scripts/install.sh`; the themes and their colors come from `jharness-config/.../themes/*.json` |
| Links | GraalVM Native Image, GraalVM sandboxing, bubblewrap, Laya on Hugging Face, the user guide's reviewer section for Jev, and the repository's examples, user guide, changelog, threat model and license |
| No third parties | The page loads nothing from another host: no fonts, scripts, analytics or images from elsewhere; a Content-Security-Policy `<meta>` says `default-src 'self'` with the inline script's hash |
| Video slot | An empty place under the hero for spec 208's video: hidden until `website/media/demo.webm` exists, so the page works without it |
| Size | The whole page under 150 KB without fonts and under 400 KB with them; no image but the favicon (spec 208's video and poster have their own limits) |
| Accessible | Text 4.5:1 in both themes; real buttons and links; visible focus; works at 360 px wide; `lang="en"` |
| Check | `scripts/website-check.py` (Python standard library) in CI's lint job: every `#id` link has its section; the install command equals the README's; the theme names and colors equal the theme files; no `src` or `href` loads from another host but plain links; the CSP hash matches the inline script; the size budget holds. Its tests run beside it |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `website/` holds the page's files and nothing that needs a build; opening `index.html` from disk shows the whole page. |
| AC-02 | The page has the sections and menu in the design table; each menu link scrolls to its section; with reduced motion the jump is instant. |
| AC-03 | The first view follows the visitor's light or dark setting; the icon switches it and its label says which way; the page never paints the other theme first. |
| AC-04 | The install command, the `network.rules` example, the modes, the reviewer, the providers, the extensions and the themes match the repository's docs and files; `website-check.py` fails, naming the difference, when the install command, a theme or its colors, or a section anchor drift. |
| AC-05 | The page loads nothing from another host, and its CSP allows only its own files and the hashed inline script; the check fails on any outside `src`, stylesheet or font. |
| AC-06 | Text passes 4.5:1 in both themes, every control is a real button or link with a visible focus, and the page works from 360 px wide to 1440 px. |
| AC-07 | The size budget holds and is checked. |
| AC-08 | `website-check.py` and its tests run in CI's lint job; a change under `website/` triggers CI. |
| AC-09 | A browser check of the page, light and dark, at 360, 768 and 1440 px, in Chrome, Firefox and Safari, on request and before release (never in CI), is in `docs/manual-checks.md`; `README.md` links the site; the roadmap row is ticked. |

## Out of scope

- Publishing the site: where jharness.dev is served from and how `website/` gets there (see Q-3).
- More than one page, a blog, docs pages, search or a version switcher: the docs stay in the repository.
- Analytics, cookies, forms or anything that sends the visitor's data anywhere.
- A terminal screenshot or recording: a later spec if wanted.

## Dependencies and assumptions

- The design canvas of 2026-12-17 is the reference for layout and copy.
- No new dependency: the check is Python standard library, the page is hand-written HTML, CSS and JavaScript.
- Article IX (Native Image) doesn't apply: nothing here reaches the binary.

## Open questions

- Q-1: Fonts. The design uses Inter and JetBrains Mono. Recommended: ship both as WOFF2 files in `website/fonts/` (both under the SIL Open Font License, its text beside them), so the page loads nothing from Google. Other options: the system's own fonts (smallest, looks a little different per OS), or Google Fonts (a request to Google on every visit).
- Q-2: Remembering the switch. Recommended: keep the visitor's choice in `localStorage`, so it holds on their next visit; nothing leaves the browser. Other option: only for the open page, back to the computer's setting next time.
- Q-3: Publishing. Recommended: out of this spec; it only adds the files. Say where jharness.dev is served from (GitHub Pages, Cloudflare Pages, another host) and a later spec adds the deploy workflow. Other option: include a GitHub Pages workflow that publishes `website/` on every merge to master.
