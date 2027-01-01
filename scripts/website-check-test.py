#!/usr/bin/env python3
"""Checks scripts/website-check.py on small repository trees (specs 207, 211, 219 and 266). Run by the lint job:
`python3 -I scripts/website-check-test.py`."""
import base64
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import struct
import unittest
import zlib

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "website-check.py")
THEMES = "assets/themes/"
CMD = "curl -fsSL https://example.com/install.sh | sh"
INLINE = 'document.documentElement.setAttribute("data-theme","dark")'

README = f"""# Project

## Install

```bash
{CMD}
```

`install.sh` checks the SHA-256, the signature where OpenSSL 3 is installed, and, when the GitHub CLI is installed and logged in, the build attestation; add
`sh -s -- --require-attestation` to install nothing without it.

## Next
"""
VERIFY = ("SHA-256 always; the release's signature too where OpenSSL 3 is installed; the build attestation too when the GitHub CLI "
          "is installed and logged in. <code>--require-attestation</code> installs nothing without the attestation.")
SCRIPT_COMMENT = "# script: SHA-256; the attestation when the GitHub CLI is installed and logged in"
REQUIRE_COMMENT = "# install nothing without the attestation"
INSTALL_EXTRA = "\n\n" + REQUIRE_COMMENT + "\n" + CMD + " -s -- --require-attestation"
APP_CSS = """:root { --bg: #fdfdfc; --fg: #1d1d1b; --dim: #6b6b66;
  --tok-keyword: #cf222e; --tok-string: #0a3069; --tok-number: #0550ae; --tok-function: #8250df; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #161615; --fg: #e8e7e3; --tok-keyword: #ff7b72; --tok-string: #a5d6ff; --tok-function: #d2a8ff; }
}
"""
WEB_DEFAULT = {"background": "#fdfdfc", "heading": "#1d1d1b", "keyword": "#cf222e", "string": "#0a3069", "function": "#8250df"}

GITHUB = {"background": "#ffffff", "heading": "#005cc5", "keyword": "#d73a49", "string": "#032f62", "function": "#6f42c1"}
DRACULA = {"background": "#282a36", "heading": "#bd93f9", "keyword": "#ff79c6", "string": "#f1fa8c", "function": "#50fa7b"}


API_MD = """# The `api` reference

## Methods

| Method | What it does |
| --- | --- |
| [`readFile(path, part?)`](#readfile) | Reads. |
| [`grep(query)`](#grep) | Searches. |
| [`tool(name, request)`](#tool) | Runs. |

### readFile

## Types

| [`notAMethod(x)`](#x) | A row outside the Methods section. |
"""
API_NAMES = ("readFile", "grep", "tool")
API_SAMPLE = 'api.grep({pattern: "TODO"});\napi.tool("maven", {op: "test"});'
API_LINK = '<a href="https://github.com/canmogol/jharness.dev/blob/master/docs/api.md">Full api reference</a>'


def api_section(names=API_NAMES, sample=API_SAMPLE, link=API_LINK, lead="<code>api.grep(query)</code>"):
    codes = " · ".join(f"<code>{n}</code>" for n in names)
    pre = "" if sample is None else f'<pre id="api-sample">{sample}</pre>'
    return f'<p>{lead}</p><ul id="api-methods"><li><h3>Files</h3><p>{codes}</p></li></ul>{pre}{link}'


def demo_video(take, attrs='muted playsinline controls preload="none"', poster=None, sources=None):
    poster = f"media/demo-{take}.webp" if poster is None else poster
    if sources is None:
        sources = f'<source src="media/demo-{take}.webm" type="video/webm"><source src="media/demo-{take}.mp4" type="video/mp4">'
    return f'<div id="panel-{take}"><video {attrs} poster="{poster}">{sources}</video></div>'


DEMO_SLOT = demo_video("tui") + demo_video("web")
MEDIA = {f"website/media/demo-{t}.{e}": b"v" for t in ("tui", "web") for e in ("webm", "mp4", "webp")}


def png(width=1200, height=630, color_type=0, pad=0):
    """A tiny PNG header with the given size and color type, padded to make the file larger."""
    ihdr = struct.pack(">IIBBBBB", width, height, 8, color_type, 0, 0, 0)
    chunk = struct.pack(">I", len(ihdr)) + b"IHDR" + ihdr + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr))
    return b"\x89PNG\r\n\x1a\n" + chunk + b"\0" * pad


HEAD_META = """<link rel="canonical" href="https://jharness.dev/">
<meta property="og:title" content="T"><meta property="og:description" content="D">
<meta property="og:url" content="https://jharness.dev/"><meta property="og:image" content="https://jharness.dev/og.png">
<meta name="twitter:card" content="summary_large_image">"""


def not_found(inline=INLINE, extra=""):
    h = base64.b64encode(hashlib.sha256(inline.encode()).digest()).decode()
    return f"""<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'sha256-{h}'; style-src 'self'">
<link rel="stylesheet" href="/style.css"><script>{inline}</script>{extra}
</head><body><a href="/">home</a></body></html>
"""


CLAUDE = "https://github.com/canmogol/jharness.dev#how-jharness-is-made"
FOOTER = (f'<footer><a href="/message-flow">JHarness message flow</a><a href="/how-its-built">How JHarness is built</a>'
          f'<a href="{CLAUDE}">Built with Claude</a></footer>')
RECORDING = {"version": "0.0.9", "flows": [{"id": "main", "steps": [{"h": "Your prompt"}, {"h": "Request 1"}]}], "pipes": [{"h": "Ready"}]}
MADE = "- On 1 January 2027 the repository held 248 specs, 280 decisions and 467 merged pull requests, since then more.\n"


def header(at="", brand="#top"):
    return (f'<header><a href="{brand}">jharness</a><ul class="menu"><li><a href="{at}#features">Features</a></li></ul>'
            '<button id="theme-toggle" hidden></button></header>')


def rows(steps):
    return "".join(f'<details class="st"><summary><b>{h}</b></summary></details>' for h in steps)


def subpage(address, title, main, head=None, foot=FOOTER, h1=None, extra_head=""):
    h = base64.b64encode(hashlib.sha256(INLINE.encode()).digest()).decode()
    meta = HEAD_META.replace('href="https://jharness.dev/"', f'href="https://jharness.dev/{address}"').replace(
        '"og:url" content="https://jharness.dev/"', f'"og:url" content="https://jharness.dev/{address}"')
    return f"""<!doctype html><html lang="en"><head><title>{title} — x</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'sha256-{h}'">
{meta}<link rel="stylesheet" href="style.css"><script>{INLINE}</script>{extra_head}</head><body>
{header("/", "/") if head is None else head}<main id="top"><h1>{h1 or title}</h1>{main}</main>{foot}</body></html>
"""


def flow_page(steps=("Your prompt", "Request 1"), pipes=("Ready",), made="JHarness 0.0.9 on Linux", main="", **more):
    return subpage("message-flow", "JHarness message flow",
                   f'<div id="steps">{rows(steps)}</div><div id="pipes">{rows(pipes)}</div><div id="made">{made}</div>{main}', **more)


def built_page(specs="248", main="", **more):
    return subpage("how-its-built", "How JHarness is built", f'<b data-figure="specs">{specs}</b><b data-figure="decisions">280</b>'
                   f'<b data-figure="merged">467</b><span data-figure="date">1 January 2027</span>{main}', **more)


def theme_li(name, c):
    rects = "".join(f'<rect class="{r}" fill="{c[r]}"/>' for r in ("background", "keyword", "string", "heading", "function"))
    return f'<li data-theme-name="{name}"><svg>{rects}</svg><span>{name}</span></li>'


def page(cmd=CMD, inline=INLINE, csp_hash=None, menu=("features", "security", "api", "reviewer", "models", "extend", "install"),
         themes=None, count=3, rules="default ask\nallow *.npmjs.org\ndeny 10.0.0.0/8\nallow pypi.org:443",
         extra_head="", extra_body="", demo_hidden=True, demo=DEMO_SLOT, csp_media="; media-src 'self'", csp_extra="",
         csp_prefix="", verify=VERIFY, head_meta=HEAD_META,
         install_extra=INSTALL_EXTRA, script_comment=SCRIPT_COMMENT, api=None, head=None, foot=FOOTER):
    if themes is None:
        themes = [("default", WEB_DEFAULT), ("dracula", DRACULA), ("github-light", GITHUB)]
    h = csp_hash or base64.b64encode(hashlib.sha256(inline.encode()).digest()).decode()
    links = "".join(f'<li><a href="#{m}">{m}</a></li>' for m in menu)
    api = api_section() if api is None else api
    sections = "".join(f'<section id="{m}">{api if m == "api" else ""}</section>'
                       for m in ("features", "security", "api", "reviewer", "models", "extend", "install"))
    lis = "".join(theme_li(n, c) for n, c in themes)
    return f"""<!doctype html><html lang="en"><head>
<meta http-equiv="Content-Security-Policy" content="{csp_prefix}default-src 'self'; script-src 'self' 'sha256-{h}'; style-src 'self'{csp_media}{csp_extra}">
{head_meta}
<link rel="stylesheet" href="style.css">
<script>{inline}</script>
<script src="site.js" defer></script>{extra_head}
</head><body>
{header() if head is None else head}<main id="top"><h1>A page</h1>
<ul class="menu">{links}</ul>
<code id="install-cmd">{cmd}</code>
<section id="demo"{' hidden' if demo_hidden else ''}>{'' if demo_hidden else demo}</section>
{sections}
<pre id="network-rules"># comment
{rules}</pre>
<h3 id="themes-title">{count} themes</h3>
<ul>{lis}</ul>
{'' if verify is None else '<p id="install-verify">' + verify + '</p>'}
<pre>{script_comment}
{cmd}{install_extra}</pre>{extra_body}
</main>{foot}</body></html>
"""


def run(tree=None, index=None, css="body{color:#000}\n"):
    base = {
        "README.md": README,
        "docs/api.md": API_MD,
        THEMES + "dracula.json": json.dumps({"name": "dracula", "colors": DRACULA}),
        THEMES + "github-light.json": json.dumps({"name": "github-light", "colors": GITHUB}),
        "assets/web/app.css": APP_CSS,
        "website/index.html": index if index is not None else page(),
        "website/style.css": css,
        "website/site.js": "// js\n",
        "website/og.png": png(),
        "website/404.html": not_found(),
        "website/sitemap.xml": "<urlset>" + "".join(f"<url><loc>https://jharness.dev/{a}</loc></url>" for a in ("", "message-flow", "how-its-built"))
                               + "</urlset>\n",
        "website/message-flow.html": flow_page(),
        "website/message-flow.json": json.dumps(RECORDING),
        "website/how-its-built.html": built_page(),
        "docs/how-its-made.md": MADE,
        "website/robots.txt": "User-agent: *\nSitemap: https://jharness.dev/sitemap.xml\n",
    }
    base.update(tree or {})
    with tempfile.TemporaryDirectory() as root:
        for name, text in base.items():
            if text is None:
                continue
            path = os.path.join(root, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            mode = "wb" if isinstance(text, bytes) else "w"
            with open(path, mode) as f:
                f.write(text)
        p = subprocess.run([sys.executable, "-I", SCRIPT, root], capture_output=True, text=True, check=False)
        return p.returncode, p.stdout


class WebsiteCheckTest(unittest.TestCase):
    def ok(self, result):
        code, out = result
        self.assertEqual(code, 0, out)
        self.assertIn("website check: ok", out)

    def fails(self, result, *parts):
        code, out = result
        self.assertEqual(code, 1, out)
        for p in parts:
            self.assertIn(p, out)

    def test_a_page_in_step_passes(self):
        self.ok(run())

    def test_a_link_without_its_section_fails(self):
        self.fails(run(index=page(extra_body='<a href="#nowhere">x</a>')), "link #nowhere has no element")

    def test_a_menu_without_a_section_fails(self):
        self.fails(run(index=page(menu=("features", "security"))), "the menu has no link to #reviewer")

    def test_an_install_command_that_drifted_fails(self):
        self.fails(run(index=page(cmd="curl -fsSL https://example.com/old.sh | sh")), "differs from README.md's")

    def test_a_readme_without_the_command_fails(self):
        self.fails(run({"README.md": "# Project\n\n## Install\n\nbrew\n"}), "README.md: no `curl ... install.sh` line")

    def test_a_theme_color_that_drifted_fails(self):
        changed = dict(DRACULA, keyword="#000000")
        index = page(themes=[("default", WEB_DEFAULT), ("dracula", changed), ("github-light", GITHUB)])
        self.fails(run(index=index), "theme dracula's keyword is #000000, its file says #ff79c6")

    def test_a_missing_theme_fails(self):
        index = page(themes=[("default", WEB_DEFAULT), ("dracula", DRACULA)], count=2)
        self.fails(run(index=index), "theme github-light is missing")

    def test_a_theme_without_a_file_fails(self):
        index = page(themes=[("default", WEB_DEFAULT), ("dracula", DRACULA), ("github-light", GITHUB), ("nord", DRACULA)], count=4)
        self.fails(run(index=index), "theme nord has no file")

    def test_a_new_theme_file_fails_until_shown(self):
        self.fails(run({THEMES + "nord.json": json.dumps({"name": "nord", "colors": DRACULA})}), "theme nord is missing")

    def test_default_not_first_fails(self):
        index = page(themes=[("dracula", DRACULA), ("default", WEB_DEFAULT), ("github-light", GITHUB)])
        self.fails(run(index=index), "the themes must start with default")

    def test_the_default_colors_follow_the_web_uis_light_default(self):
        index = page(themes=[("default", dict(WEB_DEFAULT, string="#111111")), ("dracula", DRACULA), ("github-light", GITHUB)])
        self.fails(run(index=index), "theme default's string is #111111, app.css says #0a3069")

    def test_github_lights_colors_for_default_now_fail(self):
        index = page(themes=[("default", GITHUB), ("dracula", DRACULA), ("github-light", GITHUB)])
        self.fails(run(index=index), "theme default's keyword is #d73a49, app.css says #cf222e")

    def test_a_missing_app_css_fails(self):
        self.fails(run({"assets/web/app.css": None}), "app.css")

    def test_an_attestation_claim_without_the_github_cli_fails(self):
        self.fails(run(index=page(verify="SHA-256 and build attestation checked before anything is installed.")),
                   "install-verify")

    def test_a_note_that_names_the_github_cli_but_overstates_fails(self):
        verify = "SHA-256 and build attestation always checked; the GitHub CLI is not needed."
        self.fails(run(index=page(verify=verify)), "#install-verify")

    def test_the_old_install_comment_fails(self):
        self.fails(run(index=page(script_comment="# script (checks SHA-256 + attestation)")),
                   "'# script (checks SHA-256 + attestation)'")

    def test_a_note_without_the_require_attestation_sentence_fails(self):
        verify = "SHA-256 always; the build attestation too when the GitHub CLI is installed and logged in."
        self.fails(run(index=page(verify=verify)), "#install-verify")

    def test_a_dropped_require_attestation_line_fails(self):
        self.fails(run(index=page(install_extra="")), "# install nothing without the attestation", "is missing")

    def test_attestation_elsewhere_on_the_page_fails(self):
        self.fails(run(index=page(extra_body="<p>Every build attestation is verified.</p>")),
                   "'Every build attestation is verified.'")

    def test_attestation_in_an_attribute_fails(self):
        self.fails(run(index=page(extra_body='<p title="attestation always checked">x</p>')), "attestation always checked")

    def test_a_readme_with_other_attestation_wording_fails(self):
        readme = README.replace("installed and logged in", "installed")
        self.fails(run({"README.md": readme}), "GitHub CLI is installed and logged in")

    def test_a_missing_attestation_note_fails(self):
        self.fails(run(index=page(verify=None)), "no element with id install-verify")

    def test_a_require_attestation_line_that_drifted_fails(self):
        self.fails(run(index=page(install_extra="\n" + CMD + " -s -- --require-it")), "differs from README.md's")

    def test_a_require_attestation_line_the_readme_lacks_fails(self):
        readme = README.replace("`sh -s -- --require-attestation`", "nothing")
        self.fails(run({"README.md": readme}), "--require-attestation")

    def test_a_commented_out_root_in_app_css_is_skipped(self):
        css = "/* old: :root { --bg: #ffffff; --fg: #000000; --tok-keyword: #d73a49; --tok-string: #032f62;\n" \
              "   --tok-function: #6f42c1; } */\n" + APP_CSS
        self.ok(run({"assets/web/app.css": css}))

    def test_a_missing_app_css_variable_fails(self):
        css = APP_CSS.replace("--tok-string: #0a3069; ", "")
        self.fails(run({"assets/web/app.css": css}),
                   "app.css: --tok-string is missing from its first :root")

    def test_an_outside_background_attribute_fails(self):
        self.fails(run(index=page(extra_body='<table background="https://evil.example/bg.png"></table>')),
                   "background=\"https://evil.example/bg.png\"> loads from another host")

    def test_an_outside_imagesrcset_fails(self):
        self.fails(run(index=page(extra_head='<link rel="preload" as="image" imagesrcset="https://evil.example/a.png 1x">')),
                   "imagesrcset", "loads from another host")

    def test_an_outside_ping_fails(self):
        self.fails(run(index=page(extra_body='<a href="https://github.com/x" ping="https://track.example/p">x</a>')),
                   "ping=\"https://track.example/p\"> loads from another host")

    def test_a_meta_refresh_to_another_host_fails(self):
        self.fails(run(index=page(extra_head='<meta http-equiv="refresh" content="0; url=https://evil.example/">')),
                   "meta refresh")

    def test_any_meta_refresh_fails(self):
        self.fails(run(index=page(extra_head='<meta http-equiv="Refresh" content="5">')), "meta refresh")

    def test_a_repeated_csp_directive_fails(self):
        self.fails(run(index=page(csp_prefix="default-src *; ")), "default-src appears more than once")

    def test_a_star_in_any_directive_fails(self):
        self.fails(run(index=page(csp_extra="; img-src *")), "img-src allows *")

    def test_an_outside_svg_image_fails(self):
        self.fails(run(index=page(extra_body='<svg><image href="https://evil.example/x.png"/></svg>')),
                   "https://evil.example/x.png\"> loads from another host")

    def test_an_outside_svg_use_fails(self):
        self.fails(run(index=page(extra_body='<svg><use xlink:href="//evil.example/s.svg#a"/></svg>')),
                   "loads from another host")

    def test_a_local_svg_use_fragment_passes(self):
        self.ok(run(index=page(extra_body='<svg><use href="#themes-title"/></svg>')))

    def test_a_wrong_theme_count_fails(self):
        self.fails(run(index=page(count=17)), "the page shows 3 themes")

    def test_a_bad_rule_fails(self):
        self.fails(run(index=page(rules="default maybe\nallow a b")), "'default maybe' isn't a rule", "'allow a b' isn't a rule")

    def test_an_outside_script_fails(self):
        self.fails(run(index=page(extra_head='<script src="https://cdn.example.com/x.js"></script>')),
                   "loads from another host")

    def test_an_outside_stylesheet_fails(self):
        self.fails(run(index=page(extra_head='<link rel="stylesheet" href="//fonts.example.com/css">')),
                   "loads from another host")

    def test_an_outside_font_in_css_fails(self):
        css = '@font-face{font-family:X;src:url("https://fonts.example.com/x.woff2")}\n'
        self.fails(run(css=css), "url https://fonts.example.com/x.woff2 loads from another host")

    def test_an_outside_import_fails(self):
        self.fails(run(css='@import "https://example.com/a.css";\n'), "loads from another host")

    def test_an_outside_image_fails(self):
        self.fails(run(index=page(extra_body='<img src="http://example.com/a.png" alt="">')), "loads from another host")

    def test_a_plain_outside_link_passes(self):
        self.ok(run(index=page(extra_body='<a href="https://github.com/x">GitHub</a>')))

    def test_a_missing_local_file_fails(self):
        self.fails(run({"website/site.js": None}), "site.js doesn't exist")

    def test_inline_styles_and_handlers_fail(self):
        self.fails(run(index=page(extra_body='<p style="color:red" onclick="x()">x</p>')),
                   "inline style on <p>", "inline handler onclick")

    def test_an_iframe_fails(self):
        self.fails(run(index=page(extra_body='<iframe src="a.html"></iframe>')), "<iframe> isn't allowed")

    def test_a_stale_csp_hash_fails(self):
        stale = base64.b64encode(hashlib.sha256(b"old").digest()).decode()
        self.fails(run(index=page(csp_hash=stale)), "isn't in the CSP's script-src", "matches no inline script")

    def test_an_outside_host_in_the_csp_fails(self):
        self.fails(run(index=page(csp_extra="; font-src 'self' https://fonts.example.com")),
                   "font-src allows https://fonts.example.com")

    def test_unsafe_inline_in_the_csp_fails(self):
        self.fails(run(index=page(csp_extra="; img-src 'unsafe-inline'")), "allows 'unsafe-inline'")

    def test_a_shown_demo_without_videos_fails(self):
        self.fails(run(index=page(demo_hidden=False)), "the demo slot is shown but")

    def test_a_hidden_demo_with_videos_fails(self):
        tree = {"website/media/demo-tui.webm": b"v", "website/media/demo-web.webm": b"v"}
        self.fails(run(tree), "exist but the demo slot is hidden")

    def test_a_shown_demo_with_videos_passes(self):
        self.ok(run(MEDIA, index=page(demo_hidden=False)))

    # Spec 208 (D-237, D-238): the shown slot's files, sizes and video elements, and the CSP's media-src.
    def test_a_shown_demo_without_its_mp4_and_poster_fails(self):
        tree = {"website/media/demo-tui.webm": b"v", "website/media/demo-web.webm": b"v"}
        self.fails(run(tree, index=page(demo_hidden=False)), "website/media/demo-tui.mp4 is missing",
                   "website/media/demo-web.webp is missing")

    def test_videos_over_their_limit_fail(self):
        tree = dict(MEDIA, **{"website/media/demo-web.webm": b"0" * 800_000, "website/media/demo-web.mp4": b"0" * 700_001})
        self.fails(run(tree, index=page(demo_hidden=False)), "demo-web.webm and .mp4 are 1500001 bytes together, over 1500000")

    def test_videos_at_their_limit_pass(self):
        tree = dict(MEDIA, **{"website/media/demo-web.webm": b"0" * 800_000, "website/media/demo-web.mp4": b"0" * 700_000})
        self.ok(run(tree, index=page(demo_hidden=False)))

    def test_a_poster_over_60_kb_fails(self):
        tree = dict(MEDIA, **{"website/media/demo-tui.webp": b"0" * 60_001})
        self.fails(run(tree, index=page(demo_hidden=False)), "demo-tui.webp is 60001 bytes, over 60000")

    def test_an_autoplaying_video_fails(self):
        demo = demo_video("tui", 'muted playsinline controls autoplay preload="none"') + demo_video("web")
        self.fails(run(MEDIA, index=page(demo_hidden=False, demo=demo)), "the tui video autoplays")

    def test_a_video_without_controls_or_preload_none_fails(self):
        demo = demo_video("tui", 'muted playsinline preload="auto"') + demo_video("web")
        self.fails(run(MEDIA, index=page(demo_hidden=False, demo=demo)), "the tui video lacks controls",
                   'the tui video needs preload="none"')

    def test_a_wrong_poster_fails(self):
        demo = demo_video("tui") + demo_video("web", poster="media/demo-tui.webp")
        self.fails(run(MEDIA, index=page(demo_hidden=False, demo=demo)), "the web video's poster isn't media/demo-web.webp")

    def test_the_mp4_before_the_webm_fails(self):
        swapped = '<source src="media/demo-tui.mp4" type="video/mp4"><source src="media/demo-tui.webm" type="video/webm">'
        demo = demo_video("tui", sources=swapped) + demo_video("web")
        self.fails(run(MEDIA, index=page(demo_hidden=False, demo=demo)), "the tui video's sources must be the WebM, then the MP4")

    def test_a_panel_without_its_video_fails(self):
        self.fails(run(MEDIA, index=page(demo_hidden=False, demo=demo_video("tui"))), "#panel-web needs exactly one <video>")

    def test_a_shown_demo_without_media_src_fails(self):
        self.fails(run(MEDIA, index=page(demo_hidden=False, csp_media="")), "the CSP's media-src must be 'self', or 'self' blob:")

    # Spec 219 (D-254): link previews, the canonical URL, the sitemap, Copy blocks and the 404 page.
    def test_a_missing_canonical_fails(self):
        self.fails(run(index=page(head_meta=HEAD_META.replace('<link rel="canonical" href="https://jharness.dev/">', ""))),
                   'needs exactly one <link rel="canonical" href="https://jharness.dev/">')

    def test_another_canonical_fails(self):
        meta = HEAD_META.replace('href="https://jharness.dev/"', 'href="https://example.com/"')
        self.fails(run(index=page(head_meta=meta)), "found ['https://example.com/']")

    def test_a_wrong_og_url_or_image_fails(self):
        meta = HEAD_META.replace('og:url" content="https://jharness.dev/"', 'og:url" content="https://jharness.dev/x"')
        meta = meta.replace("https://jharness.dev/og.png", "https://cdn.example/og.png")
        self.fails(run(index=page(head_meta=meta)), '<meta property="og:url"> must be', '<meta property="og:image"> must be')

    def test_missing_preview_tags_fail(self):
        meta = HEAD_META.replace('<meta property="og:title" content="T">', "").replace("summary_large_image", "summary")
        self.fails(run(index=page(head_meta=meta)), '<meta property="og:title"> is missing', '"twitter:card"> must be')

    def test_a_missing_preview_image_fails(self):
        self.fails(run({"website/og.png": None}), "website/og.png is missing")

    def test_a_preview_image_of_the_wrong_size_fails(self):
        self.fails(run({"website/og.png": png(1200, 600)}), "website/og.png is 1200 x 600, not 1200 x 630")

    def test_a_colour_preview_image_fails(self):
        self.fails(run({"website/og.png": png(color_type=2)}), "website/og.png isn't greyscale")

    def test_a_preview_image_that_isnt_a_png_fails(self):
        self.fails(run({"website/og.png": b"GIF89a" + b"0" * 40}), "website/og.png isn't a PNG")

    def test_a_preview_image_over_40_kb_fails(self):
        self.fails(run({"website/og.png": png(pad=41_000)}), "website/og.png is", "over 40960")

    def test_the_preview_image_is_outside_the_page_budget(self):
        tree = {"website/og.png": png(pad=40_000), "website/fonts/a.woff2": b"0" * (370 * 1024)}
        self.ok(run(tree))

    def test_a_sitemap_without_the_url_fails(self):
        self.fails(run({"website/sitemap.xml": "<urlset></urlset>\n"}), "website/sitemap.xml doesn't say")

    def test_a_missing_robots_txt_fails(self):
        self.fails(run({"website/robots.txt": None}), "website/robots.txt is missing")

    def test_a_copy_button_without_a_pre_fails(self):
        body = '<div class="code"><button data-copy>Copy</button></div>'
        self.fails(run(index=page(extra_body=body)), "a Copy button (data-copy) has no <pre> beside it")

    def test_a_copy_button_beside_its_pre_passes(self):
        body = '<div class="code"><pre>brew install x</pre><button data-copy>Copy</button></div>'
        self.ok(run(index=page(extra_body=body)))

    def test_a_missing_404_page_fails(self):
        self.fails(run({"website/404.html": None}), "website/404.html is missing")

    def test_a_404_page_loading_from_another_host_fails(self):
        self.fails(run({"website/404.html": not_found(extra='<script src="https://cdn.example/x.js"></script>')}),
                   "website/404.html", "loads from another host")

    def test_a_404_page_with_a_stale_hash_fails(self):
        page404 = not_found().replace("<script>" + INLINE, "<script>" + INLINE + ";")
        self.fails(run({"website/404.html": page404}), "website/404.html", "isn't in the CSP's script-src")

    def test_a_404_page_with_a_missing_file_fails(self):
        self.fails(run({"website/404.html": not_found(extra='<link rel="icon" href="/nope.ico">')}),
                   "website/404.html", "/nope.ico doesn't exist")

    def test_blob_in_media_src_passes(self):
        self.ok(run(MEDIA, index=page(demo_hidden=False, csp_media="; media-src 'self' blob:")))

    def test_blob_outside_media_src_fails(self):
        self.fails(run(index=page(csp_extra="; img-src 'self' blob:")), "img-src allows blob:")

    def test_media_src_with_more_than_blob_fails(self):
        self.fails(run(MEDIA, index=page(demo_hidden=False, csp_media="; media-src 'self' blob: data:")),
                   "media-src allows data:")

    def test_a_poster_set_when_the_tab_opens_passes(self):
        demo = demo_video("tui") + demo_video("web").replace(' poster="', ' data-poster="')
        self.ok(run(MEDIA, index=page(demo_hidden=False, demo=demo)))

    def test_the_page_budget_fails_over_150_kb(self):
        self.fails(run({"website/big.js": "x" * (150 * 1024)}), "without fonts, over the 153600-byte budget")

    def test_the_total_budget_counts_fonts(self):
        tree = {"website/fonts/a.woff2": b"0" * (300 * 1024), "website/fonts/b.woff2": b"0" * (100 * 1024)}
        code, out = run(tree)
        self.assertEqual(code, 1, out)
        self.assertIn("with fonts, over the 409600-byte budget", out)
        self.assertNotIn("without fonts", out)

    def test_media_is_left_to_its_own_limits(self):
        tree = dict(MEDIA, **{"website/media/demo-tui.webm": b"0" * (500 * 1024)})
        self.ok(run(tree, index=page(demo_hidden=False)))

    def test_the_menu_needs_the_api_section(self):
        self.fails(run(index=page(menu=("features", "security", "reviewer", "models", "extend", "install"))),
                   "the menu has no link to #api")

    def test_an_api_name_docs_api_md_lacks_fails(self):
        self.fails(run(index=page(api=api_section(names=API_NAMES + ("readFiles",)))),
                   "api method 'readFiles' isn't in docs/api.md")

    def test_a_method_missing_from_the_page_fails(self):
        self.fails(run(index=page(api=api_section(names=("readFile", "grep")))),
                   "api method tool from docs/api.md is missing from #api-methods")

    def test_a_new_method_in_docs_api_md_fails_until_shown(self):
        doc = API_MD.replace("| [`tool(", "| [`stat(path)`](#stat) | Stats. |\n| [`tool(")
        self.fails(run({"docs/api.md": doc}), "api method stat from docs/api.md is missing from #api-methods")

    def test_a_method_shown_twice_fails(self):
        self.fails(run(index=page(api=api_section(names=API_NAMES + ("grep",)))), "api method grep is shown twice")

    def test_a_row_outside_the_methods_table_is_no_method(self):
        self.fails(run(index=page(api=api_section(names=API_NAMES + ("notAMethod",)))),
                   "api method 'notAMethod' isn't in docs/api.md")

    def test_a_sample_calling_an_unknown_method_fails(self):
        self.fails(run(index=page(api=api_section(sample='api.runShell("ls");'))),
                   "api.runShell isn't a method in docs/api.md")

    def test_a_lead_calling_an_unknown_method_fails(self):
        self.fails(run(index=page(api=api_section(lead="<code>api.help(name)</code>"))),
                   "api.help isn't a method in docs/api.md")

    def test_another_link_ending_in_docs_api_md_fails(self):
        link = '<a href="https://example.com/fork/docs/api.md">Full api reference</a>'
        self.fails(run(index=page(api=api_section(link=link))),
                   "#api has no link to https://github.com/canmogol/jharness.dev/blob/master/docs/api.md")

    def test_a_missing_sample_fails(self):
        self.fails(run(index=page(api=api_section(sample=None))), "no element with id api-sample")

    def test_a_missing_api_list_fails(self):
        self.fails(run(index=page(api='<pre id="api-sample"></pre>' + API_LINK)), "no element with id api-methods")

    def test_no_link_to_the_reference_fails(self):
        self.fails(run(index=page(api=api_section(link=""))), "#api has no link to https://github.com/canmogol/jharness.dev/blob/master/docs/api.md")

    def test_a_missing_docs_api_md_fails(self):
        self.fails(run({"docs/api.md": None}), "docs/api.md: missing")

    def test_a_missing_page_fails(self):
        self.fails(run({"website/index.html": None}), "website/index.html is missing")

    # Spec 266: the other two pages.

    def flow(self, *parts, **more):
        self.fails(run({"website/message-flow.html": flow_page(**more)}), "website/message-flow.html", *parts)

    def built(self, *parts, **more):
        self.fails(run({"website/how-its-built.html": built_page(**more)}), "website/how-its-built.html", *parts)

    def test_a_missing_new_page_fails(self):
        self.fails(run({"website/message-flow.html": None}), "website/message-flow.html is missing")
        self.fails(run({"website/how-its-built.html": None}), "website/how-its-built.html is missing")

    def test_the_general_rules_hold_on_a_new_page(self):
        for body, said in (('<img src="https://cdn.example/x.png">', "loads from another host"), ('<p style="color:red">x</p>', "inline style"),
                           ('<p onclick="x()">x</p>', "inline handler"), ('<script>alert(1)</script>', "isn't in the CSP's script-src"),
                           ('<img src="gone.png">', "gone.png doesn't exist"), ('<a href="#gone">x</a>', "link #gone has no element"),
                           ('<h1>Two</h1>', "needs exactly one <h1>, has 2")):
            self.flow(said, main=body)
            self.built(said, main=body)

    def test_a_link_to_another_page_needs_its_section(self):
        self.ok(run({"website/message-flow.html": flow_page(main='<a href="/#features">x</a><a href="/how-its-built#top">y</a>')}))
        self.flow("link /#gone has no element with id 'gone'", main='<a href="/#gone">x</a>')
        self.flow("link /gone leads to no page", main='<a href="/gone">x</a>')

    def test_a_title_that_changed_fails(self):
        self.flow("must say 'JHarness message flow'", h1="The message flow")

    def test_a_header_of_its_own_fails(self):
        self.flow("its <header> isn't the main page's", head=header("/", "/").replace("Features", "What"))
        self.flow("needs exactly one <header>", head="")

    def test_a_footer_of_its_own_fails(self):
        self.built("its <footer> isn't the main page's", foot=FOOTER.replace("Built with", "Made by"))

    def test_a_footer_without_the_pages_or_claude_fails(self):
        foot = FOOTER.replace("/message-flow", "/").replace("#how-jharness-is-made", "")
        self.fails(run(index=page(foot=foot)), "website/index.html: the footer has no link to /message-flow", f"the footer has no link to {CLAUDE}")

    def test_the_wrong_canonical_on_a_new_page_fails(self):
        text = flow_page().replace('rel="canonical" href="https://jharness.dev/message-flow"', 'rel="canonical" href="https://jharness.dev/"')
        self.fails(run({"website/message-flow.html": text}), "needs exactly one <link rel=\"canonical\" href=\"https://jharness.dev/message-flow\">")

    def test_a_sitemap_without_a_new_page_fails(self):
        self.fails(run({"website/sitemap.xml": "<urlset><url><loc>https://jharness.dev/</loc></url></urlset>\n"}), "jharness.dev/message-flow</loc>")

    def test_steps_that_arent_the_recordings_fail(self):
        self.flow("#steps isn't what message-flow.json has", steps=("Your prompt",))
        self.flow("#pipes isn't what message-flow.json has", pipes=("Ready", "Job"))

    def test_another_version_than_the_recordings_fails(self):
        self.flow("doesn't name the version of the recording, 0.0.9", made="JHarness 0.0.90 on Linux")

    def test_a_missing_or_large_recording_fails(self):
        self.fails(run({"website/message-flow.json": None}), "website/message-flow.json is missing")
        big = json.dumps({**RECORDING, "strings": ["x" * (1024 * 1024)]})
        self.fails(run({"website/message-flow.json": big}), "over 1048576")

    def test_a_recording_under_its_limit_is_outside_the_page_budget(self):
        self.ok(run({"website/message-flow.json": json.dumps({**RECORDING, "strings": ["x" * (900 * 1024)]})}))

    def test_a_pages_own_files_count_for_it_alone(self):
        code, out = run({"website/message-flow.js": "x" * (150 * 1024)})
        self.assertEqual(code, 1, out)
        self.assertIn("website/message-flow.html: ", out)
        self.assertNotIn("website/index.html: ", out)

    def test_something_private_in_any_file_fails(self):
        for text, what in (("/home/ann/src", "a home folder"), ("/Users/ann/x", "a home folder"), ("ann@mail.example.org", "an e-mail address"),
                           ("sk-ant-api03-abcdefgh", "a key"), ("ghp_" + "a1" * 12, "a token"), ("box.tail1a2b3.ts.net", "a machine's name")):
            for where in ("message-flow.json", "message-flow.html", "site.js"):
                tree = {"message-flow.json": json.dumps({**RECORDING, "strings": [text]}), "message-flow.html": flow_page(main=f"<p>{text}</p>"),
                        "site.js": f"// {text}\n"}
                self.fails(run({"website/" + where: tree[where]}), f"website/{where}: holds {what}")

    def test_something_private_is_found_wherever_it_begins(self):
        for value, what in (("/home/ann", "a home folder"), ("ann@mail.example.org", "an e-mail address"), ("sk-ant-api03-abcdefgh", "a key"),
                            ("ghp_" + "a1" * 12, "a token"), ("nas.local", "a machine's name"), ("203.1.113.77", "a network address")):
            for before in (" ", "\n", "\t", '"', "\\n", "\x1b[1m"):
                text = f"x{before}{value}\ty"
                for held in (text, json.dumps({"output": text}), json.dumps({"event": json.dumps({"output": text})})):
                    self.fails(run({"website/message-flow.json": json.dumps({**RECORDING, "strings": [held]})}), f"website/message-flow.json: holds {what}")
        self.fails(run({"website/message-flow.html": flow_page(main="<p>ann&#64;mail.example.org</p>")}), "website/message-flow.html: holds an e-mail address")

    def test_the_rarer_private_kinds_are_found(self):
        for value, what in (("/home/you.smith/x", "a home folder"), ("/home/you-x", "a home folder"), ("cwd /root", "a home folder"), ("/root/x", "a home folder"),
                            ("npm_" + "a1B2" * 9, "a token"), ("glpat-abcdefghij1234567890", "a token"), ("192.168.1.23", "a network address"),
                            ("104.18.19.12:443", "a network address")):
            self.fails(run({"website/message-flow.json": json.dumps({**RECORDING, "strings": [value]})}), f"holds {what}")

    def test_a_recording_of_another_shape_is_said(self):
        for data in ("{}", "null", "[]", json.dumps({**RECORDING, "flows": []}), json.dumps({**RECORDING, "pipes": None}), "{", json.dumps({**RECORDING, "flows": [{}]})):
            self.fails(run({"website/message-flow.json": data}), "website/message-flow.json isn't a recording")

    def test_what_looks_private_and_isnt_passes(self):
        text = ("/home/you/shop /home/you. node@22 you@example.com @types/node /home/ sk-1 127.0.0.1:80 192.0.2.1 /srv/root/x npm_config_cache 1.2.3 "
                "/home/you\\n")
        self.ok(run({"website/message-flow.json": json.dumps({**RECORDING, "strings": [text]})}))

    def test_a_script_that_writes_html_or_runs_text_fails(self):
        for code, said in (("a.innerHTML = b;", "puts text into the page as HTML"), ("a.insertAdjacentHTML('x', b);", "puts text into the page as HTML"),
                           ("document.write(b);", "puts text into the page as HTML"), ("a.setHTMLUnsafe(b);", "puts text into the page as HTML"),
                           ('a["inner" + "HTML"] = b;', "puts text into the page as HTML"), ("eval(b);", "makes code of text"), ("new Function(b);", "makes code of text"),
                           ('fetch("https://x.example/");', "names another host"), ("fetch('//x.example/');", "names another host")):
            self.fails(run({"website/message-flow.js": "// js\n" + code}), "website/message-flow.js:2", said)

    def test_figures_that_arent_the_documents_fail(self):
        self.built("aren't those of docs/how-its-made.md", specs="249")
        self.fails(run({"docs/how-its-made.md": "# How\n"}), "docs/how-its-made.md: no sentence")

    def test_what_the_page_leaves_out_fails(self):
        for text, said in (("capped at $5", "a price"), ("a budget for each month", "a price"), ("a MacBook", "a machine of ours"), ("a Mac M4", "a machine of ours"), ("runs Claude Opus", "a model's version"),
                           ("runs claude-opus-5-6", "a model's version")):
            self.built("names " + said, main=f"<p>{text}</p>")
        self.built("names a machine of ours", main='<p title="Our Mac Studio">a Mac</p>')
        self.ok(run({"website/how-its-built.html": built_page(main="<p>a Mac, Claude, a limit</p>")}))

    def test_an_outside_url_in_another_style_sheet_fails(self):
        self.fails(run({"website/pages.css": 'a{background:url("https://x.example/a.png")}'}), "website/pages.css:1: url https://x.example/a.png loads")


if __name__ == "__main__":
    unittest.main()
