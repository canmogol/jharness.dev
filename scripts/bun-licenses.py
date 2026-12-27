#!/usr/bin/env python3
"""The license texts of what is in the pinned Bun, which ./build.sh compiles into jharness and jharness-engine (spec 242).

Bun's LICENSE.md names what is in it, mostly without the texts. This follows it: each work's own license files, at the commit or version Bun
pins, or at the newest one where Bun names none; then what LICENSE.md leaves out, which is the packages that its polyfills need, the Rust
crates that Bun's Cargo.lock pins and Rust's standard library; and the notices at the top of the source files of Bun and of WebKit's engine.

  python3 -I scripts/bun-licenses.py write WORK   fetches it all into the new folder WORK (0.5 GB) and writes third-party-licenses/bun/ anew

Run it after a change of the version in scripts/setup.sh, read the difference, and look at the first part of THIRD-PARTY-NOTICES.md and at
third-party-licenses/bun/RELINK.md, which are written by hand. test/release.test.ts fails until the folder is the pinned version's.
"""
import concurrent.futures
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tomllib
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "third-party-licenses", "bun")
LICENSE = re.compile(r"(un)?licen[sc]e|copying|notice|copyright|patents", re.I)
# Works that Bun's source names a version of: the tag instead of the newest commit.
TAGS = {"facebook/zstd": "v1.5.7", "ebiggers/libdeflate": "v1.26", "unicode-org/icu": "release-79.1", "llvm/llvm-project": "llvmorg-19.1.0"}
# Where the license isn't at the top of the repository, or the repository that is named is a page about another.
FOLDERS = {"unicode-org/icu": "icu4c", "llvm/llvm-project": "libcxxabi", "acornjs/acorn": "acorn"}
# The license is only in a source file's first comment.
IN_SOURCE = {"h2o/picohttpparser": "picohttpparser.h"}
# zstd is under the BSD license or the GPL, whichever one takes; this is the GPL.
OTHER_CHOICE = {"facebook/zstd/COPYING"}
RULE = "=" * 100 + "\n"


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "license-texts"}), timeout=60) as r:
        return r.read()


def git(*args, cwd=None):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, env={**os.environ, "GIT_TERMINAL_PROMPT": "0"}).stdout


def decoded(b):
    try:
        text = b.decode("utf-8")
    except UnicodeDecodeError:
        text = b.decode("latin-1")
    return text.lstrip("\ufeff").replace("\r\n", "\n").replace("\f", "\n").strip("\n") + "\n"


def from_github(work, repo, commit=None, folder=""):
    """The license files of a repository: [(where it is, text)]."""
    at = os.path.join(work, "repos", repo.replace("/", "+"))
    if not os.path.isdir(at):
        git("init", "-q", at)
        git("fetch", "-q", "--depth", "1", "--filter=tree:0", f"https://github.com/{repo}", commit or TAGS.get(repo, "HEAD"), cwd=at)
        git("remote", "add", "origin", f"https://github.com/{repo}", cwd=at)
        git("config", "remote.origin.promisor", "true", cwd=at)
        git("config", "remote.origin.partialclonefilter", "tree:0", cwd=at)
    sha = git("rev-parse", "FETCH_HEAD^{commit}", cwd=at).decode().strip()
    for place in dict.fromkeys([folder, FOLDERS.get(repo, ""), ""]):
        names = [n for n in git("ls-tree", "--name-only", sha, place + "/" if place else ".", cwd=at).decode().splitlines()
                 if LICENSE.match(os.path.basename(n)) and not re.search(r"\.(rs|js|ts|py|sh|go)$", n)]
        # A folder of licenses, as c-ares has, holds those of its build files too, and texts to fill in.
        found = [(f"https://github.com/{repo}/blob/{sha}/{n}", decoded(git("cat-file", "blob", f"{sha}:{n}", cwd=at))) for n in names
                 if f"{repo}/{n}" not in OTHER_CHOICE and git("cat-file", "-t", f"{sha}:{n}", cwd=at).decode().strip() == "blob"]
        if found:
            return found
    link = f"https://github.com/{repo}/blob/{sha}/"
    if repo in IN_SOURCE:
        source = decoded(git("cat-file", "blob", f"{sha}:{IN_SOURCE[repo]}", cwd=at))
        return [(link + IN_SOURCE[repo], re.sub(r"^ ?\* ?", "", source[source.index("/*") + 2:source.index("*/")].lstrip("\n"), flags=re.M).rstrip() + "\n")]
    for readme in ("README.md", "readme.md"):
        if git("ls-tree", "--name-only", sha, readme, cwd=at):
            text = re.split(r"^#+ *licen[sc]e.*\n", decoded(git("cat-file", "blob", f"{sha}:{readme}", cwd=at)), flags=re.M | re.I)[-1]
            if "Permission is hereby granted" in text:
                return [(link + readme, re.split(r"^(?:#|\[\w+\]: )", text, maxsplit=1, flags=re.M)[0].strip("\n") + "\n")]
    return [(link + "package.json", said_only(json.loads(git("cat-file", "blob", f"{sha}:package.json", cwd=at))))]


def said_only(manifest):
    """What there is to say of a package that names its license and doesn't hold it."""
    author = manifest.get("author") or ""
    author = author.get("name", "") if isinstance(author, dict) else author
    return f"The package has no license text. Its package.json says: license {manifest['license']}" + (f", author {author}" if author else "") + ".\n"


def packed(data, where):
    """The license files at the top of a package's archive, and its package.json, if any."""
    found, manifest = [], None
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        for m in t.getmembers():
            parts = m.name.split("/")
            if not m.isfile() or len(parts) > 3:
                continue
            if len(parts) == 2 and parts[1] == "package.json":
                manifest = json.loads(t.extractfile(m).read())
            if (LICENSE.match(parts[1]) or LICENSE.match(parts[-1]) and len(parts) == 2) and not re.search(r"\.(rs|js|ts|json)$", m.name):
                found.append((f"{where}, {'/'.join(parts[1:])}", decoded(t.extractfile(m).read())))
    return found, manifest


def from_npm(work, name, version=None):
    about = json.loads(get(f"https://registry.npmjs.org/{name.replace('/', '%2f')}"))
    version = version or about["dist-tags"]["latest"]
    found, manifest = packed(get(about["versions"][version]["dist"]["tarball"]), f"npm {name} {version}")
    if not found:
        repo = manifest.get("repository") or {}
        m = re.search(r"github\.com[/:]([\w.-]+/[\w.-]+?)(\.git)?(#.*)?$", repo.get("url", "") if isinstance(repo, dict) else repo)
        found = from_github(work, m[1]) if m else []
    if not found:
        found = [(f"npm {name} {version}, package.json", said_only(manifest))]
    return version, found


def crates(bun, lolhtml):
    """name -> versions of the crates that are linked: what the crates of Bun and lol-html need, without what only builds them."""
    with open(os.path.join(bun, "Cargo.lock"), "rb") as f:
        lock = tomllib.load(f)["package"]
    by_name = {}
    for p in lock:
        by_name.setdefault(p["name"], []).append(p)
    with open(os.path.join(bun, "Cargo.toml"), "rb") as f:
        members = tomllib.load(f)["workspace"]["members"]

    def needs(t):
        parts = [t] + [x for c, x in t.get("target", {}).items() if not re.search(r"^cfg\((windows|target_os = \"(windows|wasi|hermit|uefi)\"|all\(target_os = \"uefi\")|wasm", c)]
        return {(v.get("package", n) if isinstance(v, dict) else n) for part in parts for n, v in part.get("dependencies", {}).items()}

    seen, todo = {}, []
    manifests = [os.path.join(bun, m, "Cargo.toml") for m in members if "conformance" not in m] + [lolhtml]
    for path in manifests:
        with open(path, "rb") as f:
            t = tomllib.load(f)
        if not t.get("lib", {}).get("proc-macro"):
            todo += [(t["package"]["name"], needs(t))]
    while todo:
        name, wanted = todo.pop()
        entries = [p for p in by_name.get(name.split(" ")[0], []) if " " not in name or p["version"] == name.split(" ")[1]]
        for d in {d for p in entries for d in p.get("dependencies", [])}:
            n = d.split(" ")[0]
            p = next(p for p in by_name[n] if " " not in d or p["version"] == d.split(" ")[1])
            if n not in wanted or "source" not in p or (n, p["version"]) in seen:
                continue
            data = get(f"https://static.crates.io/crates/{n}/{n}-{p['version']}.crate")
            with tarfile.open(fileobj=io.BytesIO(data)) as tar:
                t = tomllib.loads(tar.extractfile(f"{n}-{p['version']}/Cargo.toml").read().decode())
            macro = t.get("lib", {}).get("proc-macro") or t.get("lib", {}).get("proc_macro")
            seen[n, p["version"]] = None if macro else (packed(data, f"crate {n} {p['version']}")[0], t["package"])
            if not macro:
                todo.append((f"{n} {p['version']}", needs(t)))
    return {k: v for k, v in seen.items() if v}


C_COMMENT = re.compile(r"/\*(.*?)\*/|((?:[ \t]*//[^\n]*\n)+)", re.S)
HASH_COMMENT = re.compile(r"()((?:[ \t]*#[^\n]*\n)+)")
# How the usual licenses end; what a file's comment says after that is about its code.
END = re.compile(r"SUCH\s+DAMAGE\.|IN\s+THE\s+SOFTWARE\.|DEALINGS\s+IN\s+THE\s+SOFTWARE\.|02110-1301,?\s+USA\.?|02111-1307,?\s+USA\.?|limitations\s+under\s+the\s+License\.")


def notices(folder, places):
    """The notices at the top of source files: each license once, with every copyright line that stands over it, in order."""
    by_text = {}
    for place in places:
        for at, dirs, files in os.walk(os.path.join(folder, place)):
            dirs[:] = [d for d in dirs if d not in ("tests", "test", "testRegExp", "benchmarks")]
            for name in sorted(files):
                if not re.search(r"\.(c|cc|cpp|h|hpp|m|mm|js|ts|rs|zig|asm|S|in|rb|py|pl|y|lut\.h|table)$", name):
                    continue
                with open(os.path.join(at, name), "rb") as f:
                    text = decoded(f.read(40_000)).lstrip()
                # A file may say two licenses in two comments after each other.
                comment = HASH_COMMENT if re.search(r"\.(in|rb|py|pl)$", name) else C_COMMENT
                while m := comment.match(text):
                    text = text[m.end():].lstrip()
                    lines = [re.sub(r"^\s*(\*+|//[/!]?|#+)? ?", "", x).rstrip() for x in (m[1] or m[2]).split("\n")]
                    whole = " ".join(lines)
                    if not re.search(r"copyright", whole, re.I) or not re.search(r"redistribut|permission|licen[sc]e", whole, re.I):
                        continue
                    first = next(i for i, x in enumerate(lines) if re.search(r"copyright|\(c\)", x, re.I))
                    lines = lines[first:]
                    holders = [x.strip() for x in lines if re.match(r"\s*(portions |parts |all )?(copyright\b|\(c\) ?\d)", x, re.I) and not re.search(r"copyright (notice|holder|owner)", x, re.I)]
                    body = "\n".join(x for x in lines if x.strip() not in holders).strip("\n")
                    ends = [e.end() for e in END.finditer(body)]
                    body = body[:ends[-1]] if ends else body
                    key = re.sub(r"\W+", " ", body).strip().lower()
                    if key:
                        entry = by_text.setdefault(key, (body, {}))
                        entry[1].update(dict.fromkeys(holders))
    out = []
    for body, holders in sorted(by_text.values(), key=lambda e: -len(e[1])):
        out.append("\n".join(sorted(holders)) + "\n\n" + re.sub(r"\n{3,}", "\n\n", body) + "\n")
    return out


def main(argv):
    if len(argv) != 2 or argv[0] != "write":
        print(__doc__, file=sys.stderr)
        return 2
    work = os.path.abspath(argv[1])
    with open(os.path.join(ROOT, "scripts", "setup.sh"), encoding="utf-8") as f:
        version = re.search(r"^B=([0-9.]+);", f.read(), re.M)[1]
    bun, webkit = os.path.join(work, "bun"), os.path.join(work, "webkit")
    if os.path.exists(bun):
        raise SystemExit(f"bun-licenses: {bun} is there already")
    git("clone", "-q", "--depth", "1", "--filter=blob:none", "--no-checkout", "--branch", f"bun-v{version}", "https://github.com/oven-sh/bun", bun)
    git("sparse-checkout", "set", "--no-cone", "/*", "!/test/", "!/bench/", cwd=bun)
    git("checkout", "-q", cwd=bun)
    pins = {}
    for name in os.listdir(os.path.join(bun, "scripts/build/deps")):
        with open(os.path.join(bun, "scripts/build/deps", name), encoding="utf-8") as f:
            text = f.read()
        commit, repo = re.search(r'_COMMIT = "([0-9a-f]{40})"', text), re.search(r'repo: "([\w./-]+)"', text)
        if commit and repo:
            pins[repo[1]] = commit[1]
        if name == "webkit.ts":
            kit = re.search(r'WEBKIT_VERSION = "autobuild-([0-9a-f]{40})"', text)[1]
    git("init", "-q", webkit)
    git("sparse-checkout", "set", "--no-cone", "/Source/JavaScriptCore/", "/Source/WTF/", "/Source/bmalloc/", "/Source/WebCore/LICENSE*", cwd=webkit)
    git("remote", "add", "origin", "https://github.com/oven-sh/WebKit", cwd=webkit)
    git("fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", kit, cwd=webkit)
    git("checkout", "-q", "FETCH_HEAD", cwd=webkit)

    with open(os.path.join(bun, "LICENSE.md"), encoding="utf-8") as f:
        said = f.read()
    with open(os.path.join(bun, "src/node-fallbacks/bun.lock"), encoding="utf-8") as f:
        fallbacks = {(m[1], m[2]) for m in re.finditer(r'^    "[^"]+": \["((?:@[^/"]+/)?[^@"]+)@([^"]+)"', f.read(), re.M)}
    fixed = {}
    for n, v in fallbacks:
        fixed.setdefault(n, []).append(v)

    jobs, forks = [], {"cloudflare/lol-html": "oven-sh/lol-html", "tinycc/tinycc": "oven-sh/tinycc"}
    for m in re.finditer(r"\[([^\]]*)\]\((https://[^)\s]+)\)", said):
        shown, url = m[1].replace("`", ""), m[2].split("#")[0]
        if g := re.match(r"https://(?:github\.com/([\w.-]+/[\w.-]+)(?:/(?:tree|blob)/[^/]+/(.+))?|boringssl\.googlesource\.com/)", url):
            repo = g[1] or "oven-sh/boringssl"
            repo = forks.get(repo, repo)
            folder = g[2] or ""
            if "/blob/" in url:
                folder = os.path.dirname(folder)
            jobs.append((shown, lambda r=repo, d=folder: from_github(work, r, pins.get(r), d), repo))
        elif g := re.match(r"https://npmjs\.com/package/(.+)", url):
            for v in fixed.pop(g[1], [None]):
                jobs.append((shown, lambda n=g[1], v=v: from_npm(work, n, v)[1], f"npm {g[1]} {v}"))
        elif g := re.match(r"https://crates\.io/crates/(.+)", url):
            def crate(n=g[1]):
                v = json.loads(get(f"https://crates.io/api/v1/crates/{n}"))["crate"]["max_stable_version"]
                return packed(get(f"https://static.crates.io/crates/{n}/{n}-{v}.crate"), f"crate {n} {v}")[0]
            jobs.append((shown, crate, f"crate {g[1]}"))
    for n, versions in sorted(fixed.items()):
        for v in versions:
            jobs.append((f"{n}, which a polyfill needs", lambda n=n, v=v: from_npm(work, n, v)[1], f"npm {n} {v}"))
    jobs.append(("rust-argon2", lambda: from_github(work, "sru-systems/rust-argon2", pins["sru-systems/rust-argon2"]), "sru-systems/rust-argon2"))
    jobs.append(("Rust's standard library", lambda: from_github(work, "rust-lang/rust"), "rust-lang/rust"))
    # One name may be linked twice, and two names may share a repository.
    once = {}
    for name, fetch, key in jobs:
        once.setdefault(key, ([], fetch))[0].append(name)
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        got = {key: pool.submit(fetch) for key, (_, fetch) in once.items()}
    works = [(", ".join(dict.fromkeys(names)), got[key].result()) for key, (names, _) in once.items()]
    lol = os.path.join(work, "lolhtml.toml")
    with open(lol, "wb") as f:
        f.write(get(f"https://raw.githubusercontent.com/oven-sh/lol-html/{pins['oven-sh/lol-html']}/Cargo.toml"))
    for (n, v), (found, about) in sorted(crates(bun, lol).items()):
        works.append((f"{n} {v}, a Rust crate", found or [(f"crate {n} {v}, Cargo.toml", f"The crate has no license text. Its Cargo.toml says: license {about.get('license')}, authors "
                                                          f"{', '.join(about.get('authors', [])) or 'not named'}.\n")]))
    missing = [n for n, found in works if not found]
    if missing:
        raise SystemExit(f"bun-licenses: no license found for {missing}")

    os.makedirs(OUT, exist_ok=True)

    def write(name, text):
        with open(os.path.join(OUT, name), "w", encoding="utf-8") as f:
            f.write(text)

    # A text that many have is there once, under all their names.
    plain = lambda t: re.sub(r"\W+", " ", t).strip().lower()
    texts = {}
    for name, found in works:
        for where, text in found:
            texts.setdefault(plain(text), (text, []))[1].append(f"{name}\n    {where}")
    head = (f"The license texts of the works in Bun {version} that its LICENSE.md, beside this file, names, and of the packages and Rust crates they and Bun need.\n"
            "scripts/bun-licenses.py fetched them, unchanged, from the places named. A text that several works have is here once, under all their names.\n")
    write("works.txt", head + "".join(f"\n{RULE}" + "\n".join(names) + f"\n{RULE}\n{text}" for text, names in texts.values()))
    write("LICENSE.md", said)
    where = f"https://github.com/oven-sh/WebKit/tree/{kit}"
    parts = []
    for at, _, files in os.walk(os.path.join(webkit, "Source")):
        for n in sorted(files):
            path = os.path.relpath(os.path.join(at, n), webkit)
            if re.match(r"(licen[sc]e|copying)", n, re.I) and "LGPL" not in n and n != "COPYING.LIB":
                with open(os.path.join(at, n), "rb") as f:
                    parts.append((path, decoded(f.read())))
    write("webkit.txt", f"The notices of JavaScriptCore, WTF and bmalloc, from {where}, the WebKit in Bun {version}.\n"
          "Files without a notice here are under the GNU Library General Public License, version 2 or later (LGPL-2.0.txt).\n"
          + "".join(f"\n{RULE}{p}\n{RULE}\n{t}" for p, t in sorted(parts))
          + f"\n{RULE}From the source files: each license once, after the copyright lines of the files that have it\n{RULE}"
          + f"\n{'-' * 100}\n".join([""] + notices(webkit, ["Source/JavaScriptCore", "Source/WTF", "Source/bmalloc"])))
    write("source-files.txt", f"The notices in the source files of Bun {version}, https://github.com/oven-sh/bun/tree/bun-v{version}: each license once, after the copyright lines\n"
          "of the files that have it. Some are WebKit's, Node.js's or others' files that Bun changed.\n"
          + f"\n{'-' * 100}\n".join([""] + notices(bun, ["src", "packages/bun-usockets", "packages/bun-uws"])))
    with open(os.path.join(webkit, "Source/WebCore/LICENSE-LGPL-2"), "rb") as f:
        write("LGPL-2.0.txt", decoded(f.read()))
    write("LGPL-2.1.txt", next(t for w, t in from_github(work, "oven-sh/tinycc") if w.endswith("/COPYING")))
    write("VERSION", f"Bun {version}\nWebKit {kit}\nTinyCC {pins['oven-sh/tinycc']}\n")
    print(f"bun-licenses: {len(works)} works, {len(texts)} texts")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
