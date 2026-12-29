// The code in a reply, a failed model request in words, and the rules on other small data.
import { describe, expect, test } from "bun:test";
import { command, done, pending, singular, type ExtensionChange } from "../../src/agent/extensionchange.ts";
import { find, unrun } from "../../src/agent/jsblocks.ts";
import * as Trouble from "../../src/agent/modeltrouble.ts";
import { spent } from "../support/holds.ts";
import { TurnCounter } from "../../src/agent/turncounter.ts";
import { shipped } from "../../src/host/apidocs.ts";
import { Gen } from "../support/gen.ts";

const first = async (reply: string | null): Promise<string | null> => (await find(reply))?.code ?? null;
describe("JsBlocksTest", () => {
  test("a run of fence characters one short of the fence that opened the block takes no time", async () => {
    for (const c of ["`", "~"]) {
      const n = 300_000, reply = `${c.repeat(n)}js\n${c.repeat(n - 1)}\n${"x".repeat(n)}`, t0 = performance.now();
      expect(await find(reply), c).toEqual({ code: `${c.repeat(n - 1)}\n${"x".repeat(n)}`, ignored: 0 });
      expect(await unrun(`${c.repeat(n)}text\n${c.repeat(n - 1)}\n${"x".repeat(n)}`)).toBeNull();
      expect(performance.now() - t0, c).toBeLessThan(1000);
    }
    expect(await find("````js\na\n```\nb\n`````\n```js\nc\n```"), "a longer one closes, a shorter one doesn't").toEqual({ code: "a\n```\nb", ignored: 1 });
  });
  test("firstJsBlock", async () => {
    expect(await first("Let me look.\n```js\napi.readFile('a')\n```\nthen more")).toBe("api.readFile('a')");
    expect(await first("```javascript\n1\n2\n```")).toBe("1\n2");
    expect(await first("```JS\nx\n```")).toBe("x");
    expect(await first("```js\na\n```\n```js\nb\n```")).toBe("a");
  });
  test("skipsOtherBlocks", async () => {
    expect(await first("```json\n{\"a\":1}\n```\n```\nplain\n```\n```ts\nlet x: number\n```\n```js\nrun()\n```")).toBe("run()");
    for (const none of ["All done: I fixed the bug.", "```python\nprint(1)\n```", null]) expect(await first(none)).toBeNull();
  });
  test("longerFencesAndTildes", async () => {
    expect(await first("````js\nconst s = \"```\";\n````")).toBe('const s = "```";');
    expect(await first("~~~js\ny\n~~~")).toBe("y");
  });
  test("countsLaterJsBlocks", async () => {
    expect(await find("```js\na\n```")).toEqual({ code: "a", ignored: 0 });
    expect(await find("```js\na\n```\ntext\n```javascript\nb\n```\n~~~JS\nc\n~~~")).toEqual({ code: "a", ignored: 2 });
    expect(await find("```json\n{}\n```\n```js\na\n```\n```ts\nb\n```\n```\nc\n```\n```python\nd\n```")).toEqual({ code: "a", ignored: 0 });
    expect(await find("```js\na\n```\n```js\nb\n"), "an unclosed last block counts").toEqual({ code: "a", ignored: 1 });
    expect(await find("````js\nconst s = \"```js\";\n````")).toEqual({ code: 'const s = "```js";', ignored: 0 });
    expect(await find("```ts\nx\n```")).toBeNull();
    expect(await find(null)).toBeNull();
  });
  test("unclosedBlockRunsToTheEnd", async () => {
    expect(await first("```js\napi.grep({pattern: 'x'})\n")).toBe("api.grep({pattern: 'x'})");
    expect(await first("```js\n```")).toBe("");
  });
  test("a fence at the reply's very end is no block", async () => expect(await first("text\n```js")).toBeNull());
  test("a line ends as Java has it", async () => {
    expect(await first("```js\r\nx\r\n```\r\ny")).toBe("\nx\r");
    expect(await first("a\u0085```js\nx\n```\u2028b")).toBe("x");
  });
  test("unrunCode", async () => {
    const user = "const r = api.readFile(\"/w/README.md\");\nr.length > 6000 ? r.slice(0, 6000) : r;\n```\n```", outside = "code outside a code block";
    expect(await unrun(user), "the reply from the report").toBe(outside);
    expect(await unrun('Let me look.\napi.listFiles({glob: "*.md"})')).toBe(outside);
    expect(await unrun('JSON.parse(api.grep({pattern: "TODO"})).matches')).toBe(outside);
    expect(await unrun("```\napi.readFile('a.txt')\n```")).toBe("a code block with no js label");
    expect(await unrun("```ts\nconst x: string = api.readFile('a.txt');\n```")).toBe("a code block marked ts, not js");
    for (const fine of ["```js\napi.readFile('a.txt')\n```", "I read it with api.readFile and changed two lines.", "Use `api.readFile(path)` to read a file.",
      '```json\n{"a": 1}\n```\nDone.',
      "All done: a.txt says new.", null]) expect(await unrun(fine), String(fine)).toBeNull();
  });
  test("unrunIsLinearOnLongLines", async () => {
    const start = performance.now(), blanks = " ".repeat(200_000);
    expect(await unrun(`const a=${blanks}x`)).toBeNull();
    expect(await unrun(`const${blanks}x`)).toBeNull();
    expect(await unrun("let " + "a ".repeat(100_000))).toBeNull();
    expect(await unrun(`const a =${blanks}api.readFile('x')`)).toBe("code outside a code block");
    for (const hostile of ["```", "~~~\n", "```\n", " ```x\n", "`", "api.", "   ", "```js\n````\n"]) for (const f of [find,
      unrun]) await f(hostile.repeat(200_000));
    expect(performance.now() - start).toBeLessThan(5000);
  });
  const runs = async (code: string, reply: string): Promise<void> => {
    expect(await find(reply), reply).toEqual({ code, ignored: 0, fenceMissing: true });
    expect(await unrun(reply), "it runs, so there is nothing to remind of").toBeNull();
  };
  const doesntRun = async (reason: string | null, reply: string): Promise<void> => {
    expect(await find(reply), reply).toBeNull();
    expect(await unrun(reply), reply).toBe(reason);
  };
  const OUTSIDE = "code outside a code block";
  test("codeWithoutItsOpeningLineRuns", async () => {
    await runs("const r = api.readFile('a.txt');\nr.length", "const r = api.readFile('a.txt');\nr.length\n```");
    await runs("api.listFiles({glob: '*.md'})", "I'll look at the files (it's quick): \n\napi.listFiles({glob: '*.md'})\n```\n\n");
    await runs("// read it\napi.readFile('a.txt')", "First, for example, the file.\n// read it\napi.readFile('a.txt')\n```");
    await runs("/* read */\napi.readFile('a.txt')", "/* read */\napi.readFile('a.txt')\n~~~");
    const loop = "const files = ['a', 'b'];\nfor (const f of files) {\n  api.readFile(f);\n}";
    await runs(loop, `I use \`api.readFile(path)\` for both.\n${loop}\n\`\`\``);
    for (const code of ["function f(p) {\n  return api.readFile(p);\n}\nf('a')", "try {\n  api.readFile('a');\n} catch (e) { e.message }"]) await runs(code, code + "\n```");
    await runs("const {a, b} = JSON.parse(api.tools());", "const {a, b} = JSON.parse(api.tools());\r\n```\r\n");
    await runs("const all = [...api.tools()];", "js\nconst all = [...api.tools()];\n```");
    await runs("const r = api.readFile('a.txt')", "const r = api.readFile('a.txt')\n````");
  });
  test("unclearRepliesDontRun", async () => {
    // Prose with a stray fence, and code that calls nothing.
    for (const fine of ["I read it with `api.readFile(path)` and changed two lines.\n```",
      "let me check the files, for example a.txt; try it, do it, if you like (all of it)\n```", "const a = 1;\na + 1\n```",
      "// api.readFile('a') would read it\nconst a = 1;\n```"]) await doesntRun(null, fine);
    // A block of its own, whatever its label.
    await doesntRun("a code block with no js label", "```\napi.readFile('a.txt')\n```");
    await doesntRun("a code block with no js label", "```\napi.readFile('a.txt')");
    await doesntRun("a code block marked ts, not js", "```ts\nconst x: string = api.readFile('a.txt');\n```");
    for (const reply of [
      // The label is on the prose's line, or stands alone without its fence.
      "For example: ```ts\nconst x = api.readFile('a.txt');\n```", "typescript\nconst x = api.readFile('a.txt');\n```",
      // No closing fence (a reply cut short), text after it, or more than one fence.
      "const x = api.readFile('a.txt');", "const x = api.readFile('a.txt');\n```\nThat reads it.", "const x = api.readFile('a.txt');\n```\n```",
      "api.writeFile('a.md', `\n```sh\nls\n```\n`);\n```", "const x = api.readFile('a.txt');\n```js",
      // Code above the first line that starts like code: running only the rest would do half of it.
      "text = api.readFile('a.txt')\nconst n = 1;\napi.writeFile('b.txt', text)\n```", "names.map(n => {\n  return n;\n})\nconst x = api.readFile('a.txt');\n```",
      "['a'].forEach(f => api.deleteFile(f))\nconst x = api.readFile('a.txt');\n```"]) await doesntRun(OUTSIDE, reply);
  });
  test("unclearCodeWithAClosingFenceIsUnrun", async () => {
    for (const code of ["text = ''\nfor (const f of ['a', 'b']) {\n  text += api.readFile(f)\n}", "main()\nfunction main() {\n  return api.readFile('a')\n}",
      "let x: string = '';\nif (!x) {\n  x = api.readFile('a')\n}"]) await doesntRun(OUTSIDE, code + "\n```");
  });
  test("aCallAboveALoneClosingFenceRunsOrIsUnrun", async () => {
    for (const code of ["console.log(api.readFile('a.txt'));", "return api.readFile('a.txt');", "[...api.tools()].length", "({a: api.readFile('a')})",
      "['a','b'].map(f => api.readFile(f)).join()", "await Promise.all([api.readFile('a')]);", "(async () => {\n  api.readFile('a');\n})()",
      "x = `${api.readFile('a')}`", "out(`a`, api.readFile(`b`))", "['src/*.js'].map(g => api.listFiles(g))", "/* read */ api.readFile('a')",
      "[fn.fixImports('src')]", "I read it with api.readFile(path) and changed two lines."])
      for (const reply of [code + "\n```", `Let me look.\n\n${code}\n\`\`\`\n`]) expect(await find(reply) !== null || await unrun(reply) !== null, reply).toBeTrue();
    await runs("fn.fixImports('src')", "fn.fixImports('src')\n```");
    await runs("const n = fn.fixImports('src');\nn", "I'll fix them.\nconst n = fn.fixImports('src');\nn\n```");
    expect(await unrun("/*\n * api.readFile('a')\n */\nconst a = 1;\n```"), "only in a comment").toBeNull();
    expect(await unrun("Use fn.fixImports('src') for that."), "a sentence without a fence").toBeNull();
  });
  test("codeOnTheOpeningLineIsUnrun", async () => {
    for (const reply of ["```api.readFile('a.txt')\n```", "```const r = api.readFile('a.txt');\nr.length\n```"])
      expect(await unrun(reply)).toBe("a code block with code on its opening line");
    expect(await unrun("```python api.readFile('a.txt')\n```")).toBeNull();
  });
  test("codeAroundAStrayFenceIsUnrun", async () => {
    const code = "console.log(api.readFile('a.txt'));";
    for (const reply of [code + "\n```\nThat reads it.", code + "\n```\n```", code + "\n```\n\nOutput:\n```\nold\n```", code + "\n```\n```json\n{}\n```",
      "```json\n{}\n```\n" + code + "\n```\nDone.", code + "```", code + " ```\nThat reads it.", code + "\n    ```", code + "\n\t```\nThat reads it.",
      "Let me: ```js\n" + code + "\n```"]) await doesntRun(OUTSIDE, reply);
    await doesntRun("a js block indented too far", "1. Read it:\n\n    ```js\n    " + code + "\n    ```");
    expect(await unrun("1. Read it:\n\n    ```python\n    api.readFile('a')\n    ```")).toBeNull();
    expect(await unrun("Use ```api.readFile(path)```"), "inline code").toBeNull();
  });
  test("callsInBackticksArentCode", async () => {
    for (const line of ["`api.readFile(path)`", "It uses `api.readFile(path)`; nothing else changed.",
      "Reads & writes: `api.readFile(p)` \u2192 `api.writeFile(p, s)`", "| `api.readFile(path)` | reads |",
      "With path=a.txt, `api.readFile(path)` => its text."]) for (const reply of [line + "\n```", "Done.\n```\n" + line]) await doesntRun(null, reply);
    await doesntRun(OUTSIDE, "out(`a`, api.readFile(`b`))\n```");
  });
  test("savedFunctionsCount", async () => {
    for (const own of ["apply", "call", "bind", "toString"]) {
      expect(await unrun("```ts\nreturn fn." + own + "(this)\n```"), own).toBeNull();
      await doesntRun(null, "fn." + own + "(this)\n```");
    }
    expect(await unrun("```\nfn.fixImports('src')\n```")).toBe("a code block with no js label");
    expect(await unrun("```ts\nfn.fixImports('src')\n```")).toBe("a code block marked ts, not js");
    expect(await unrun("```\nfn.applyAll('src')\n```")).toBe("a code block with no js label");
    const all = "fn.backup?.('a.txt')\nfn.log`gone`\napi.deleteFile('a.txt')";
    await runs(all, all + "\n```");
  });
  test("onlyWordsAreDroppedAboveTheCode", async () => {
    const code = "api.deleteFile('a.txt')";
    for (const above of ["backup('a.txt'); // keep a copy first", "backup('a.txt') // keep a copy first", "backup ('a.txt')", "throw 'stop'", "return // not yet",
      "return", "dry && process.exit()", "dry || process.exit()", "cfg['x'] = 1", "count++", "count--", "delete cfg.x", "import x from 'y'", "export default x",
      "'use strict'", "main", "typescript", "let a, b", "sum = a + b", "see https://example.com/x for it", "x => x", ".then(x)", "it is `${x}` here"]) {
      expect(await find(`${above}\n${code}\n\`\`\``), above).toBeNull();
      expect(await find(`First this.\n${above}\n\n${code}\n\`\`\``), above).toBeNull();
      expect(await unrun(`${above}\n${code}\n\`\`\``), above).toBe(OUTSIDE);
    }
    for (const above of ["I'll delete it (it's a copy), then check \u2014 once.", "Now `a.txt` goes, with `api.deleteFile(path)`:", "## Step 2: delete a.txt",
      "- First, a.txt!", "1. **Delete** the \"old\" file?", "Ich l\u00f6sche die Datei.", "JavaScript", "js"]) await runs(code, `${above}\n${code}\n\`\`\``);
    const all = "fn.backup('a.txt'); // keep a copy first\n" + code;
    await runs(all, all + "\n```");
  });
  test("theUsersOwnApiIsntCode", async () => {
    for (const label of ["", "ts", "typescript", "tsx", "python", "java", "go", "kotlin", "diff"])
      expect(await unrun("The client:\n```" + label + "\nconst r = api.get('/x');\napi.post(r)\n```"), label).toBeNull();
    expect(await unrun("const users = api.get('/users')"), "outside a block too").toBeNull();
    expect(await unrun("api.get('/users')\n```")).toBeNull();
    for (const label of ["python", "Java", "go", "kotlin", "c++", "c#", "diff", "hook", "json", "md"])
      expect(await unrun("```" + label + "\napi.readFile('a.txt')\n```"), label).toBeNull();
    for (const label of ["ts", "TypeScript", "jsx", "mjs", "js:a.js", "{.js}", "tool_code", "tool_call", "code", "run", "javascipt", "text", "bash"])
      expect(await unrun("```" + label + "\napi.readFile('a.txt')\n```")).toBe(`a code block marked ${label}, not js`);
  });
  test("everyMethodOfTheApiCounts", async () => {
    const names = shipped().methods();
    expect(names).toEqual(expect.arrayContaining(["readFile", "tool"]));
    for (const name of names) {
      expect(await unrun("```\napi." + name + "()\n```"), name).toBe("a code block with no js label");
      expect(await unrun("```\napi." + name + "X()\n```"), name).toBeNull();
    }
  });
  test("aFieldNamedApiIsntACall", async () => {
    expect(await unrun("```hook\nfunction preTool(call) {\n  if (call.api.startsWith('git')) return null;\n}\n```")).toBeNull();
    expect(await unrun("const write = call.api.startsWith('write');")).toBeNull();
    expect(await unrun("```\n[...api.tools()]\n```")).toBe("a code block with no js label");
  });
  test("codeWithoutItsOpeningLineIsLinearOnLongReplies", async () => {
    const n = 200_000, times = new Map<string, number>();
    // A label ends at a blank or a backtick alone, so it may hold what ends a line for Java.
    for (const part of [".", "{", "a", "a.", "é"]) for (const end of ["\u0085", "\u2028", "\u2028x", ""]) for (const run of [find, unrun]) {
      const t0 = performance.now();
      await run(`\`\`\`${part.repeat(n / part.length)}${end}\nx\n\`\`\``);
      times.set(JSON.stringify("```" + part + end), performance.now() - t0);
    }
    for (const part of [" ", "`", "a ", "a", "api.", "api.a", ".", "class A extends ", "async function ", "let a", "a.b[", "=", "${", "\n", "a\n", "`a", " \t", "/*",
      "const a = ", "if (", "\r", "``\n", "* ", "fn.a", "api.readFile", "a (", "a--", "/* */", "a 'b' "]) {
      const many = part.repeat(n / part.length);
      for (const start of ["", "const a", "class A", "a"]) {
        const t0 = performance.now();
        await find(`${start}${many}\nconst r = api.readFile('a');\n\`\`\``);
        await find(`${start}${many}\n\`\`\``);
        await unrun(`${start}${many}\n\`\`\`${" ".repeat(n)}`);
        times.set(JSON.stringify(start + part), performance.now() - t0);
      }
    }
    // Together a few seconds; one that takes the square of the length would take longer than that alone.
    expect([...times].filter(([, ms]) => ms > 5000)).toEqual([]);
  }, 60_000);
});
/** Asks about each edge case, then about made texts. */
async function asked(edges: string[], make: (g: Gen) => string, check: (s: string) => Promise<void>): Promise<void> {
  const g = new Gen(1212);
  for (const s of [...edges, ...Array.from({ length: 3000 }, () => make(g))]) await check(s);
}
describe("JsBlocksFuzzTest", () => {
  test("findingCodeNeverThrowsAndReturnsPartOfTheReply", async () => asked(["", "```js", "```js\n"], g => Array.from({ length: g.below(12) }, () =>
    g.of(["```", "~~~", "````", "js", "json", "\n", "\r\n", " ", "\t", "x", "api.y(", "\u2028", "\u0085", "`", "    "])).join(""), async s => {
    const f = await find(s);
    if (f) expect(s).toContain(f.code);
    await unrun(s);
  }));
});

describe("ModelTroubleTest", () => {
  test("eachCause", () => {
    for (const [reason, message, says] of [
      ["HTTP 502", "x returned HTTP 502: <html>bad gateway</html>", "isn't answering properly (HTTP 502)"],
        ["HTTP 503", null, "isn't answering properly (HTTP 503)"],
      ["HTTP 504", null, "isn't answering properly (HTTP 504)"], ["HTTP 500", null, "had an internal error (HTTP 500)"],
        ["HTTP 529", null, "is overloaded (HTTP 529)"],
      ["HTTP 429", "anthropic returned HTTP 429: slow down", "is rate limiting requests (HTTP 429)"], ["HTTP 408", null, "timed out the request (HTTP 408)"],
      ["HTTP 401", "anthropic returned HTTP 401: invalid x-api-key", "refused the API key (HTTP 401: invalid x-api-key)"],
      ["HTTP 404", "openai-compatible returned HTTP 404: model not found (gave up after 2 attempts)",
        "doesn't know this model or address (HTTP 404: model not found)"],
      ["HTTP 400", null, "refused the request (HTTP 400)"], ["connection: ConnectException", null,
        "can't be reached; is the server running? (connection refused)"],
      ["connection: HttpConnectTimeoutException", null, "didn't accept a connection in time (HttpConnectTimeoutException)"],
      ["connection: HttpTimeoutException", null, "didn't answer within responseTimeout (HttpTimeoutException)"],
        ["connection: IOException", null, "can't be reached (IOException)"],
      ["stream: EOFException", null, "cut the reply off (EOFException)"], ["stream error", null, "cut the reply off (stream error)"],
      ["unreachable: Connection refused", null, "can't be reached; is the server running? (connection refused)"],
        ["unreachable: Connection reset", null, "can't be reached (Connection reset)"],
      ["stalled", null, "stopped sending for longer than responseTimeout (stream stalled)"],
        ["connection: constructor", null, "can't be reached (constructor)"],
    ] as const) expect(Trouble.what(reason, message)).toBe(says);
  });
  test("of a page that a server sent only the start is gone through", () => {
    const page = "x returned HTTP 404: " + "no page ".repeat(1_000_000);
    expect(Trouble.said(page)).toBe("no page ".repeat(10) + "…");
    // Processor time: 1 here, and over 100 when all 8 MB are gone through.
    expect(spent(() => Trouble.said(page))).toBeLessThan(50);
  });
  test("whoNamesTheProfileAndTheServer", () => {
    expect(Trouble.who("qwen3.5-9b-mlx", "localhost:1234")).toBe("qwen3.5-9b-mlx at localhost:1234");
    expect(Trouble.who("sonnet", "")).toBe("sonnet");
    expect(Trouble.who(null, "h:1")).toBe("the model at h:1");
    expect(Trouble.who("", null)).toBe("the model");
  });
  test("retryAndFailureLines", () => {
    const retry = { profile: "qwen3.5-9b-mlx", server: "localhost:1234", reason: "HTTP 502", attempt: 3, attempts: 5, waitMs: 1500 };
    expect(Trouble.retryLine(retry)).toBe("qwen3.5-9b-mlx at localhost:1234 isn't answering properly (HTTP 502); trying again in 2 s (attempt 3 of 5)");
    expect(Trouble.retryLine({ ...retry, reason: "HTTP 429", fromServer: true, waitMs: 20_000 }))
      .toBe("qwen3.5-9b-mlx at localhost:1234 is rate limiting requests (HTTP 429); trying again in 20 s, as it asks (attempt 3 of 5)");
    expect(Trouble.failed({ profile: "qwen", server: "localhost:1234", reason: "connection: ConnectException", attempts: 5 }))
      .toBe("qwen at localhost:1234 can't be reached; is the server running? (connection refused), after 5 attempts.");
    expect(Trouble.failed({ message: "set the environment variable K for model profile p" })).toBe("Set the environment variable K for model profile p.");
    expect(Trouble.shortCause(retry)).toBe("qwen3.5-9b-mlx at localhost:1234 (HTTP 502)");
  });
});

describe("ExtensionChangeTest", () => {
  const change = (kind: string, what: ExtensionChange["what"], scope = "user"): ExtensionChange => ({ kind, name: "x", scope, what, detail: "why" });
  test("words before and after a reload", () => {
    expect(pending(change("hooks", "start-only"))).toBe("Hook x (user) changed since start; hooks load only at start, so restart jharness to use it.");
    expect(pending(change("plugins", "changed"))).toBe("Changed plugin x (user) since it loaded; /plugins reload restarts it.");
    expect(pending(change("mcp", "broken", ""))).toBe("MCP server x can't load: why. Fix it, then /extensions reload.");
    expect(done(change("tools", "changed"))).toBe("changed tool x (user), loaded again");
    expect([singular("constructor"), command("tools")]).toEqual(["constructor", "/extensions reload"]);
  });
});
test("a subagent's counter carries its parent's turn", () => {
  const main = new TurnCounter("main"), sub = new TurnCounter("sub-1", main);
  main.startAt(4);
  expect([main.next(), sub.next(), sub.current]).toEqual([5, 5, 5]);
  expect(sub.origin()).toEqual({ agent: "sub-1", turn: 5 });
});
