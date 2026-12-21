# Plan 219 — Website fixes before the preview

Spec: `spec.md` · Status: Done · Created: 2026-12-21

## Approach

- Hero: the sub gains "No shell. One typed `api`." first; a `.status` line under it. The header's GitHub link and
  toggle move into one `.head-end` group; below 900 px the menu takes its own row, under 640 px the header is static.
- Install: `.install` becomes a grid of `.code` blocks (a `<pre>` and a Copy button each). `site.js` wires every
  `[data-copy]` button: it copies its block's `<pre>` without the `.c` comment spans. The comment lines stay in the
  `<pre>`, so the check's attestation wording is unchanged.
- Head: canonical, Open Graph and Twitter tags, `favicon.ico` before the SVG, a preload of Inter Regular. The inline
  script is unchanged, so the CSP hash stays.
- `og.png` and `favicon.ico` are made once with Playwright from small HTML files in the scratch folder (the page's
  own fonts and colours), then ffmpeg to an 8-bit grey PNG; only the output files go into `website/`.
- Video seeking: on a video's first `play` event `site.js` pauses it, removes its `<source>`s and calls `load()` (which stops the streamed request), fetches the first source the browser can play, and sets `src` to a `blob:` URL; on a failed fetch it puts the sources back and plays them. CSP: `media-src 'self' blob:`, `connect-src 'self'`.
- `404.html` uses root paths (`/style.css`), the same CSP and the same inline script.
- The check: a `head_problems` function (canonical, `og:url`, `og:image` file and PNG size, sitemap), `404.html`
  through the same load and CSP checks (paths starting `/` resolve inside `website/`), `rel="canonical"` allowed as the
  only outside `href` on a `<link>`, and the Web UI video's poster may be `data-poster`. `og.png` has its own 40 KB
  limit and is outside the page budget.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Static files and a lint script; nothing joins the binary | Yes |
| II Host owns side effects | No product change | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No product process; the check is a CI script | Yes |
| V Proxy | No product network change; the page still loads nothing from another host | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | The installer still checks the SHA-256 and the attestation; only its download URL changes | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency added | Yes |
| X Tested | Each new check rule has a case | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Page | `website/index.html`, `website/style.css`, `website/site.js`, `website/404.html`, `website/og.png`, `website/favicon.ico`, `website/sitemap.xml`, `website/robots.txt` |
| Installer URL | `README.md`, `docs/user-guide.md`, `scripts/install.sh` (comments) |
| Check | `scripts/website-check.py`, `scripts/website-check-test.py` |
| Docs | `docs/testing/README.md`, `docs/testing/manual-checks.md`, `product/decisions.md` (D-254, Q265), `product/roadmap.md` |

## Checks

- [x] `python3 -I scripts/website-check-test.py && python3 -I scripts/website-check.py .`
- [x] `ruff check scripts/website-check.py scripts/website-check-test.py`
- [x] `python3 -I scripts/testing-docs-check-test.py && python3 -I scripts/testing-docs-check.py .`
- [x] Playwright Chromium and WebKit against `python3 -m http.server` (it answers Range with 200, like the host): seek to 20 s after play, the fetch blocked, no fetch before play
- [x] Playwright Chromium, served locally: 1440, 768 and 375 px, light and dark; no sideways overflow, no console error, no outside request
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| The page names v0.0.4 and the release URL before 0.0.4 exists | The PR merges at the 0.0.4 release, as its body says |
| A host serves its own `robots.txt` or 404 page | Accepted: the files are right for a plain static host; the host settings are the user's |
| A pasted settings heredoc overwrites an existing `settings.json` | The step is for a fresh install; its comment says "a new settings file" |
