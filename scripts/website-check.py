#!/usr/bin/env python3
"""Keeps the pages of jharness.dev in website/ in step with the repository (spec 207, D-236; spec 211; spec 219, D-254; spec 266, D-319).

Fails, naming the difference, when one of these holds. On every page (PAGES):
- a `#id` link has no element with that id, also one to another page (`/#id`), or a link within the site leads nowhere;
- the page loads anything from another host: a `src`, `poster`, `srcset`, `data` or `background` on any element, an
  `href` or `xlink:href` on anything but `<a>` and `<area>` (`<link>`, SVG `<image>` and `<use>` included),
  `imagesrcset` on `<link>`, `ping` on `<a>` or `<area>`, a CSS `url()` or `@import`; or has an iframe, object,
  embed, form, base, inline style, inline event handler or `<meta http-equiv="refresh">`;
- a local file the page loads is missing;
- the Content-Security-Policy `<meta>` isn't `default-src 'self'` with only 'self', 'none' and the inline scripts'
  sha256 hashes, names a directive twice (browsers obey the first), or a hash doesn't match an inline script;
- the canonical URL, the link-preview tags or the sitemap's entry are missing or wrong, or there isn't exactly one <h1>, which on the new pages
  is the page's title;
- the header or the footer isn't the main page's, or the footer lacks a link to one of the pages or to the README's section on Claude;
- a script of the site puts text into a page as HTML, makes code of text, or names another host;
- a file of the site holds something private (PRIVATE): a home folder but /home/you, an e-mail address, a key, a token;
- the page is over 150 KB without fonts, or over 400 KB with them (480 on the new pages). What belongs to another page (`own`) isn't counted; media/ has spec 208's own
  limits, og.png its own, and the recording of the message flow at most 1 MB.
On the message flow's page: its steps aren't those of the recording's first scenario, or its pipes'. On "How JHarness is built": a figure isn't the
one in docs/how-its-made.md, or it names a price, a machine of ours or a model's version.
On the main page:
- the menu lacks one of its sections;
- the install command on the page differs from the README's (its Install section's `curl ... install.sh` line);
- the themes differ from the built-in ones: `default` first, then each theme file in
  assets/themes/, with its background, heading, keyword, string and
  function colors (the default theme has no file: its colors are the Web UI's light default, the first `:root` of
  assets/web/app.css); the "N themes" heading counts them;
- the page's words on the build attestation drift: #install-verify must be exactly VERIFY_TEXT; the Install block must
  hold SCRIPT_COMMENT, REQUIRE_COMMENT and the README's command with ` -s -- --require-attestation`; any other text
  or attribute that mentions the attestation fails; and README.md's Install section must still say README_WORDS
  (when it changes, change the page and these strings together);
- a line of the `network.rules` example isn't a rule the user guide describes;
- the api list (spec 211) drifts from docs/api.md: a `<code>` name in #api-methods that isn't one of its methods, a
  method it lists that the page lacks, a name shown twice, an `api.NAME(` call in any `<code>` or `<pre>` of #api
  (the sample step, the lead) that isn't a method, or no link from #api to API_URL;
- the demo video slot (spec 208) is shown without its files, or hidden with them; once shown (D-238): each take's
  WebM and MP4 together are over 1.5 MB or its WebP poster over 60 KB; a tab's video isn't
  `<video muted playsinline controls preload="none" poster="media/demo-TAKE.webp">` (or `data-poster`, set when its
  tab opens) with the WebM source first, then the MP4; a video autoplays; or the CSP's media-src isn't 'self' (or
  'self' blob:, spec 219: site.js plays a fetched video from a blob: URL, since the host ignores Range requests);
- spec 219: the page lacks `<link rel="canonical" href="https://jharness.dev/">` (the one outside `href` a `<link>`
  may have), `og:title`, `og:description`, `og:url` (the canonical URL), `og:image` (the canonical URL + og.png) or
  `twitter:card`; website/og.png isn't a greyscale 1200 x 630 PNG of at most 40 KB; sitemap.xml doesn't list the
  canonical URL or robots.txt doesn't name the sitemap; a Copy button (`data-copy`) has no `<pre>` beside it; or
  404.html is missing, loads anything from another host, has a file that doesn't exist or fails the CSP rules above.
Run by the lint job: `python3 -I scripts/website-check.py [ROOT]`.
"""
import base64
import glob
import hashlib
import html
import json
import os
import re
import sys
from html.parser import HTMLParser

SITE = "website"
THEMES = "assets/themes"
APP_CSS = "assets/web/app.css"
APP_VARS = {"background": "--bg", "heading": "--fg", "keyword": "--tok-keyword", "string": "--tok-string",
            "function": "--tok-function"}
REQUIRE = " -s -- --require-attestation"
VERIFY_TEXT = ("SHA-256 always; the release's signature too where OpenSSL 3 is installed; the build attestation too when the GitHub CLI "
               "is installed and logged in. --require-attestation installs nothing without the attestation.")
SCRIPT_COMMENT = "# script: SHA-256; the attestation when the GitHub CLI is installed and logged in"
REQUIRE_COMMENT = "# install nothing without the attestation"
README_WORDS = ["where OpenSSL 3 is installed", "the GitHub CLI is installed and logged in", "sh -s -- --require-attestation"]
MENU = ["features", "security", "api", "reviewer", "models", "extend", "install"]
API_DOC = "docs/api.md"
API_URL = "https://github.com/canmogol/jharness.dev/blob/master/docs/api.md"
API_ROW = re.compile(r"^\| \[`([A-Za-z_$][\w$]*)\(")
API_CALL = re.compile(r"\bapi\.([A-Za-z_$][\w$]*)\s*\(")
ROLES = ["background", "heading", "keyword", "string", "function"]
PAGE_BUDGET = 150 * 1024
TOTAL_BUDGET = 400 * 1024
OTHER_TOTAL_BUDGET = 480 * 1024  # a page beside the main one: 150 KB and the fonts
MEDIA = ["media/demo-tui.webm", "media/demo-web.webm"]
# Spec 208 (D-237, D-238): each take's WebM and MP4 together, and its poster; scripts/demo/check.py holds the same limits.
TAKES = ["tui", "web"]
VIDEO_LIMIT = 1_500_000
POSTER_LIMIT = 60_000
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
LOADS = {"src", "poster", "srcset", "data", "background"}
OUTSIDE = re.compile(r"^\s*(?:[a-zA-Z][a-zA-Z0-9+.-]*:|//)")
CSS_URL = re.compile(r"url\(\s*['\"]?([^'\")]+)['\"]?\s*\)|@import\s+['\"]([^'\"]+)['\"]")
RULE_TARGET = re.compile(
    r"^(?:\*\.)?(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?"
    r"(?:/\d{1,3})?(?::\d{1,5})?$")
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
CANONICAL = "https://jharness.dev/"
RECORDING = "message-flow.json"
RECORDING_LIMIT = 1024 * 1024
MADE_DOC = "docs/how-its-made.md"
CLAUDE_URL = "https://github.com/canmogol/jharness.dev#how-jharness-is-made"
# Each page: its address, its title (the main page's is its own matter), and the files that no other page loads.
PAGES = {
    "index.html": ("", None, ["index.html"]),
    "message-flow.html": ("message-flow", "JHarness message flow", ["message-flow.html", "message-flow.js", "pages.css"]),
    "how-its-built.html": ("how-its-built", "How JHarness is built", ["how-its-built.html", "pages.css"]),
}
# These find what slips in by mistake, in its usual spelling. They aren't made to find what somebody hides on purpose, a secret of a kind without a
# prefix of its own, a name cut in two, or an IPv6 address.
PRIVATE = [
    ("a home folder", re.compile(r"/(?:home|Users)/(?!you(?!-|\.?\w))[\w.-]+|(?<![\w./-])/root(?![\w.-])")),
    ("an e-mail address", re.compile(r"\b[A-Za-z0-9._%+-]+@(?!example\.com\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b")),
    ("a key", re.compile(r"\bsk-[A-Za-z0-9_-]{8,}|\bAKIA[A-Z0-9]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY|\bAIza[A-Za-z0-9_-]{20,}")),
    ("a token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{16,}|\bgithub_pat_\w{16,}|\bxox[abprs]-[\w-]{8,}|\beyJ[\w-]{16,}\.[\w-]{16,}|\b[Bb]earer [\w.~+/-]{16,}"
                           r"|\bnpm_[A-Za-z0-9]{20,}|\bglpat-[\w-]{16,}")),
    ("a machine's name", re.compile(r"\b[a-z0-9-]+\.(?:ts\.net|local|lan|internal)\b")),
    # Free: this machine itself, the ranges for documentation, and the two in the main page's example of network.rules.
    ("a network address", re.compile(r"(?<![\w.])(?!127\.0\.0\.1\b|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|169\.254\.169\.254\b|10\.0\.0\.0/8)"
                                     r"(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\w]|\.\d)")),
]
ESCAPE = re.compile(r"\\+(?:u([0-9a-fA-F]{4})|(.))")
COLOR = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
SCRIPT_BANS = [
    (re.compile(r"\b(?:innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|parseHTMLUnsafe|srcdoc|createContextualFragment|DOMParser)\b"
                r"|\bdocument\.write|[\"'`](?:inner|outer)\w*[\"'`]|[\"'`]HTML\w*[\"'`]"), "puts text into the page as HTML"),
    (re.compile(r"\beval\s*\(|\bFunction\s*\(|\bimport\s*\("), "makes code of text, or loads it"),
    (re.compile(r"\b(?:https?|wss?)://|[\"'`]//\w"), "names another host"),
]
# What "How JHarness is built" leaves out (D-319).
BUILT_BANS = [
    (re.compile(r"[$€£]\s?\d|\b(?:USD|spending|budget)\b", re.I), "a price or a limit on spending"),
    (re.compile(r"\bVPS\b|\bMac ?(?:Book|Studio|Pro|M\w+)\b", re.I), "a machine of ours"),
    (re.compile(r"\b(?:Opus|Sonnet|Haiku|Fable)\b", re.I), "a model's version"),
]
MADE_FIGURES = re.compile(r"On (\d+ \w+ \d{4}) the repository held (\d+) specs, (\d+) decisions and ([\d,]+) merged pull requests")
OG_IMAGE = "og.png"
OG_SIZE = (1200, 630)
OG_LIMIT = 40 * 1024


class Node:
    def __init__(self, tag, attrs, parent, line):
        self.tag = tag
        self.attrs = dict(attrs)
        self.parent = parent
        self.line = line
        self.children = []
        self.text = []

    def all_text(self):
        out = []
        for part in self.text:
            out.append(part if isinstance(part, str) else part.all_text())
        return "".join(out)

    def walk(self):
        yield self
        for c in self.children:
            yield from c.walk()

    def classes(self):
        return (self.attrs.get("class") or "").split()


class Tree(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("#root", [], None, 0)
        self.cur = self.root

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs, self.cur, self.getpos()[0])
        self.cur.children.append(node)
        self.cur.text.append(node)
        if tag not in VOID:
            self.cur = node

    def handle_startendtag(self, tag, attrs):
        node = Node(tag, attrs, self.cur, self.getpos()[0])
        self.cur.children.append(node)
        self.cur.text.append(node)

    def handle_endtag(self, tag):
        n = self.cur
        while n is not self.root and n.tag != tag:
            n = n.parent
        if n is not self.root:
            self.cur = n.parent

    def handle_data(self, data):
        self.cur.text.append(data)


def parse(text):
    t = Tree()
    t.feed(text)
    t.close()
    return t.root


def readme_install(root):
    """(the install command, the whole Install section) from README.md; the command is None when missing."""
    path = os.path.join(root, "README.md")
    if not os.path.isfile(path):
        return None, ""
    with open(path, encoding="utf-8") as f:
        text = f.read()
    m = re.search(r"^## Install\n(.*?)(?=^## )", text + "\n## end", re.S | re.M)
    if not m:
        return None, ""
    for line in m.group(1).splitlines():
        if line.startswith("curl ") and "install.sh" in line:
            return line.strip(), m.group(1)
    return None, m.group(1)


def web_default(root):
    """({role: color} of the Web UI's light default theme, the first :root of app.css outside comments; problems)."""
    path = os.path.join(root, APP_CSS)
    if not os.path.isfile(path):
        return None, [f"{APP_CSS}: missing; it holds the default theme's colors"]
    with open(path, encoding="utf-8") as f:
        css = re.sub(r"/\*.*?\*/", "", f.read(), flags=re.S)
    m = re.search(r":root\s*\{([^}]*)\}", css)
    if not m:
        return None, [f"{APP_CSS}: no :root block; it holds the default theme's colors"]
    found = {k: v.strip().lower() for k, v in re.findall(r"(--[\w-]+)\s*:\s*([^;}]+)", m.group(1))}
    missing = [f"{APP_CSS}: {var} is missing from its first :root (the default theme's {role})"
               for role, var in APP_VARS.items() if var not in found]
    if missing:
        return None, missing
    return {role: found[var] for role, var in APP_VARS.items()}, []


def theme_files(root):
    """{name: {role: color}} for every built-in theme file."""
    out = {}
    for path in sorted(glob.glob(os.path.join(root, THEMES, "*.json"))):
        with open(path, encoding="utf-8") as f:
            d = json.load(f)
        out[d.get("name") or os.path.basename(path)[:-5]] = {r: d["colors"].get(r, "").lower() for r in ROLES}
    return out


def attestation_problems(nodes, page, want, section):
    """The page's words on the build attestation, pinned to exact strings that match the README's."""
    out = []
    flat = " ".join(section.split())
    for words in README_WORDS:
        if words not in flat:
            out.append(f"README.md: its Install section no longer says {words!r}; update the page's attestation "
                       "wording and the strings in scripts/website-check.py together")
    verify = [n for n in nodes if n.attrs.get("id") == "install-verify"]
    inside = set()
    if not verify:
        out.append(f"{page}: no element with id install-verify (what install.sh checks)")
    else:
        inside = {id(x) for x in verify[0].walk()}
        text = " ".join(verify[0].all_text().split())
        if text != VERIFY_TEXT:
            out.append(f"{page}:{verify[0].line}: #install-verify says {text!r}; it must say {VERIFY_TEXT!r}")
    allowed = {SCRIPT_COMMENT, REQUIRE_COMMENT, want + REQUIRE}
    seen = set()
    for n in nodes:
        for k, v in n.attrs.items():
            if v and "attestation" in v.lower():
                out.append(f"{page}:{n.line}: {k}={v!r} on <{n.tag}> mentions the attestation; only the pinned strings may")
        if id(n) in inside:
            continue
        if n.tag == "pre":
            for line in n.all_text().splitlines():
                line = line.strip()
                if "attestation" in line.lower():
                    if line in allowed:
                        seen.add(line)
                    else:
                        out.append(f"{page}:{n.line}: {line!r} mentions the attestation; the Install block may say only "
                                   f"{sorted(allowed)!r}")
            continue
        if any(a.tag == "pre" for a in ancestors(n)):
            continue
        for part in n.text:
            if isinstance(part, str) and "attestation" in part.lower():
                out.append(f"{page}:{n.line}: {' '.join(part.split())!r} mentions the attestation; only "
                           "#install-verify and the Install block may, in their pinned words")
    for line in (SCRIPT_COMMENT, REQUIRE_COMMENT, want + REQUIRE):
        if line not in seen:
            out.append(f"{page}: the Install block's line {line!r} is missing")
    return out


def ancestors(n):
    p = n.parent
    while p is not None:
        yield p
        p = p.parent


def api_methods(root):
    """The method names in docs/api.md's Methods table, in order; None when the file or the table is missing."""
    path = os.path.join(root, API_DOC)
    if not os.path.isfile(path):
        return None
    with open(path, encoding="utf-8") as f:
        text = f.read()
    m = re.search(r"^## Methods\n(.*?)(?=^## |\Z)", text, re.S | re.M)
    if not m:
        return None
    names = [r.group(1) for r in map(API_ROW.match, m.group(1).splitlines()) if r]
    return names or None


def api_problems(root, nodes, page):
    """Spec 211: the api list and the sample step on the page against docs/api.md."""
    methods = api_methods(root)
    if methods is None:
        return [f"{API_DOC}: missing, or no `| [`name(...)`](#...) |` rows under its ## Methods"]
    known = set(methods)
    out = []
    lists = [n for n in nodes if n.attrs.get("id") == "api-methods"]
    if not lists:
        out.append(f"{page}: no element with id api-methods (the api methods by group)")
    else:
        shown = [(c.all_text().strip(), c.line) for c in lists[0].walk() if c.tag == "code"]
        names = [name for name, _ in shown]
        for name, line in shown:
            if name not in known:
                out.append(f"{page}:{line}: api method {name!r} isn't in {API_DOC}")
        for dup in sorted({x for x in names if names.count(x) > 1}):
            out.append(f"{page}: api method {dup} is shown twice")
        for missing in [x for x in methods if x not in names]:
            out.append(f"{page}: api method {missing} from {API_DOC} is missing from #api-methods")
    sample = [n for n in nodes if n.attrs.get("id") == "api-sample"]
    if not sample:
        out.append(f"{page}: no element with id api-sample (the sample step)")
    section = [n for n in nodes if n.attrs.get("id") == "api"]
    if section:
        for n in section[0].walk():
            if n.tag not in ("code", "pre") or any(a.tag in ("code", "pre") for a in ancestors(n)):
                continue
            for m in API_CALL.finditer(n.all_text()):
                if m.group(1) not in known:
                    out.append(f"{page}:{n.line}: api.{m.group(1)} isn't a method in {API_DOC}")
        if not any(a.tag == "a" and a.attrs.get("href") == API_URL for a in section[0].walk()):
            out.append(f"{page}: #api has no link to {API_URL}")
    return out


def check_rules(text):
    out = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        words = line.split()
        ok = (len(words) == 2 and words[0] == "default" and words[1] in ("ask", "allow", "deny")) or (
            len(words) == 2 and words[0] in ("allow", "deny") and RULE_TARGET.match(words[1]))
        if not ok:
            out.append(f"network.rules example: '{line}' isn't a rule (default ask|allow|deny, or allow|deny HOST)")
    return out


def csp_problems(doc, page):
    out = []
    metas = [n for n in doc.walk() if n.tag == "meta"
             and (n.attrs.get("http-equiv") or "").lower() == "content-security-policy"]
    if len(metas) != 1:
        return [f"{page}: needs exactly one Content-Security-Policy <meta>, found {len(metas)}"]
    directives = {}
    for part in (metas[0].attrs.get("content") or "").split(";"):
        words = part.split()
        if not words:
            continue
        name = words[0].lower()
        if name in directives:
            out.append(f"{page}: the CSP's {name} appears more than once; browsers obey only the first")
            continue
        directives[name] = words[1:]
    if directives.get("default-src") != ["'self'"]:
        out.append(f"{page}: the CSP's default-src must be 'self' alone, is {' '.join(directives.get('default-src', []))!r}")
    hashes = set()
    for name, values in directives.items():
        for v in values:
            if v.startswith("'sha256-") and name == "script-src":
                hashes.add(v[8:-1])
            elif v == "blob:" and name == "media-src":
                continue
            elif v not in ("'self'", "'none'"):
                out.append(f"{page}: the CSP's {name} allows {v}; only 'self', 'none', script hashes and media-src "
                           "blob: are allowed")
    inline = [n for n in doc.walk() if n.tag == "script" and "src" not in n.attrs]
    wanted = set()
    for n in inline:
        digest = base64.b64encode(hashlib.sha256(n.all_text().encode("utf-8")).digest()).decode()
        wanted.add(digest)
        if digest not in hashes:
            out.append(f"{page}:{n.line}: the inline script's hash sha256-{digest} isn't in the CSP's script-src")
    for h in sorted(hashes - wanted):
        out.append(f"{page}: the CSP's script-src hash sha256-{h} matches no inline script")
    return out


def demo_problems(site, page, slot, doc):
    """Spec 208, D-238: the shown demo slot's two videos, their files and sizes, and the CSP's media-src."""
    out = []
    for take in TAKES:
        files = {ext: os.path.join(site, "media", f"demo-{take}.{ext}") for ext in ("webm", "mp4", "webp")}
        for ext, f in files.items():
            if not os.path.isfile(f):
                out.append(f"{SITE}/media/demo-{take}.{ext} is missing")
        if all(os.path.isfile(files[e]) for e in ("webm", "mp4")):
            size = os.path.getsize(files["webm"]) + os.path.getsize(files["mp4"])
            if size > VIDEO_LIMIT:
                out.append(f"{SITE}/media/demo-{take}.webm and .mp4 are {size} bytes together, over {VIDEO_LIMIT}")
        if os.path.isfile(files["webp"]) and os.path.getsize(files["webp"]) > POSTER_LIMIT:
            out.append(f"{SITE}/media/demo-{take}.webp is {os.path.getsize(files['webp'])} bytes, over {POSTER_LIMIT}")
        panels = [n for n in slot.walk() if n.attrs.get("id") == f"panel-{take}"]
        videos = [v for p in panels for v in p.walk() if v.tag == "video"]
        if len(videos) != 1:
            out.append(f"{page}: #panel-{take} needs exactly one <video>")
            continue
        v = videos[0]
        for attr in ("muted", "playsinline", "controls"):
            if attr not in v.attrs:
                out.append(f"{page}:{v.line}: the {take} video lacks {attr}")
        if "autoplay" in v.attrs:
            out.append(f"{page}:{v.line}: the {take} video autoplays; it plays only when clicked (D-238)")
        if v.attrs.get("preload") != "none":
            out.append(f"{page}:{v.line}: the {take} video needs preload=\"none\"")
        if (v.attrs.get("poster") or v.attrs.get("data-poster")) != f"media/demo-{take}.webp":
            out.append(f"{page}:{v.line}: the {take} video's poster isn't media/demo-{take}.webp")
        sources = [(c.attrs.get("src"), c.attrs.get("type")) for c in v.walk() if c.tag == "source"]
        want = [(f"media/demo-{take}.webm", "video/webm"), (f"media/demo-{take}.mp4", "video/mp4")]
        if sources != want:
            out.append(f"{page}:{v.line}: the {take} video's sources must be the WebM, then the MP4: {sources}")
    for n in doc.walk():
        if n.tag == "meta" and (n.attrs.get("http-equiv") or "").lower() == "content-security-policy":
            parts = [d.split() for d in (n.attrs.get("content") or "").split(";") if d.split()]
            media = next((d[1:] for d in parts if d[0] == "media-src"), None)
            if media not in (["'self'"], ["'self'", "blob:"]):
                out.append(f"{page}: the CSP's media-src must be 'self', or 'self' blob: for the videos site.js "
                           f"fetches whole (spec 219), is {media}")
    return out


def load_problems(nodes, page):
    """(problems, [(local path, line)]): nothing from another host, nothing inline but hashed scripts."""
    out = []
    local = []
    for n in nodes:
        if n.tag in ("iframe", "object", "embed", "form", "base", "style", "frame", "applet"):
            out.append(f"{page}:{n.line}: <{n.tag}> isn't allowed")
        if n.tag == "meta" and (n.attrs.get("http-equiv") or "").lower() == "refresh":
            out.append(f"{page}:{n.line}: a meta refresh isn't allowed ({n.attrs.get('content')!r})")
        for k, v in n.attrs.items():
            v = v or ""
            if k == "style":
                out.append(f"{page}:{n.line}: inline style on <{n.tag}>; put it in style.css")
            if k.startswith("on"):
                out.append(f"{page}:{n.line}: inline handler {k} on <{n.tag}>; put it in site.js")
            if n.tag == "link" and k == "href" and (n.attrs.get("rel") or "").lower() == "canonical":
                continue
            loads = (k in LOADS or (k in ("href", "xlink:href") and n.tag not in ("a", "area"))
                     or (k == "imagesrcset" and n.tag == "link") or (k == "ping" and n.tag in ("a", "area")))
            if loads and v.startswith("#"):
                continue
            if k in ("srcset", "imagesrcset"):
                urls = [u.split()[0] for u in v.split(",") if u.split()]
            elif k == "ping":
                urls = v.split()
            else:
                urls = [v] if loads else []
            for u in urls:
                if OUTSIDE.match(u):
                    out.append(f"{page}:{n.line}: <{n.tag} {k}=\"{u}\"> loads from another host")
                elif u:
                    local.append((u, n.line))
    return out, local


def local_file(site, url):
    """Whether a page's local URL, relative or from the site's root, names a file in website/."""
    path = url.split("#")[0].split("?")[0].lstrip("/")
    return os.path.isfile(os.path.normpath(os.path.join(site, path)))


def png_size(path):
    """(width, height, color type) from a PNG's IHDR, or None when the file isn't a PNG."""
    with open(path, "rb") as f:
        head = f.read(26)
    if len(head) < 26 or head[:8] != b"\x89PNG\r\n\x1a\n" or head[12:16] != b"IHDR":
        return None
    return int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big"), head[25]


def head_problems(site, nodes, page, address=""):
    """Spec 219: the canonical URL, the link-preview tags and image, the sitemap and robots.txt."""
    out = []
    here = CANONICAL + address
    canon = [n for n in nodes if n.tag == "link" and (n.attrs.get("rel") or "").lower() == "canonical"]
    if [n.attrs.get("href") for n in canon] != [here]:
        out.append(f"{page}: needs exactly one <link rel=\"canonical\" href=\"{here}\">, "
                   f"found {[n.attrs.get('href') for n in canon]}")
    meta = {}
    for n in nodes:
        key = n.attrs.get("property") or n.attrs.get("name")
        if n.tag == "meta" and key:
            meta[key] = n.attrs.get("content") or ""
    want = {"og:url": here, "og:image": CANONICAL + OG_IMAGE, "twitter:card": "summary_large_image"}
    for key, value in want.items():
        if meta.get(key) != value:
            out.append(f"{page}: <meta property=\"{key}\"> must be {value!r}, is {meta.get(key)!r}")
    for key in ("og:title", "og:description"):
        if not meta.get(key, "").strip():
            out.append(f"{page}: <meta property=\"{key}\"> is missing or empty")
    image = os.path.join(site, OG_IMAGE)
    if not os.path.isfile(image):
        out.append(f"{SITE}/{OG_IMAGE} is missing (the link-preview image)")
    else:
        info = png_size(image)
        if info is None:
            out.append(f"{SITE}/{OG_IMAGE} isn't a PNG")
        else:
            if info[:2] != OG_SIZE:
                out.append(f"{SITE}/{OG_IMAGE} is {info[0]} x {info[1]}, not {OG_SIZE[0]} x {OG_SIZE[1]}")
            if info[2] not in (0, 4):
                out.append(f"{SITE}/{OG_IMAGE} isn't greyscale (PNG color type {info[2]}); the site is black and white")
        if os.path.getsize(image) > OG_LIMIT:
            out.append(f"{SITE}/{OG_IMAGE} is {os.path.getsize(image)} bytes, over {OG_LIMIT}")
    for name, needle in (("sitemap.xml", f"<loc>{here}</loc>"), ("robots.txt", f"Sitemap: {CANONICAL}sitemap.xml")):
        path = os.path.join(site, name)
        if not os.path.isfile(path):
            out.append(f"{SITE}/{name} is missing")
            continue
        with open(path, encoding="utf-8") as f:
            if needle not in f.read():
                out.append(f"{SITE}/{name} doesn't say {needle!r}")
    return out


def shape(nodes, tag):
    """The one header or footer of a page, as the other pages must have it: tags, attributes and words. A link to the main page's section counts
    as the same whether it is written `#id` or `/#id`."""
    found = [n for n in nodes if n.tag == tag]
    if len(found) != 1:
        return None
    out = []
    for n in found[0].walk():
        attrs = {k: v for k, v in n.attrs.items() if k != "aria-current"}
        if n.tag == "a":
            href = attrs.get("href") or ""
            attrs["href"] = "/" if href in ("#top", "/") else href.lstrip("/") if href.startswith("/#") else href
        out.append((n.tag, tuple(sorted(attrs.items())), " ".join(" ".join(x for x in n.text if isinstance(x, str)).split())))
    return out


def general_problems(site, file, docs):
    """What holds for every page of the site: (problems, the page's nodes)."""
    page = f"{SITE}/{file}"
    address, title, _ = PAGES[file]
    doc = docs[file]
    nodes = list(doc.walk())
    ids = {name: {n.attrs["id"] for n in d.walk() if n.attrs.get("id")} for name, d in docs.items()}
    at = {"/" + PAGES[name][0]: name for name in docs}
    out = []
    for n in nodes:
        href = n.attrs.get("href") or ""
        if n.tag != "a" or not href.startswith(("#", "/")):
            continue
        path, _, anchor = href.partition("#")
        target = file if not path else at.get(path)
        if target is None and not (path.strip("/") and local_file(site, path)):
            out.append(f"{page}:{n.line}: link {href} leads to no page of the site")
        elif target and anchor and anchor not in ids[target]:
            out.append(f"{page}:{n.line}: link {href} has no element with id {anchor!r}")
    found, local = load_problems(nodes, page)
    out += found + csp_problems(doc, page) + head_problems(site, nodes, page, address)
    for u, line in local:
        if not local_file(site, u):
            out.append(f"{page}:{line}: {u} doesn't exist in {SITE}/")
    for b in nodes:
        if "data-copy" in b.attrs and not any(c.tag == "pre" for c in b.parent.walk()):
            out.append(f"{page}:{b.line}: a Copy button (data-copy) has no <pre> beside it to copy")
    h1 = [" ".join(n.all_text().split()) for n in nodes if n.tag == "h1"]
    names = [" ".join(n.all_text().split()) for n in nodes if n.tag == "title"]
    if len(h1) != 1:
        out.append(f"{page}: needs exactly one <h1>, has {len(h1)}")
    if title and (h1[:1] != [title] or not (names and names[0].startswith(title))):
        out.append(f"{page}: its <h1> and its <title> must say {title!r}, they say {h1} and {names}")
    for tag in ("header", "footer"):
        mine, main = shape(nodes, tag), shape(list(docs["index.html"].walk()), tag)
        if mine is None:
            out.append(f"{page}: needs exactly one <{tag}>")
        elif main is not None and mine != main:
            other = next((x for x in mine if x not in main), None) or next((x for x in main if x not in mine), "the order")
            out.append(f"{page}: its <{tag}> isn't the main page's: {other}")
    links = [a.attrs.get("href") for n in nodes if n.tag == "footer" for a in n.walk() if a.tag == "a"]
    for want in [*("/" + a for a, _, _ in PAGES.values() if a), CLAUDE_URL]:
        if want not in links:
            out.append(f"{page}: the footer has no link to {want}")
    return out


def strings_in(value):
    """Every text in a JSON value, the names of its fields included."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for x in value:
            yield from strings_in(x)
    elif isinstance(value, dict):
        for k, v in value.items():
            yield k
            yield from strings_in(v)


def readable(text):
    """A file's text as it stands, as the strings that its JSON or HTML means, and with every escape in those undone, as an event of the log is JSON
    inside JSON. In the text itself a line break is a backslash and an n, and a name after it doesn't begin a word."""
    parts = [text, html.unescape(text)]
    if text.lstrip()[:1] in ("{", "["):
        try:
            parts.append("\n".join(strings_in(json.loads(text))))
        except ValueError:
            pass  # damaged: whoever reads it as a recording says so
    undone = [ESCAPE.sub(lambda m: chr(int(m.group(1), 16)) if m.group(1) else "\n" if m.group(2) in "nrtbf0" else m.group(2), p) for p in parts]
    # A color of the terminal ends in a letter, so a name after it wouldn't begin a word either.
    plain = [COLOR.sub(" ", p) for p in undone]
    return "\n".join(dict.fromkeys([*parts, *undone, *plain]))


def private_problems(text, name):
    """Spec 266: what no file of the site may hold. scripts/website-flow/build.py asks this too, before it writes a recording."""
    seen = readable(text)
    return list(dict.fromkeys(f"{name}: holds {what}: {m.group(0)[:60]!r}" for what, pattern in PRIVATE for m in pattern.finditer(seen)))


def recording_shape(data):
    """What is wrong with the shape of a recording, or "". message-flow.js asks this and more before it shows one."""
    try:
        flows = data["flows"]
        if not (flows and data["version"] and isinstance(data["pipes"], list)):
            return "it lacks its scenarios, its pipes or its version"
        for steps in (data["pipes"], *(f["steps"] for f in flows)):
            if not steps or not all(isinstance(s["h"], str) for s in steps):
                return "a scenario has no steps"
    except (KeyError, TypeError, IndexError) as e:
        return f"{type(e).__name__}: {e}"
    return ""


def text_problems(site):
    """Every text file of the site: nothing private; in scripts, nothing that could run text."""
    out = []
    for dirpath, _, filenames in os.walk(site):
        for name in sorted(filenames):
            if not name.endswith((".html", ".js", ".css", ".json", ".svg", ".txt", ".xml")) or name.endswith("-OFL.txt"):
                continue
            path = os.path.join(dirpath, name)
            with open(path, encoding="utf-8") as f:
                text = f.read()
            shown = f"{SITE}/{os.path.relpath(path, site)}"
            out += private_problems(text, shown)
            if name.endswith(".js"):
                for pattern, why in SCRIPT_BANS:
                    for m in pattern.finditer(text):
                        out.append(f"{shown}:{text.count(chr(10), 0, m.start()) + 1}: {m.group(0)!r} {why}")
    return out


def recording_problems(site, doc):
    """The message flow's page says what the recording says."""
    page, path = f"{SITE}/message-flow.html", os.path.join(site, RECORDING)
    if not os.path.isfile(path):
        return [f"{SITE}/{RECORDING} is missing"]
    out = []
    if os.path.getsize(path) > RECORDING_LIMIT:
        out.append(f"{SITE}/{RECORDING} is {os.path.getsize(path)} bytes, over {RECORDING_LIMIT}")
    with open(path, encoding="utf-8") as f:
        text = f.read()
    try:
        data = json.loads(text)
        wrong = recording_shape(data)
    except ValueError as e:
        wrong = str(e)
    if wrong:
        return [*out, f"{SITE}/{RECORDING} isn't a recording: {wrong}"]
    for where, steps in (("steps", data["flows"][0]["steps"]), ("pipes", data["pipes"])):
        box = [n for n in doc.walk() if n.attrs.get("id") == where]
        rows = [next((b.all_text() for b in r.walk() if b.tag == "b"), "") for n in box for r in n.walk() if r.tag == "details" and "st" in r.classes()]
        if rows != [s["h"] for s in steps]:
            out.append(f"{page}: #{where} isn't what {RECORDING} has; run scripts/website-flow/build.py")
    made = [n.all_text() for n in doc.walk() if n.attrs.get("id") == "made"]
    if not made or f"JHarness {data['version']} " not in made[0]:
        out.append(f"{page}: #made doesn't name the version of the recording, {data['version']}")
    return out


def built_problems(root, doc):
    """"How JHarness is built": its figures are the document's, and what D-319 leaves out is left out."""
    page, out = f"{SITE}/how-its-built.html", []
    path = os.path.join(root, MADE_DOC)
    text = ""
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as f:
            text = f.read()
    m = MADE_FIGURES.search(text)
    shown = {n.attrs["data-figure"]: n.all_text().strip() for n in doc.walk() if n.attrs.get("data-figure")}
    want = dict(zip(("date", "specs", "decisions", "merged"), m.groups(), strict=True)) if m else None
    if want is None:
        out.append(f"{MADE_DOC}: no sentence `On DATE the repository held N specs, N decisions and N merged pull requests`")
    elif shown != want:
        out.append(f"{page}: its figures {shown} aren't those of {MADE_DOC}, {want}; run scripts/website-figures.py")
    words = " ".join(x for n in doc.walk() for x in [*(t for t in n.text if isinstance(t, str)), *(v or "" for v in n.attrs.values())])
    for pattern, what in BUILT_BANS:
        for m in pattern.finditer(words):
            out.append(f"{page}: names {what}: {m.group(0)!r}")
    return out


def not_found_problems(site):
    """Spec 219: 404.html loads nothing from another host, its files exist, and its CSP holds."""
    page = f"{SITE}/404.html"
    path = os.path.join(site, "404.html")
    if not os.path.isfile(path):
        return [f"{page} is missing"]
    with open(path, encoding="utf-8") as f:
        doc = parse(f.read())
    out, local = load_problems(list(doc.walk()), page)
    out += csp_problems(doc, page)
    for u, line in local:
        if not local_file(site, u):
            out.append(f"{page}:{line}: {u} doesn't exist in {SITE}/")
    return out


def page_problems(root):
    site = os.path.join(root, SITE)
    page = f"{SITE}/index.html"
    path = os.path.join(site, "index.html")
    if not os.path.isfile(path):
        return [f"{page} is missing"], 0, 0
    out, docs = [], {}
    for file in PAGES:
        if not os.path.isfile(os.path.join(site, file)):
            out.append(f"{SITE}/{file} is missing")
            continue
        with open(os.path.join(site, file), encoding="utf-8") as f:
            docs[file] = parse(f.read())
    for file in docs:
        out += general_problems(site, file, docs)
    if "message-flow.html" in docs:
        out += recording_problems(site, docs["message-flow.html"])
    if "how-its-built.html" in docs:
        out += built_problems(root, docs["how-its-built.html"])
    out += text_problems(site)
    doc = docs["index.html"]
    nodes = list(doc.walk())
    ids = {n.attrs["id"] for n in nodes if n.attrs.get("id")}

    # The menu.
    menu = [n for n in nodes if n.tag == "ul" and "menu" in n.classes()]
    links = [a.attrs.get("href") for m in menu for a in m.walk() if a.tag == "a"]
    for sid in MENU:
        if "#" + sid not in links:
            out.append(f"{page}: the menu has no link to #{sid}")
        if sid not in ids:
            out.append(f"{page}: section #{sid} is missing")

    # The install command.
    want, section = readme_install(root)
    if want is None:
        out.append("README.md: no `curl ... install.sh` line in its Install section")
    else:
        cmd = [n for n in nodes if n.attrs.get("id") == "install-cmd"]
        if not cmd:
            out.append(f"{page}: no element with id install-cmd")
        elif cmd[0].all_text().strip() != want:
            out.append(f"{page}: the install command {cmd[0].all_text().strip()!r} differs from README.md's {want!r}")
        for n in nodes:
            if n.tag == "pre":
                for line in n.all_text().splitlines():
                    line = line.strip()
                    if not (line.startswith("curl ") and "install.sh" in line):
                        continue
                    if line != want and line != want + REQUIRE:
                        out.append(f"{page}:{n.line}: the install command {line!r} differs from README.md's {want!r}")
        out += attestation_problems(nodes, page, want, section)

    # Themes.
    files = theme_files(root)
    shown = []
    for n in nodes:
        name = n.attrs.get("data-theme-name")
        if name is None:
            continue
        colors = {}
        for r in n.walk():
            for c in r.classes():
                if r.tag == "rect" and c in ROLES:
                    colors[c] = (r.attrs.get("fill") or "").lower()
        shown.append((name, colors, n.line))
    names = [s[0] for s in shown]
    if not names or names[0] != "default":
        out.append(f"{page}: the themes must start with default, they start with {names[:1]}")
    for missing in sorted((set(files) | {"default"}) - set(names)):
        out.append(f"{page}: theme {missing} is missing")
    for extra in sorted(set(names) - set(files) - {"default"}):
        out.append(f"{page}: theme {extra} has no file in {THEMES}")
    for dup in sorted({x for x in names if names.count(x) > 1}):
        out.append(f"{page}: theme {dup} is shown twice")
    for name, colors, line in shown:
        for role in ROLES:
            if not HEX.match(colors.get(role, "")):
                out.append(f"{page}:{line}: theme {name} has no {role} color (a <rect class=\"{role}\" fill=\"#rrggbb\">)")
        if name == "default":
            ref, why = web_default(root)
            if ref is None:
                out += why
                continue
            for role in ROLES:
                if colors.get(role) != ref.get(role):
                    out.append(f"{page}:{line}: theme default's {role} is {colors.get(role)}, app.css says {ref.get(role)}")
        elif name in files:
            for role in ROLES:
                if colors.get(role) != files[name][role]:
                    out.append(f"{page}:{line}: theme {name}'s {role} is {colors.get(role)}, its file says {files[name][role]}")
    count = [n for n in nodes if n.attrs.get("id") == "themes-title"]
    if count:
        m = re.match(r"\s*(\d+) themes", count[0].all_text())
        if not m or int(m.group(1)) != len(names):
            out.append(f"{page}: the heading says {count[0].all_text().strip()!r}, the page shows {len(names)} themes")

    # The network.rules example.
    rules = [n for n in nodes if n.attrs.get("id") == "network-rules"]
    if not rules:
        out.append(f"{page}: no element with id network-rules")
    else:
        out += check_rules(rules[0].all_text())

    # The api list.
    out += api_problems(root, nodes, page)

    # What the style sheets load.
    for sheet in sorted(glob.glob(os.path.join(site, "*.css"))):
        name = f"{SITE}/{os.path.basename(sheet)}"
        with open(sheet, encoding="utf-8") as f:
            css = f.read()
        for m in CSS_URL.finditer(css):
            u = m.group(1) or m.group(2)
            line = css.count("\n", 0, m.start()) + 1
            if u.startswith("data:"):
                continue
            if OUTSIDE.match(u):
                out.append(f"{name}:{line}: url {u} loads from another host")
            elif not local_file(site, u):
                out.append(f"{name}:{line}: {u} doesn't exist in {SITE}/")

    # The demo slot: shown exactly when its videos exist.
    demo = [n for n in nodes if n.attrs.get("id") == "demo"]
    have = all(os.path.isfile(os.path.join(site, m)) for m in MEDIA)
    if not demo:
        out.append(f"{page}: the demo video slot (id demo) is missing")
    elif have and "hidden" in demo[0].attrs:
        out.append(f"{page}: {' and '.join(MEDIA)} exist but the demo slot is hidden")
    elif not have and "hidden" not in demo[0].attrs:
        out.append(f"{page}: the demo slot is shown but {' or '.join(MEDIA)} is missing; keep it hidden")
    if demo and "hidden" not in demo[0].attrs:
        out += demo_problems(site, page, demo[0], doc)

    out += not_found_problems(site)

    # Size, for each page what a visit of it may load.
    sizes = {}
    for dirpath, _, filenames in os.walk(site):
        rel = os.path.relpath(dirpath, site)
        for name in filenames:
            path = os.path.normpath(os.path.join(rel, name))
            if path.split(os.sep)[0] != "media" and path not in (OG_IMAGE, RECORDING):
                sizes[path] = os.path.getsize(os.path.join(dirpath, name))
    first = (0, 0)
    for file, (_, _, own) in PAGES.items():
        others = {x for _, _, files in PAGES.values() for x in files} - set(own)
        total = sum(n for path, n in sizes.items() if path not in others)
        page_bytes = sum(n for path, n in sizes.items() if path not in others and path.split(os.sep)[0] != "fonts")
        first = first if any(first) else (page_bytes, total)
        if page_bytes > PAGE_BUDGET:
            out.append(f"{SITE}/{file}: {page_bytes} bytes without fonts, over the {PAGE_BUDGET}-byte budget")
        most = TOTAL_BUDGET if file == "index.html" else OTHER_TOTAL_BUDGET
        if total > most:
            out.append(f"{SITE}/{file}: {total} bytes with fonts, over the {most}-byte budget")
    return list(dict.fromkeys(out)), *first  # what two pages share is said once


def main(argv):
    root = argv[1] if len(argv) > 1 else "."
    problems, page_bytes, total = page_problems(root)
    for p in problems:
        print(p)
    if problems:
        print(f"website check: {len(problems)} problem(s)")
        return 1
    print(f"website check: ok ({page_bytes} bytes without fonts, {total} with them)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
