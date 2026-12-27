import { describe, expect, test } from "bun:test";
import { pageText } from "../../src/net/pagetext.ts";
import { pages } from "../../compare/net/pages.ts";

const of = (html: string) => pageText(html, "https://docs.example.com/guide/start.html");

describe("PageTextTest", () => {
  test("headingsLinksListsAndCode", async () => {
    const { title, text } = await of(pages[0]!);
    expect(title).toBe("Getting started");
    expect(text).toStartWith("# Start\n\nInstall **JHarness** and read [the API](https://docs.example.com/api/index.html)");
    for (const part of ["[this](https://other.example/x)", "## Steps\n\n1. Download\n2. Run `jharness`", "- a\n  - nested", "\n- b", "```java\nint x = 1;\nint y = 2;\n```", "Line\nbreak", "---", "[image: Diagram]"]) expect(text).toContain(part);
    expect(text).not.toContain("\n\n\n");
  });
  test("noScriptsMenusFormsOrHiddenText", async () => {
    const { text } = await of(pages[1]!);
    expect(text).toContain("Body text");
    expect(text).toContain("click");
    for (const gone of ["javascript:", "alert", "Site header", "Home", "hidden one", "hidden two", "hidden three", "enable js", "Go", "svg", "Footer", "tpl", "p{}"]) expect(text).not.toContain(gone);
  });
  test("brokenHtmlAndNoTitle", async () => {
    const { title, text } = await of(pages[2]!);
    expect(title).toBe("");
    // Like a browser, the parser carries the unclosed <b><i> into the next paragraph.
    expect(text).toBe("unclosed **bold _both_**\n\n**_next_**");
    expect(await of("")).toEqual({ title: "", text: "" });
  });
  test("large and hostile pages take a time that grows with their size, and let others run (new here)", async () => {
    const n = 200_000;
    for (const [what, html] of Object.entries({
      paragraphs: "<p>some <b>text</b> &amp; <a href=x>more</a>".repeat(n / 4), nested: "<div>".repeat(n) + "x", formatting: "<b><i><u>".repeat(n / 8) + "x", tables: "<table>".repeat(n / 8) + "x", fostered: "<table>" + "<b>x</b>".repeat(n / 4),
      heading: "<h1>" + "word <i>x</i> ".repeat(n / 4), attributes: "<a " + "b c=d ".repeat(n), entities: "&".repeat(n) + "&amp".repeat(n), spaces: "a" + " ".repeat(n * 5) + "b", opens: "<".repeat(n), comments: "<!--".repeat(n), scripts: "<script><!--".repeat(n / 4),
      misnested: "<a><p>".repeat(n / 8), videos: "<video>".repeat(500) + "<p> ".repeat(n / 4), titles: "<title>&".repeat(n / 4), link: `<a href="${"../".repeat(n / 4)}..">x</a>`, dots: `<a href="${"a/../".repeat(n / 4)}">x</a>`,
    })) {
      let longest = 0, last = performance.now();
      const tick = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now(); }, 1), from = last;
      await of(html);
      const now = performance.now();
      clearInterval(tick);
      longest = Math.max(longest, now - last);
      if (process.env["SHOW"]) console.log(what, Math.round(now - from), Math.round(longest));
      expect(now - from, what + ": ms in all").toBeLessThan(5000);
      expect(longest, what + ": ms without a pause").toBeLessThan(400);
    }
  }, 60_000);
});
