package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Optional;
import org.junit.jupiter.api.Test;

class JsBlocksTest {

    @Test
    void firstJsBlock() {
        assertEquals(
                Optional.of("api.readFile('a')"),
                JsBlocks.first("Let me look.\n```js\napi.readFile('a')\n```\nthen more"));
        assertEquals(Optional.of("1\n2"), JsBlocks.first("```javascript\n1\n2\n```"));
        assertEquals(Optional.of("x"), JsBlocks.first("```JS\nx\n```"));
        assertEquals(Optional.of("a"), JsBlocks.first("```js\na\n```\n```js\nb\n```"));
    }

    @Test
    void skipsOtherBlocks() {
        assertEquals(
                Optional.of("run()"),
                JsBlocks.first(
                        "```json\n{\"a\":1}\n```\n```\nplain\n```\n```ts\nlet x: number\n```\n```js\nrun()\n```"));
        assertEquals(Optional.empty(), JsBlocks.first("All done: I fixed the bug."));
        assertEquals(Optional.empty(), JsBlocks.first("```python\nprint(1)\n```"));
        assertEquals(Optional.empty(), JsBlocks.first(null));
    }

    @Test
    void longerFencesAndTildes() {
        assertEquals(Optional.of("const s = \"```\";"), JsBlocks.first("````js\nconst s = \"```\";\n````"));
        assertEquals(Optional.of("y"), JsBlocks.first("~~~js\ny\n~~~"));
    }

    @Test
    void countsLaterJsBlocks() {
        assertEquals(Optional.of(new JsBlocks.Found("a", 0)), JsBlocks.find("```js\na\n```"));
        assertEquals(
                Optional.of(new JsBlocks.Found("a", 2)),
                JsBlocks.find("```js\na\n```\ntext\n```javascript\nb\n```\n~~~JS\nc\n~~~"));
        assertEquals(
                Optional.of(new JsBlocks.Found("a", 0)),
                JsBlocks.find("```json\n{}\n```\n```js\na\n```\n```ts\nb\n```\n```\nc\n```\n```python\nd\n```"));
        assertEquals(
                Optional.of(new JsBlocks.Found("a", 1)),
                JsBlocks.find("```js\na\n```\n```js\nb\n"),
                "an unclosed last block counts");
        assertEquals(
                Optional.of(new JsBlocks.Found("const s = \"```js\";", 0)),
                JsBlocks.find("````js\nconst s = \"```js\";\n````"));
        assertEquals(Optional.empty(), JsBlocks.find("```ts\nx\n```"));
        assertEquals(Optional.empty(), JsBlocks.find(null));
    }

    @Test
    void unclosedBlockRunsToTheEnd() {
        assertEquals(Optional.of("api.grep({pattern: 'x'})"), JsBlocks.first("```js\napi.grep({pattern: 'x'})\n"));
        assertEquals(Optional.of(""), JsBlocks.first("```js\n```"));
    }

    /** Spec 083: code that would have run in a js block, and replies that only talk about code. */
    @Test
    void unrunCode() {
        String user = "const r = api.readFile(\"/w/README.md\");\nr.length > 6000 ? r.slice(0, 6000) : r;\n```\n```";
        assertEquals("code outside a code block", JsBlocks.unrun(user), "the reply from the report");
        assertEquals("code outside a code block", JsBlocks.unrun("Let me look.\napi.listFiles({glob: \"*.md\"})"));
        assertEquals("code outside a code block", JsBlocks.unrun("JSON.parse(api.grep({pattern: \"TODO\"})).matches"));
        assertEquals("a code block with no js label", JsBlocks.unrun("```\napi.readFile('a.txt')\n```"));
        assertEquals(
                "a code block marked ts, not js",
                JsBlocks.unrun("```ts\nconst x: string = api.readFile('a.txt');\n```"));
        assertNull(JsBlocks.unrun("```js\napi.readFile('a.txt')\n```"), "it runs");
        assertNull(JsBlocks.unrun("I read it with api.readFile and changed two lines."), "prose");
        assertNull(JsBlocks.unrun("Use `api.readFile(path)` to read a file."), "inline code in prose");
        assertNull(JsBlocks.unrun("```json\n{\"a\": 1}\n```\nDone."), "a block without api calls");
        assertNull(JsBlocks.unrun("All done: a.txt says new."));
        assertNull(JsBlocks.unrun(null));
    }

    /** Spec 160 (SpotBugs REDOS): a reply line of spaces is checked in linear time; before, 30,000 spaces took about 25 s. */
    @Test
    void unrunIsLinearOnLongLines() {
        assertTimeoutPreemptively(java.time.Duration.ofSeconds(5), () -> {
            assertNull(JsBlocks.unrun("const a=" + " ".repeat(200_000) + "x"));
            assertNull(JsBlocks.unrun("const" + " ".repeat(200_000) + "x"));
            assertNull(JsBlocks.unrun("let " + "a ".repeat(100_000)));
            assertEquals(
                    "code outside a code block",
                    JsBlocks.unrun("const a =" + " ".repeat(200_000) + "api.readFile('x')"));
        });
    }

    private static void runs(String code, String reply) {
        assertEquals(Optional.of(new JsBlocks.Found(code, 0, true)), JsBlocks.find(reply), reply);
        assertNull(JsBlocks.unrun(reply), "it runs, so there is nothing to remind of");
    }

    /** Spec 221, AC-01: code that ends with a bare closing fence and lacks only its opening line runs. */
    @Test
    void codeWithoutItsOpeningLineRuns() {
        runs("const r = api.readFile('a.txt');\nr.length", "const r = api.readFile('a.txt');\nr.length\n```");
        runs(
                "api.listFiles({glob: '*.md'})",
                "I'll look at the files (it's quick): \n\napi.listFiles({glob: '*.md'})\n```\n\n");
        runs(
                "// read it\napi.readFile('a.txt')",
                "First, for example, the file.\n// read it\napi.readFile('a.txt')\n```");
        runs("/* read */\napi.readFile('a.txt')", "/* read */\napi.readFile('a.txt')\n~~~");
        runs(
                "const files = ['a', 'b'];\nfor (const f of files) {\n  api.readFile(f);\n}",
                "I use `api.readFile(path)` for both.\nconst files = ['a', 'b'];\nfor (const f of files) {\n  api.readFile(f);\n}\n```");
        runs(
                "function f(p) {\n  return api.readFile(p);\n}\nf('a')",
                "function f(p) {\n  return api.readFile(p);\n}\nf('a')\n```");
        runs(
                "try {\n  api.readFile('a');\n} catch (e) { e.message }",
                "try {\n  api.readFile('a');\n} catch (e) { e.message }\n```");
        runs("const {a, b} = JSON.parse(api.tools());", "const {a, b} = JSON.parse(api.tools());\r\n```\r\n");
        runs("const all = [...api.tools()];", "js\nconst all = [...api.tools()];\n```");
        runs("const r = api.readFile('a.txt')", "const r = api.readFile('a.txt')\n````");
    }

    private static void doesntRun(String reason, String reply) {
        assertEquals(Optional.empty(), JsBlocks.find(reply), reply);
        assertEquals(reason, JsBlocks.unrun(reply), reply);
    }

    /** Spec 221, AC-02: anything less clear stays unrun; what calls the api gets a reminder. */
    @Test
    void unclearRepliesDontRun() {
        String outside = "code outside a code block";
        // Prose with a stray fence, and code that calls nothing.
        doesntRun(null, "I read it with `api.readFile(path)` and changed two lines.\n```");
        doesntRun(null, "let me check the files, for example a.txt; try it, do it, if you like (all of it)\n```");
        doesntRun(null, "const a = 1;\na + 1\n```");
        doesntRun(null, "// api.readFile('a') would read it\nconst a = 1;\n```");
        // A block of its own, whatever its label.
        doesntRun("a code block with no js label", "```\napi.readFile('a.txt')\n```");
        doesntRun("a code block with no js label", "```\napi.readFile('a.txt')");
        doesntRun("a code block marked ts, not js", "```ts\nconst x: string = api.readFile('a.txt');\n```");
        // The label is on the prose's line, or stands alone without its fence.
        doesntRun(outside, "For example: ```ts\nconst x = api.readFile('a.txt');\n```");
        doesntRun(outside, "typescript\nconst x = api.readFile('a.txt');\n```");
        // No closing fence (a reply cut short), text after it, or more than one fence.
        doesntRun(outside, "const x = api.readFile('a.txt');");
        doesntRun(outside, "const x = api.readFile('a.txt');\n```\nThat reads it.");
        doesntRun(outside, "const x = api.readFile('a.txt');\n```\n```");
        doesntRun(outside, "api.writeFile('a.md', `\n```sh\nls\n```\n`);\n```");
        doesntRun(outside, "const x = api.readFile('a.txt');\n```js");
        // Code above the first line that starts like code: running only the rest would do half of it.
        doesntRun(outside, "text = api.readFile('a.txt')\nconst n = 1;\napi.writeFile('b.txt', text)\n```");
        doesntRun(outside, "names.map(n => {\n  return n;\n})\nconst x = api.readFile('a.txt');\n```");
        doesntRun(outside, "['a'].forEach(f => api.deleteFile(f))\nconst x = api.readFile('a.txt');\n```");
    }

    /** Spec 221: code too unclear to run gets its reminder though no line of it starts with an api call. */
    @Test
    void unclearCodeWithAClosingFenceIsUnrun() {
        String outside = "code outside a code block";
        doesntRun(outside, "text = ''\nfor (const f of ['a', 'b']) {\n  text += api.readFile(f)\n}\n```");
        doesntRun(outside, "main()\nfunction main() {\n  return api.readFile('a')\n}\n```");
        doesntRun(outside, "let x: string = '';\nif (!x) {\n  x = api.readFile('a')\n}\n```");
    }

    /** Whatever its form, code that calls the api or a saved function above a lone closing fence never ends the turn as done. */
    @Test
    void aCallAboveALoneClosingFenceRunsOrIsUnrun() {
        for (String code : new String[] {
            "console.log(api.readFile('a.txt'));",
            "return api.readFile('a.txt');",
            "[...api.tools()].length",
            "({a: api.readFile('a')})",
            "['a','b'].map(f => api.readFile(f)).join()",
            "await Promise.all([api.readFile('a')]);",
            "(async () => {\n  api.readFile('a');\n})()",
            "x = `${api.readFile('a')}`",
            "out(`a`, api.readFile(`b`))",
            "['src/*.js'].map(g => api.listFiles(g))",
            "/* read */ api.readFile('a')",
            "[fn.fixImports('src')]",
            "I read it with api.readFile(path) and changed two lines."
        }) {
            for (String reply : new String[] {code + "\n```", "Let me look.\n\n" + code + "\n```\n"}) {
                assertTrue(JsBlocks.find(reply).isPresent() || JsBlocks.unrun(reply) != null, reply);
            }
        }
        runs("fn.fixImports('src')", "fn.fixImports('src')\n```");
        runs("const n = fn.fixImports('src');\nn", "I'll fix them.\nconst n = fn.fixImports('src');\nn\n```");
        assertNull(JsBlocks.unrun("/*\n * api.readFile('a')\n */\nconst a = 1;\n```"), "only in a comment");
        assertNull(JsBlocks.unrun("Use fn.fixImports('src') for that."), "a sentence without a fence");
    }

    /** Code on the opening line would be taken for the block's label. */
    @Test
    void codeOnTheOpeningLineIsUnrun() {
        String reason = "a code block with code on its opening line";
        assertEquals(reason, JsBlocks.unrun("```api.readFile('a.txt')\n```"));
        assertEquals(reason, JsBlocks.unrun("```const r = api.readFile('a.txt');\nr.length\n```"));
        assertNull(JsBlocks.unrun("```python api.readFile('a.txt')\n```"));
    }

    /** Code whose closing fence isn't alone at the end doesn't run, but isn't taken for the answer either. */
    @Test
    void codeAroundAStrayFenceIsUnrun() {
        String code = "console.log(api.readFile('a.txt'));";
        for (String reply : new String[] {
            code + "\n```\nThat reads it.",
            code + "\n```\n```",
            code + "\n```\n\nOutput:\n```\nold\n```",
            code + "\n```\n```json\n{}\n```",
            "```json\n{}\n```\n" + code + "\n```\nDone.",
            code + "```",
            code + " ```\nThat reads it.",
            code + "\n    ```",
            code + "\n\t```\nThat reads it.",
            "Let me: ```js\n" + code + "\n```"
        }) {
            doesntRun("code outside a code block", reply);
        }
        doesntRun("a js block indented too far", "1. Read it:\n\n    ```js\n    " + code + "\n    ```");
        assertNull(JsBlocks.unrun("1. Read it:\n\n    ```python\n    api.readFile('a')\n    ```"));
        assertNull(JsBlocks.unrun("Use ```api.readFile(path)```"), "inline code");
    }

    /** A finished answer names calls in backticks, whatever else is on its line. */
    @Test
    void callsInBackticksArentCode() {
        for (String line : new String[] {
            "`api.readFile(path)`",
            "It uses `api.readFile(path)`; nothing else changed.",
            "Reads & writes: `api.readFile(p)` \u2192 `api.writeFile(p, s)`",
            "| `api.readFile(path)` | reads |",
            "With path=a.txt, `api.readFile(path)` => its text."
        }) {
            doesntRun(null, line + "\n```");
            doesntRun(null, "Done.\n```\n" + line);
        }
        doesntRun("code outside a code block", "out(`a`, api.readFile(`b`))\n```");
    }

    /** {@code fn.apply(} belongs to a function called fn; any other call on it is a saved function's, in blocks too. */
    @Test
    void savedFunctionsCount() {
        for (String own : new String[] {"apply", "call", "bind", "toString"}) {
            assertNull(JsBlocks.unrun("```ts\nreturn fn." + own + "(this)\n```"), own);
            doesntRun(null, "fn." + own + "(this)\n```");
        }
        assertEquals("a code block with no js label", JsBlocks.unrun("```\nfn.fixImports('src')\n```"));
        assertEquals("a code block marked ts, not js", JsBlocks.unrun("```ts\nfn.fixImports('src')\n```"));
        assertEquals("a code block with no js label", JsBlocks.unrun("```\nfn.applyAll('src')\n```"));
        String whole = "fn.backup?.('a.txt')\nfn.log`gone`\napi.deleteFile('a.txt')";
        runs(whole, whole + "\n```");
    }

    /** What is dropped above the code must read as words; a statement there would be left out of the run. */
    @Test
    void onlyWordsAreDroppedAboveTheCode() {
        String code = "api.deleteFile('a.txt')";
        for (String above : new String[] {
            "backup('a.txt'); // keep a copy first",
            "backup('a.txt') // keep a copy first",
            "backup ('a.txt')",
            "throw 'stop'",
            "return // not yet",
            "return",
            "dry && process.exit()",
            "dry || process.exit()",
            "cfg['x'] = 1",
            "count++",
            "count--",
            "delete cfg.x",
            "import x from 'y'",
            "export default x",
            "'use strict'",
            "main",
            "typescript",
            "let a, b",
            "sum = a + b",
            "see https://example.com/x for it",
            "x => x",
            ".then(x)",
            "it is `${x}` here"
        }) {
            assertEquals(Optional.empty(), JsBlocks.find(above + "\n" + code + "\n```"), above);
            assertEquals(Optional.empty(), JsBlocks.find("First this.\n" + above + "\n\n" + code + "\n```"), above);
            assertEquals("code outside a code block", JsBlocks.unrun(above + "\n" + code + "\n```"), above);
        }
        for (String above : new String[] {
            "I'll delete it (it's a copy), then check \u2014 once.",
            "Now `a.txt` goes, with `api.deleteFile(path)`:",
            "## Step 2: delete a.txt",
            "- First, a.txt!",
            "1. **Delete** the \"old\" file?",
            "Ich l\u00f6sche die Datei.",
            "JavaScript",
            "js"
        }) {
            runs(code, above + "\n" + code + "\n```");
        }
        String whole = "fn.backup('a.txt'); // keep a copy first\n" + code;
        runs(whole, whole + "\n```");
    }

    /** Only the api's own methods count, in blocks that could be meant as js: the user's project may have an "api" too. */
    @Test
    void theUsersOwnApiIsntCode() {
        for (String label : new String[] {"", "ts", "typescript", "tsx", "python", "java", "go", "kotlin", "diff"}) {
            assertNull(
                    JsBlocks.unrun("The client:\n```" + label + "\nconst r = api.get('/x');\napi.post(r)\n```"), label);
        }
        assertNull(JsBlocks.unrun("const users = api.get('/users')"), "outside a block too");
        assertNull(JsBlocks.unrun("api.get('/users')\n```"));
        for (String label :
                new String[] {"python", "Java", "go", "kotlin", "c++", "c#", "diff", "hook", "json", "md"}) {
            assertNull(JsBlocks.unrun("```" + label + "\napi.readFile('a.txt')\n```"), label);
        }
        for (String label : new String[] {
            "ts",
            "TypeScript",
            "jsx",
            "mjs",
            "js:a.js",
            "{.js}",
            "tool_code",
            "tool_call",
            "code",
            "run",
            "javascipt",
            "text",
            "bash"
        }) {
            assertEquals(
                    "a code block marked " + label + ", not js",
                    JsBlocks.unrun("```" + label + "\napi.readFile('a.txt')\n```"));
        }
    }

    /** The names come from api.d.ts, the text the model gets. */
    @Test
    void everyMethodOfTheApiCounts() {
        java.util.List<String> names = dev.jharness.sandbox.ApiDocs.shipped().methods();
        assertTrue(names.contains("readFile") && names.contains("tool"), names.toString());
        for (String name : names) {
            assertEquals("a code block with no js label", JsBlocks.unrun("```\napi." + name + "()\n```"), name);
            assertNull(JsBlocks.unrun("```\napi." + name + "X()\n```"), name);
        }
    }

    /** A hook's {@code call.api} is a field, not a call of the api, so a drafted hook gets no reminder. */
    @Test
    void aFieldNamedApiIsntACall() {
        assertNull(JsBlocks.unrun(
                "```hook\nfunction preTool(call) {\n  if (call.api.startsWith('git')) return null;\n}\n```"));
        assertNull(JsBlocks.unrun("const write = call.api.startsWith('write');"));
        assertEquals("a code block with no js label", JsBlocks.unrun("```\n[...api.tools()]\n```"));
    }

    /** Spec 160: the patterns stay linear on long replies made to slow them. */
    @Test
    void codeWithoutItsOpeningLineIsLinearOnLongReplies() {
        // A few seconds in all; on one of these a quadratic pattern alone takes longer than the limit.
        assertTimeoutPreemptively(java.time.Duration.ofSeconds(60), () -> {
            int n = 200_000;
            for (String part : new String[] {
                " ",
                "`",
                "a ",
                "a",
                "api.",
                "api.a",
                ".",
                "class A extends ",
                "async function ",
                "let a",
                "a.b[",
                "=",
                "${",
                "\n",
                "a\n",
                "`a",
                " \t",
                "/*",
                "const a = ",
                "if (",
                "\r",
                "``\n",
                "* ",
                "fn.a",
                "api.readFile",
                "a (",
                "a--",
                "/* */",
                "a 'b' "
            }) {
                String many = part.repeat(n / part.length());
                for (String start : new String[] {"", "const a", "class A", "a"}) {
                    JsBlocks.find(start + many + "\nconst r = api.readFile('a');\n```");
                    JsBlocks.find(start + many + "\n```");
                    JsBlocks.unrun(start + many + "\n```" + " ".repeat(n));
                }
            }
        });
    }
}
