// Turns an HTML page into Markdown-like text for the model (spec 016, AC-06): headings as #, links as [text](absolute-url), list
// items, fenced pre blocks, and no scripts, styles, navigation or hidden elements.
import { isBlank as isJavaBlank, strip } from "../events/paths.ts";
import { trim } from "../config/units.ts";
import { inSlices, STEP } from "../events/slices.ts";
import { childOf, Element, isBlock, isBoundary, keepsSpace, type Node, parse, Text } from "./html.ts";
import { isBlank } from "./htmltokens.ts";
import { resolveUrl } from "./weburl.ts";

export interface PageText { readonly title: string; readonly text: string }

const DROP = new Set("script style noscript svg nav header footer form template iframe button select input textarea head object embed canvas".split(" "));
const BLOCK = new Set("p div section article main aside table tr blockquote figure figcaption dl dt dd address details summary body html".split(" "));
/** Text that is left out of a page: what the browser wouldn't show, by its attributes. */
const isHidden = (e: Element): boolean => e.attrs.has("hidden") || e.attr("aria-hidden").toLowerCase() === "true"
  || /display:[ \t\n\v\f\r]*none/i.test(e.attr("style"));

/**
 * The page's title and text; a large page is read in slices, so that the prompt stays live. The text ends a little after `max`
 * characters, when there are more: a small page can say something long, such as its base address, again and again.
 */
export const pageText = (html: string, base: string, max = Infinity, signal?: AbortSignal): Promise<PageText> => inSlices(reading(html, base, max), signal);

function* reading(html: string, base: string, max: number): Generator<void, PageText> {
  const page = yield* parse(html, base), root = childOf(page.root, "html"), title = first(childOf(root, "head"), "title");
  const titled = title ? strip(trim(spaced(yield* textOf(title)))) : "";
  yield* prune(page.root);
  const out = new Out(max), walker = new Walker(out, page.base);
  try { yield* walker.children(childOf(childOf(page.root, "html"), "body", "frameset"), 0); }
  catch (e) { if (!(e instanceof Enough)) throw e; }
  return { title: titled, text: yield* tidy(out.text()) };
}

function first(e: Element, name: string): Element | undefined {
  for (const c of e.children) if (c instanceof Element) {
    const found = c.name === name ? c : first(c, name);
    if (found) return found;
  }
  return undefined;
}
/** Takes out the elements that aren't the page's text. */
function* prune(root: Element): Generator<void, void> {
  const open = [root];
  for (let e = open.pop(), n = 1; e; e = open.pop(), n++) {
    const kept = e.children.filter(c => !(c instanceof Element) || !DROP.has(c.name) && !isHidden(c));
    if (kept.length < e.children.length) { e.children.length = 0; for (const k of kept) e.children.push(k); }
    for (const c of kept) if (c instanceof Element) open.push(c);
    if (n % STEP === 0) yield;
  }
}

// --- One element's text, as jsoup's Element.text() has it

/** Runs of white space as one space, without the characters that show nothing. */
const spaced = (s: string): string => s.replace(/[\u200b\xad]+/g, "").replace(/[ \t\n\f\r\xa0]+/g, " ");
function* textOf(root: Element): Generator<void, string> {
  const parts: string[] = [];
  let space = false, steps = 0;
  const add = (s: string): void => { if (s !== "") { parts.push(s); space = s.endsWith(" "); } };
  const isInline = (n: Node | undefined): boolean => n instanceof Text || n instanceof Element && !isBlock(n);
  function* children(e: Element, keep: boolean): Generator<void, void> {
    for (const [i, c] of e.children.entries()) {
      if (++steps % STEP === 0) yield;
      if (c instanceof Text) {
        if (keep || c.raw) add(c.text);
        else { const s = spaced(c.text); add(space && s.startsWith(" ") ? s.slice(1) : s); }
      } else if (c instanceof Element) {
        if (parts.length > 0 && !space && (isBlock(c) || c.name === "br" || isBoundary(c) && hasText(c))) add(" ");
        yield* children(c, keepsWithin(c));
        if (!space && isInline(e.children[i + 1]) && (isBoundary(c) || isBlock(c)
          || c.children.some(x => x instanceof Element && isBlock(x)))) { parts.push(" "); space = true; }
      }
    }
  }
  yield* children(root, keepsWithin(root));
  return trim(parts.join(""));
}
/** Whether white space stays as it is: in a pre, and in what lies at most five deep in one. */
function keepsWithin(e: Element): boolean {
  for (let x: Element | null = e, i = 0; x && i < 6; x = x.parent, i++) if (keepsSpace(x)) return true;
  return false;
}
const known = new WeakMap<Element, boolean>();
function hasText(e: Element): boolean {
  const before = known.get(e);
  if (before !== undefined) return before;
  const has = e.children.some(c => c instanceof Text ? !isBlank(c.text) : c instanceof Element && hasText(c));
  known.set(e, has);
  return has;
}
/** All text as it is written, with a line break for each br. */
function wholeText(e: Element): string {
  return e.children.map(c => c instanceof Text ? c.text : c instanceof Element ? (c.name === "br" ? "\n" : "") + wholeText(c) : "").join("");
}

// --- The page

/** How much of the end is kept apart: little, as looking at it after each addition copies it. */
const REACH = 512;
/** The longest address of a link that is shown: api.fetch takes none that is longer. */
const MAX_LINK = 8192;
/** What a line or the text may lose at its ends, beyond ASCII. */
const WHITE = new Set([0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff, ...Array.from({ length: 11 }, (_, i) => 0x2000 + i)]);
/** The text is as long as was asked for. */
class Enough extends Error {}
/** Text that grows at its end, where alone it is looked at and cut. */
class Out {
  readonly #done: string[] = [];
  readonly #max: number;
  /** How many characters `tidy` will surely leave. */
  #sure = 0;
  #end = "";
  constructor(max: number) { this.#max = max; }
  /** @param indent spaces before it, which stay as `s` starts with something else */
  add(s: string, indent = 0): void {
    if (this.#sure > this.#max) throw new Enough();
    this.#sure += indent;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c > 32 && (c < 128 || !WHITE.has(c))) this.#sure++; }
    this.#end += " ".repeat(indent) + s;
    if (this.#end.length < REACH) return;
    // The last character that isn't a space, the one before it and all after them stay within reach.
    let keep = this.#end.length - 1;
    while (keep > 0 && this.#end[keep] === " ") keep--;
    if (keep < 2) return;
    this.#done.push(this.#end.slice(0, keep - 1));
    this.#end = this.#end.slice(keep - 1);
  }
  get last(): string { return this.#end.at(-1) ?? "\n"; }
  /** Starts a line, if one isn't started. */
  line(): void {
    let to = this.#end.length;
    while (to > 0 && this.#end[to - 1] === " ") to--;
    this.#end = this.#end.slice(0, to);
    if (to > 0 && this.#end[to - 1] !== "\n") this.#end += "\n";
  }
  /** Starts a line after an empty one. */
  block(): void {
    this.line();
    if (this.#end.length >= 2 && this.#end.at(-2) !== "\n") this.#end += "\n";
  }
  text(): string { return this.#done.join("") + this.#end; }
}

class Walker {
  readonly #out: Out;
  readonly #base: string;
  #steps = 0;
  constructor(out: Out, base: string) { this.#out = out; this.#base = base; }

  *children(e: Element, depth: number): Generator<void, void> {
    for (const c of e.children) {
      if (++this.#steps % STEP === 0) yield;
      if (c instanceof Text) {
        const s = c.text.replace(/[ \t\n\v\f\r]+/g, " "), { last } = this.#out;
        this.#out.add(s.startsWith(" ") && (last === " " || last === "\n") ? s.slice(1) : s);
      } else if (c instanceof Element) yield* this.#element(c, depth);
    }
  }
  #address(link: string): string {
    if (link.length > MAX_LINK || this.#base.length > MAX_LINK) return "";
    const href = resolveUrl(this.#base, link);
    return href.length > MAX_LINK ? "" : href;
  }
  *#element(e: Element, depth: number): Generator<void, void> {
    const out = this.#out, { name } = e;
    switch (name) {
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
        out.block();
        out.add(`${"#".repeat(Number(name[1]))} ${strip(yield* textOf(e))}`);
        return out.block();
      case "br": return out.add("\n");
      case "hr": out.block(); out.add("---"); return out.block();
      case "pre": {
        const lang = (first(e, "code")?.attr("class") ?? "").split(/[\t\n\f\r ]+/).findLast(c => c.startsWith("language-"))?.slice(9) ?? "";
        out.block();
        out.add(`\`\`\`${lang}\n${stripEnd(wholeText(e))}\n\`\`\``);
        return out.block();
      }
      case "code": return out.add(`\`${yield* textOf(e)}\``);
      case "a": {
        // Each link can cost as much as the base address is long.
        yield;
        const text = strip(yield* textOf(e)), href = e.attrs.has("href") ? this.#address(e.attr("href")) : "";
        return out.add(href === "" || href.startsWith("javascript:") ? text : text === "" ? `<${href}>` : `[${text}](${href})`);
      }
      case "img": {
        const alt = strip(e.attr("alt"));
        return alt === "" ? undefined : out.add(`[image: ${alt}]`);
      }
      case "strong": case "b": case "em": case "i": {
        const mark = name === "strong" || name === "b" ? "**" : "_";
        out.add(mark);
        yield* this.children(e, depth);
        return out.add(mark);
      }
      case "ul": case "ol": {
        // A nested list stays inside its item: no blank lines around it.
        const nested = depth > 0;
        if (nested) out.line(); else out.block();
        let n = 1;
        for (const li of e.children) {
          if (!(li instanceof Element) || li.name !== "li") continue;
          out.line();
          out.add(name === "ol" ? `${n++}. ` : "- ", 2 * depth);
          yield* this.children(li, depth + 1);
        }
        return nested ? undefined : out.block();
      }
      case "td": case "th":
        yield* this.children(e, depth);
        return out.add(" | ");
    }
    if (!BLOCK.has(name)) return yield* this.children(e, depth);
    out.block();
    yield* this.children(e, depth);
    out.block();
  }
}

/** As String.stripTrailing. */
function stripEnd(s: string): string {
  let to = s.length;
  while (to > 0 && isJavaBlank(s[to - 1]!)) to--;
  return s.slice(0, to);
}
/** Strips trailing spaces on each line and makes runs of blank lines one. */
function* tidy(s: string): Generator<void, string> {
  const kept: string[] = [];
  let n = 0;
  for (const l of s.split(/\r\n|\r|\n/)) {
    if (++n % STEP === 0) yield;
    const line = stripEnd(l);
    if (line !== "" || kept.length > 0 && kept.at(-1) !== "") kept.push(line);
  }
  return strip(kept.join("\n"));
}
