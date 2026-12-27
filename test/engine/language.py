#!/usr/bin/env python3
"""Step A5: every js block of the recorded replies and the system prompt's example through the engine's parser, and the
error lines of failing scripts next to JHarness's. Writes results/language.json."""
import glob, json, os, re, subprocess, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)) + "/../../scripts")
import jh
ROOT = jh.ROOT
os.makedirs(ROOT + "/work/results", exist_ok=True)
J = ROOT + "/third_party/jharness/"
FENCE = re.compile(r"(?m)^[ \t]{0,3}```[ \t]*(?:js|javascript)(?![\w])[^\n]*\n(.*?)^[ \t]{0,3}```[ \t]*$", re.S)

def box(js, *flags):
    r = subprocess.run([ROOT + "/bin/here/jsbox", "--after", "", *flags, "-"], input=js, capture_output=True, text=True, timeout=60)
    return json.loads(r.stdout) if r.returncode == 0 else {"status": "crash", "error": r.stderr}

blocks = []
for f in sorted(glob.glob(J + "evals/tasks/*/replay.jsonl")):
    for i, line in enumerate(open(f), 1):
        if line.strip():
            for b in FENCE.findall(json.loads(line).get("reply") or ""):
                blocks.append((os.path.basename(os.path.dirname(f)) + ":" + str(i), b))
prompt = open(J + "jharness-agent/src/main/resources/dev/jharness/agent/system-prompt.md").read()
examples = [("system-prompt example", b) for b in FENCE.findall(prompt)]
bad = []
for name, b in blocks + examples:
    r = box(b, "--parse")
    if r["status"] != "ok":
        bad.append({"block": name, "error": r["error"], "line": r.get("line")})
print(len(blocks), "recorded blocks and", len(examples), "example;", len(blocks) + len(examples) - len(bad), "parse")
for b in bad:
    print("  can't parse", b)

lines = [
    ("a property of undefined", "const a = 1;\nconst b = {};\nb.x.y;"),
    ("an undefined name", "\n\nnope();"),
    ("a syntax error", "const a = 1;\nconst b = ;\n"),
    ("an unclosed brace", "const a = 1;\nif (a) {\n  a;\n"),
    ("inside a callback", "const f = x => {\n  return x.a.b;\n};\n[1].map(f);"),
    ("an api error", "const p = 'missing.txt';\n\napi.readFile(p);"),
    ("a thrown Error", "function go() {\n  throw new Error('stop');\n}\n\ngo();"),
    ("a thrown string", "const a = 1;\nthrow 'plain';"),
    ("JSON.parse of bad text", "const s = '{bad';\nJSON.parse(s);"),
    ("const assigned twice", "const a = 1;\n\na = 2;"),
    ("a call over two lines", "const o = {};\no\n  .missing\n  .call();"),
    ("a bad regular expression", "const a = 1;\nnew RegExp('(');"),
    ("a duplicate let", "let a = 1;\nlet b = 2;\nlet a = 3;"),
]
cmp = []
for name, js in lines:
    g = box(js, "--ws", "/nonexistent")
    r = jh.run(js)["results"][0]
    cmp.append({"case": name, "bun": [g.get("line"), g["error"]], "jharness": [r.get("line"), r.get("error")], "same line": (g.get("line") or 0) == (r.get("line") or 0)})
    print("%-5s %-26s bun %s: %-70s jharness %s: %s" % ("same" if cmp[-1]["same line"] else "DIFF", name, g.get("line"), g["error"][:70], r.get("line"), r.get("error")[:120]))

# Newer and rarer syntax, and what GraalJS has that JavaScriptCore might not.
features = {
    "optional chaining, ??, ??=": "let a = null; a ??= {b: 1}; a?.b ?? 2", "regex lookbehind, named groups, d and v flags": "/(?<y>\\d{4})/d.exec('in 2026').indices.groups.y + /(?<=\\$)\\d+/.exec('$42')[0] + /[\\p{L}--[a-z]]/v.test('A')",
    "Object.groupBy": "Object.groupBy([1, 2, 3], x => x % 2 ? 'odd' : 'even')", "Array toSorted, findLast, at": "[3, 1, 2].toSorted().at(-1) + [1, 2].findLast(x => x < 2)",
    "Set methods": "[...new Set([1, 2]).union(new Set([3]))]", "iterator helpers": "[1, 2, 3].values().map(x => x * 2).toArray()", "class fields, private, static blocks": "class A { #x = 1; static y; static { A.y = 2; } get() { return this.#x + A.y; } } new A().get()",
    "generators, destructuring, spread": "function* g() { yield* [1, 2]; } const [a, ...r] = g(); [a, r]", "BigInt": "(2n ** 64n).toString()", "tagged templates, String.raw": "String.raw`a\\n${1}`", "labelled break": "o: for (;;) { for (;;) break o; } 1",
    "replaceAll, matchAll, padStart": "'a-b'.replaceAll('-', '+').padStart(5, '.')", "structuredClone": "structuredClone({a: 1})", "Intl.NumberFormat": "new Intl.NumberFormat('en-US').format(1234567.891)", "toLocaleString of a number": "(1234567.891).toLocaleString()",
    "toLocaleString('en-US', options)": "(0.256).toLocaleString('en-US', {style: 'percent'})", "toLocaleDateString": "new Date(0).toLocaleDateString('en-US')", "localeCompare": "['b', 'a', 'C', 'ä'].sort((x, y) => x.localeCompare(y)).join('')", "normalize": "'\\u0061\\u0308'.normalize('NFC').length",
    "Date parsing": "new Date('2026-12-24T10:00:00Z').toISOString() + Date.parse('Dec 24, 2026 10:00 UTC')", "top-level await": "await 1", "top-level return": "return 1", "console.log of an object": "console.log({a: [1]}, [1, 'x'], null, undefined, new Map([[1, 2]])); 1", "Error.cause": "new Error('a', {cause: 'b'}).cause",
    "sort is stable, numeric": "[10, 9, 1].sort().join() + [10, 9, 1].sort((a, b) => a - b).join()", "Array.fromAsync": "typeof Array.fromAsync", "RegExp.escape": "typeof RegExp.escape", "Math.sumPrecise": "typeof Math.sumPrecise", "Uint8Array.fromBase64": "typeof Uint8Array.fromBase64", "Temporal": "typeof Temporal",
    "async function, awaited": "let r = 'not yet'; (async () => { await null; r = 'done'; console.log(r); })(); r",
    "a built-in's name, declared again": "const Map = 5, name = 1; function Set() { return Map; } Set()", "a slow pattern that does match": "('a'.repeat(40) + '!').search(/^(a+)+\\1$|!/)",
    "a slow pattern, plain": "('a'.repeat(40) + '!').search(/^(?:a+)+$|!/)",
    "sloppy this, arguments.callee": "(function () { return this === globalThis && typeof arguments.callee; })()", "with, octal": "with ({a: 1}) { a + 010 }", "undeclared variable": "zz = 4; zz + globalThis.zz",
    "var on globalThis": "var q1 = 3; globalThis.q1", "completion value of if": "if (true) { 5 }", "print": "print('x'); 2", "a promise as the result": "Promise.resolve(3)", "a function as the result": "(x) => x", "a symbol as the result": "Symbol('x')", "NaN, null, -0": "[NaN, null, -0]", "a Map as the result": "new Map([[1, 2]])",
}
feat = []
for name, js in features.items():
    g = box(js)
    direct = jh.run(js)
    r = direct["results"][0]
    v = jh.run("api.emit({type: 'custom.out', v: (0, eval)(" + json.dumps(js) + ")})")["values"] if r["status"] == "ok" else []
    want = (v[0] if v and isinstance(v[0], str) else json.dumps(v[0], separators=(",", ":"), ensure_ascii=False)) if v and v[0] is not None else None
    got = g.get("value")
    same = g["status"] == r["status"] and (got == want or g["status"] == "error")
    feat.append({"feature": name, "bun": got if g["status"] == "ok" else g["error"], "jharness": want if r["status"] == "ok" else r.get("error"), "same": same, "bunOutput": g.get("output"), "jhOutput": r.get("output")})
    print("%-5s %-46s bun %-40s jharness %s" % ("same" if same else "DIFF", name, str(feat[-1]["bun"])[:60], str(feat[-1]["jharness"])[:90]))
json.dump({"blocks": len(blocks), "examples": len(examples), "unparsed": bad, "lines": cmp, "features": feat}, open(ROOT + "/work/results/" + ("v8-" if os.environ.get("JSBOX_ENGINE") == "v8" else "") + "language.json", "w"), indent=1, ensure_ascii=False)
