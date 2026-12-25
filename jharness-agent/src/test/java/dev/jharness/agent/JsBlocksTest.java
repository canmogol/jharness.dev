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
        doesntRun(null, "I read it with api.readFile(path) and changed two lines.\n```");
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
        // A few seconds in all; a pattern that is quadratic on one of these takes longer than the limit on that one alone.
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
                "* "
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
