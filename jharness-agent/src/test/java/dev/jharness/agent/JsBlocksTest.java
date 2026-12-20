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
}
