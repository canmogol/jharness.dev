// An HTML page as a tree, built as jsoup 1.24.1 builds it (the original's parser): the HTML standard's rules for tags that are
// left out, misnested or in the wrong place, with jsoup's limits, so that a page's text is the same here. Only elements, texts
// and the places of comments and scripts are in it.
import { STEP } from "../events/slices.ts";
import { type Attributes, type Chars, isBlank, lower, type Tag, type Token, Tokens } from "./htmltokens.ts";
import { resolveUrl } from "./weburl.ts";

export type Node = Element | Text | Other;
type Space = "html" | "svg" | "math";
export class Text {
  parent: Element | null = null;
  constructor(readonly text: string, readonly raw: boolean) {}
}
/** A comment, or a script's or style's text. */
export class Other { parent: Element | null = null; }
export class Element {
  parent: Element | null = null;
  readonly children: Node[] = [];
  constructor(readonly name: string, readonly space: Space, readonly attrs: Attributes) {}
  is(name: string): boolean { return this.space === "html" && this.name === name; }
  /** One of several HTML elements. */
  in(names: ReadonlySet<string>): boolean { return this.space === "html" && names.has(this.name); }
  attr(name: string): string { return this.attrs.get(name) ?? ""; }
  append(n: Node): void { n.parent = this; this.children.push(n); }
  insertBefore(n: Node, before: Node): void { n.parent = this; this.children.splice(this.children.lastIndexOf(before), 0, n); }
  child(...names: string[]): Element | undefined { return this.children.find((c): c is Element => c instanceof Element && names.includes(c.name)); }
}
const detach = (n: Node): void => {
  const c = n.parent?.children;
  if (c) c.splice(c.lastIndexOf(n), 1);
  n.parent = null;
};

const set = (names: string): ReadonlySet<string> => new Set(names.split(" "));
const BLOCK = set("html head body frameset script noscript style meta link title frame noframes section nav aside hgroup header footer p h1 h2 h3 h4 h5 h6"
  + " dialog search ul ol pre div blockquote hr address figure figcaption form fieldset dl dt dd li table caption thead tfoot tbody colgroup col tr th td"
  + " details menu plaintext template article main center dir applet marquee listing #root");
const BLOCK_SVG = set("svg femerge femergenode"), BLOCK_MATH = set("math");
const VOID = set("meta link base frame img br wbr embed hr input keygen col area basefont bgsound param source track");
/** Elements whose text is not a text of the page. */
const DATA = set("iframe noembed noframes script style xmp"), RCDATA = set("title textarea");
const KEEPS_SPACE = set("pre listing plaintext title textarea script");
const BOUNDARY = set("button input select textarea option output progress meter img picture audio video canvas object embed iframe");
export const isBlock = (e: Element): boolean => (e.space === "html" ? BLOCK : e.space === "svg" ? BLOCK_SVG : BLOCK_MATH).has(e.name);
export const keepsSpace = (e: Element): boolean => e.in(KEEPS_SPACE);
/** Whether its text stands apart from what is around it, as a button's does. */
export const isBoundary = (e: Element): boolean => e.in(BOUNDARY);

const SCOPE = set("applet caption html marquee object select table td template th"), SCOPE_MATH = set("annotation-xml mi mn mo ms mtext"),
  SCOPE_SVG = set("desc foreignobject title");
const LISTS = set("ol ul"), BUTTONS = set("button"), TABLES = set("html table template"), NONE = set("");
const IMPLIED = set("dd dt li optgroup option p rb rp rt rtc"),
  IMPLIED_MORE = set("caption colgroup dd dt li optgroup option p rb rp rt rtc tbody td tfoot th thead tr");
const SPECIAL = set("address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir div dl dt"
  + " embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main"
  + " marquee menu meta nav noembed noframes noscript object ol p param plaintext pre script search section select source style summary table tbody td"
  + " template textarea tfoot th thead title tr track ul wbr xmp");
const isScope = (e: Element): boolean => (e.space === "html" ? SCOPE : e.space === "svg" ? SCOPE_SVG : SCOPE_MATH).has(e.name);
const isSpecial = (e: Element): boolean => (e.space === "html" ? SPECIAL : e.space === "svg" ? SCOPE_SVG : SCOPE_MATH).has(e.name);

const HEADINGS = set("h1 h2 h3 h4 h5 h6"), TO_HEAD = set("base basefont bgsound link meta noframes script style template title"),
  BODY_BR_HTML = set("body br html"), BODY_BR_HEAD_HTML = set("body br head html");
const P_CLOSERS = set("address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p"
  + " search section summary ul");
const END_CLOSERS = set("address article aside blockquote button center details dialog dir div dl fieldset figcaption figure footer header hgroup listing"
  + " main menu nav ol pre search section select summary ul");
const FORMATTING = set("a b big code em font i nobr s small strike strong tt u"), APPLETS = set("applet marquee object"), MEDIA = set("param source track");
const LI_BREAKERS = set("address div p"), DROPPED_IN_BODY = set("caption col colgroup frame head tbody td tfoot th thead tr");
const T_BODIES = set("tbody tfoot thead"), CELLS = set("td th"), FOSTER = set("table tbody tfoot thead tr"), CELLS_ROW = set("td th tr"),
  TABLE_END_ERRORS = set("body caption col colgroup html tbody td tfoot th thead tr");
const TABLE_PARTS = set("caption col colgroup tbody td tfoot th thead tr"), BODY_EXIT = set("caption col colgroup tbody tfoot thead"),
  ROW_EXIT = set("caption col colgroup tbody tfoot thead tr");
const BODY_END_IGNORED = set("body caption col colgroup html td th tr"), ROW_END_IGNORED = set("body caption col colgroup html td th"),
  CAPTION_END_IGNORED = set("body col colgroup html tbody td tfoot th thead tr");
const CELL_END_IGNORED = set("body caption col colgroup html"), CELL_TABLE = set("table tbody tfoot thead tr"),
  TEMPLATE_TABLE = set("caption colgroup tbody tfoot thead"), TABLE_TO_HEAD = set("script style template");
const FOREIGN_BREAKOUT = set("b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre"
  + " ruby s small span strike strong sub sup table tt u ul var");
const MATH_TEXT = set("mi mn mo ms mtext");
/** The deepest that open elements nest; past it the innermost ends, so that no page can use up the stack. */
const MAX_DEPTH = 512, MAX_FORMATTING = 512, MAX_ATTRIBUTES = 512;

type State = "initial" | "beforeHtml" | "beforeHead" | "inHead" | "afterHead" | "inBody" | "text" | "inTable" | "inTableText" | "inCaption"
  | "inColumnGroup" | "inTableBody" | "inRow" | "inCell" | "inTemplate" | "afterBody" | "inFrameset" | "afterFrameset"
  | "afterAfterBody" | "afterAfterFrameset";
/** Where white space before the next text is a token of its own. */
const WHITE_FIRST: ReadonlySet<State> = new Set<State>(["initial", "beforeHtml", "beforeHead", "inHead", "afterHead", "inColumnGroup", "afterBody",
  "afterAfterBody", "afterAfterFrameset"]);
const start = (name: string): Tag => ({ type: "start", name, attrs: new Map(), selfClosing: false });
const end = (name: string): Tag => ({ type: "end", name, attrs: new Map(), selfClosing: false });

export interface Page { readonly root: Element; readonly base: string }
/** The page's tree, and the address that its links are relative to; pauses now and then. */
export function* parse(html: string, base: string): Generator<void, Page> {
  const b = new Builder(html, base);
  for (let n = 1, more = b.step(); more !== false; more = b.step()) if (more === null || ++n % STEP === 0) yield;
  return { root: b.doc, base: b.base };
}
/** An element's child with this name, made when there is none. */
export function childOf(e: Element, first: string, ...names: string[]): Element {
  const found = e.child(first, ...names);
  if (found) return found;
  const made = new Element(first, "html", new Map());
  e.append(made);
  return made;
}

class Builder {
  readonly doc = new Element("#root", "html", new Map());
  base: string;
  #baseSet = false;
  readonly #tokens: Tokens;
  readonly #stack: Element[] = [];
  #state: State = "initial";
  #original: State = "initial";
  #quirks = false;
  #head: Element | null = null;
  #form: Element | null = null;
  /** The active formatting elements; null is a marker. */
  readonly #formatting: (Element | null)[] = [];
  readonly #templates: State[] = [];
  #pending: string[] = [];
  #framesetOk = true;
  #foster = false;
  /** The open noscript, whose content is read by rules of its own, and the form that was open before it. */
  #noscript: { readonly boundary: Element; readonly form: Element | null } | null = null;

  constructor(html: string, base: string) {
    this.base = base;
    this.#tokens = new Tokens(html, () => this.#stack.length > 0 && this.#current.space !== "html");
  }
  /** Reads one token; false at the end, and null when one is too long to be read at once. */
  step(): boolean | null {
    const t = this.#tokens.read(this.#noscript === null && WHITE_FIRST.has(this.#state) && this.#asHtml("chars"));
    if (!t) return null;
    this.#process(t);
    return t.type !== "eof";
  }

  // --- The open elements

  get #current(): Element { return this.#stack.at(-1)!; }
  #currentIs(name: string): boolean { return this.#stack.at(-1)?.is(name) ?? false; }
  #open(name: string): Element | undefined { return this.#stack.findLast(e => e.is(name)); }
  #remove(e: Element): void { const i = this.#stack.lastIndexOf(e); if (i >= 0) this.#stack.splice(i, 1); }
  /** Closes elements up to the innermost of these; all when none is open. */
  #popTo(...names: string[]): void { for (let e = this.#stack.pop(); e && !names.some(n => e!.is(n)); e = this.#stack.pop()); }
  #clearTo(...names: string[]): void { while (this.#stack.length > 0 && !names.some(n => this.#current.is(n)) && !this.#current.is("html")) this.#stack.pop(); }
  /** Whether such an element is open, with nothing between that bounds the search. */
  #inScope(wanted: ReadonlySet<string> | string | Element, more: ReadonlySet<string> = NONE): boolean {
    for (let i = this.#stack.length - 1; i >= 0; i--) {
      const e = this.#stack[i]!;
      if (typeof wanted === "string" ? e.is(wanted) : wanted instanceof Element ? e === wanted : e.in(wanted)) return true;
      if (isScope(e) || e.in(more)) return false;
    }
    return false;
  }
  #inTable(name: string): boolean {
    const e = this.#stack.findLast(x => x.is(name) || x.in(TABLES));
    return e?.is(name) ?? false;
  }
  #implied(but: string | null = null, names = IMPLIED): void { while (this.#stack.at(-1)?.in(names)
    && !(but !== null && this.#currentIs(but))) this.#stack.pop(); }
  #closeP(): void { if (this.#inScope("p", BUTTONS)) this.#process(end("p")); }
  /** Ends an element after those whose end tag may be left out. */
  #close(name: string, but: string | null = null): void { this.#implied(but); this.#popTo(name); }

  // --- Putting nodes in

  #element({ name, attrs }: Tag, space: Space = "html"): Element { return new Element(name, space, attrs); }
  #put(e: Element): Element {
    while (this.#stack.length >= MAX_DEPTH) this.#prune(this.#stack.pop()!);
    this.#insert(e, this.#stack.at(-1) ?? this.doc);
    this.#stack.push(e);
    return e;
  }
  /** Forgets an element that is closed because too many are open. */
  #prune(e: Element): void {
    if (e === this.#head) this.#head = null;
    if (e === this.#form) this.#form = null;
    this.#forget(e);
    if (e.name === "template") {
      this.#clearFormatting();
      this.#templates.pop();
      this.#reset();
    } else if (e === this.#noscript?.boundary) this.#endNoscript();
  }
  #add(t: Tag): Element {
    const e = this.#put(this.#element(t));
    if (e.in(VOID)) this.#stack.pop();
    return e;
  }
  #addEmpty(t: Tag): Element { const e = this.#put(this.#element(t)); this.#stack.pop(); return e; }
  #addForeign(t: Tag, space: Space): void { this.#put(this.#element(t, space)); if (t.selfClosing) this.#stack.pop(); }
  #addForm(t: Tag, open: boolean): void {
    const e = this.#element(t);
    if (!this.#open("template")) this.#form = e;
    this.#put(e);
    if (!open) this.#stack.pop();
  }
  /** Puts a node into an element, or, when that is a table that can't hold it, before the table. */
  #insert(n: Node, into: Element): void {
    const place = this.#place(into);
    if (place.before) place.parent.insertBefore(n, place.before); else place.parent.append(n);
  }
  #place(into: Element): { parent: Element; before?: Element } {
    if (!this.#foster || !into.in(FOSTER)) return { parent: into };
    for (let i = this.#stack.length - 1; i >= 0; i--) {
      const e = this.#stack[i]!;
      if (e.is("template")) return { parent: e };
      if (e.is("table")) return e.parent ? { parent: e.parent, before: e } : { parent: this.#stack[i - 1]! };
    }
    return { parent: this.#stack[0]! };
  }
  /** Moves a node there, unless that would put it into itself. */
  #adopt(n: Node, into: Element): void {
    const { parent, before } = this.#place(into);
    detach(n);
    if (before && before.parent !== parent || parent === this.doc && parent.children.some(c => c instanceof Element)) return;
    for (let a: Element | null = parent; a; a = a.parent) if (a === n) return;
    if (before) parent.insertBefore(n, before); else parent.append(n);
  }
  #comment(into = this.#stack.at(-1) ?? this.doc): void { into.append(new Other()); }
  #characters(t: Chars, nulls = ""): void {
    const data = t.data.replaceAll("\0", nulls);
    if (data === "") return;
    const into = this.#stack.at(-1) ?? this.doc;
    this.#insert(this.#textNode(data, t, into), into);
  }
  #textNode(data: string, t: Chars, into: Element): Node {
    return !t.raw && (into.in(DATA) || into.space === "svg" && into.name === "script") ? new Other() : new Text(data, t.raw === true);
  }

  // --- The formatting elements, which go on after a block that they were left open before

  #push(e: Element): void {
    let same = 0;
    const last = this.#formatting.length - 1;
    for (let i = last; i >= Math.max(0, last - 12); i--) {
      const x = this.#formatting[i]!;
      if (x === null) break;
      if (x.name === e.name && x.attrs.size === e.attrs.size && [...x.attrs].every(([k, v]) => e.attrs.get(k) === v)) same++;
      if (same === 3) { this.#formatting.splice(i, 1); break; }
    }
    this.#enlist(this.#formatting.length, e);
  }
  #enlist(at: number, e: Element | null): void { this.#formatting.splice(at, 0, e); if (this.#formatting.length > MAX_FORMATTING) this.#formatting.shift(); }
  #forget(e: Element): void { const i = this.#formatting.lastIndexOf(e); if (i >= 0) this.#formatting.splice(i, 1); }
  #clearFormatting(): void { while (this.#formatting.length > 0 && this.#formatting.pop() !== null); }
  #active(name: string): Element | undefined {
    const after = this.#formatting.lastIndexOf(null), i = this.#formatting.findLastIndex(e => e?.name === name);
    return i > after ? this.#formatting[i]! : undefined;
  }
  /** Opens again the formatting elements that were closed by something around them; no more than the last 12. */
  #reconstruct(): void {
    const all = this.#formatting, last = all.at(-1);
    if (!last || this.#stack.includes(last)) return;
    const lowest = Math.max(0, all.length - 12);
    let i = all.length - 1;
    while (i > lowest && all[i - 1] && !this.#stack.includes(all[i - 1]!)) i--;
    for (; i < all.length; i++) all[i] = this.#put(copy(all[i]!));
  }
  /** The end tag of a formatting element that may be misnested. */
  #adoption(t: Tag): void {
    if (this.#currentIs(t.name) && !this.#formatting.includes(this.#current)) { this.#stack.pop(); return; }
    for (let outer = 0; outer < 8; outer++) {
      const format = this.#active(t.name), stack = this.#stack;
      if (!format) return this.#otherEnd(t);
      const at = stack.lastIndexOf(format);
      if (at < 0) return this.#forget(format);
      if (!this.#inScope(format)) return;
      let block = at + 1;
      while (block < stack.length && !isSpecial(stack[block]!)) block++;
      const furthest = stack[block];
      if (!furthest) { stack.length = at; return this.#forget(format); }
      if (at === 0) return;
      const ancestor = stack[at - 1]!;
      let bookmark = format, last = furthest, i = block - 1;
      for (let inner = 1; stack[i] !== format; inner++, i--) {
        const e = stack[i];
        if (!e) return;
        if (inner > 3) this.#forget(e);
        const listed = this.#formatting.lastIndexOf(e);
        if (listed < 0) { this.#remove(e); continue; }
        const again = copy(e);
        this.#formatting[listed] = again;
        stack[i] = again;
        if (last === furthest) bookmark = again;
        detach(last);
        again.append(last);
        last = again;
      }
      this.#adopt(last, ancestor);
      const again = copy(format);
      for (const c of furthest.children.splice(0)) again.append(c);
      furthest.append(again);
      this.#replace(format, again, bookmark);
      this.#remove(format);
      const under = stack.lastIndexOf(furthest);
      stack.splice(under < 0 ? stack.length : under + 1, 0, again);
    }
  }
  #replace(out: Element, by: Element, bookmark: Element): void {
    const at = this.#formatting.indexOf(bookmark);
    if (at >= 0 && bookmark === out) { this.#formatting[at] = by; return; }
    this.#forget(out);
    this.#enlist(at < 0 ? this.#formatting.length : this.#formatting.indexOf(bookmark) + 1, by);
  }

  // --- Which rules apply

  #process(t: Token): void {
    if (this.#noscript && this.#state !== "text") this.#inNoscript(t);
    else if (this.#asHtml(t.type, t.type === "start" ? t.name : "")) this.#by(this.#state, t);
    else this.#foreign(t);
  }
  /** Whether a token is read by HTML's rules, not by those for SVG and MathML. */
  #asHtml(type: Token["type"], name = ""): boolean {
    const e = this.#stack.at(-1);
    if (!e || e.space === "html" || type === "eof") return true;
    if (e.space === "math" && MATH_TEXT.has(e.name) && (type === "chars" || type === "start" && name !== "mglyph" && name !== "malignmark")) return true;
    return e.space === "math" && e.name === "annotation-xml" && type === "start" && name === "svg" || isHtmlIntegration(e)
      && (type === "start" || type === "chars");
  }
  #reset(): void {
    for (let i = this.#stack.length - 1; i >= 0; i--) {
      const e = this.#stack[i]!, name = e.space === "html" ? e.name : "";
      if (i > 0 && CELLS.has(name)) { this.#state = "inCell"; return; }
      if (i > 0 && name === "head") { this.#state = "inHead"; return; }
      if (name === "html") { this.#state = this.#head ? "afterHead" : "beforeHead"; return; }
      const s = name === "template" ? this.#templates.at(-1) : T_BODIES.has(name) ? "inTableBody"
        : ({ tr: "inRow", caption: "inCaption", colgroup: "inColumnGroup", table: "inTable", body: "inBody", frameset: "inFrameset" } as Record<string,
          State>)[name];
      if (s) { this.#state = s; return; }
    }
    this.#state = "inBody";
  }
  #by(state: State, t: Token): void {
    switch (state) {
      case "initial": return this.#initial(t);
      case "beforeHtml": return this.#beforeHtml(t);
      case "beforeHead": return this.#beforeHead(t);
      case "inHead": return this.#inHead(t);
      case "afterHead": return this.#afterHead(t);
      case "inBody": return this.#inBody(t);
      case "text": return this.#inText(t);
      case "inTable": return this.#inTableRules(t);
      case "inTableText": return this.#inTableText(t);
      case "inCaption": return this.#inCaption(t);
      case "inColumnGroup": return this.#inColumnGroup(t);
      case "inTableBody": return this.#inTableBody(t);
      case "inRow": return this.#inRow(t);
      case "inCell": return this.#inCell(t);
      case "inTemplate": return this.#inTemplate(t);
      case "afterBody": return this.#afterBody(t);
      case "inFrameset": return this.#inFrameset(t);
      case "afterFrameset": return this.#afterFrameset(t);
      case "afterAfterBody": return this.#afterAfterBody(t);
      case "afterAfterFrameset": return this.#afterAfterFrameset(t);
    }
  }
  /** Goes on in another state with the same token. */
  #again(state: State, t: Token): void { this.#state = state; this.#process(t); }
  /** Opens an element whose text isn't markup. */
  #textOf(t: Tag): void {
    const mode = modeOf(t.name, "html");
    if (mode) this.#tokens.mode(mode);
    this.#original = this.#state;
    this.#state = "text";
    this.#add(t);
  }

  // --- The rules, state by state

  #initial(t: Token): void {
    if (white(t)) return;
    if (t.type === "comment") return this.#comment();
    this.#state = "beforeHtml";
    if (t.type === "doctype") { this.doc.append(new Other()); this.#quirks = t.quirks; }
    else { this.#quirks = true; this.#process(t); }
  }
  #beforeHtml(t: Token): void {
    if (t.type === "doctype") return;
    if (t.type === "comment") return this.#comment();
    if (white(t)) return this.#characters(t as Chars);
    if (t.type === "start" && t.name === "html") { this.#add(t); this.#state = "beforeHead"; return; }
    if (t.type === "end" && !BODY_BR_HEAD_HTML.has(t.name)) return;
    this.#process(start("html"));
    this.#again("beforeHead", t);
  }
  #beforeHead(t: Token): void {
    if (white(t)) return this.#characters(t as Chars);
    if (t.type === "comment") return this.#comment();
    if (t.type === "doctype") return;
    if (t.type === "start" && t.name === "html") return this.#inBody(t);
    if (t.type === "start" && t.name === "head") { this.#head = this.#add(t); this.#state = "inHead"; return; }
    if (t.type === "end" && !BODY_BR_HEAD_HTML.has(t.name)) return;
    this.#process(start("head"));
    this.#process(t);
  }
  #inHead(t: Token): void {
    if (white(t)) return this.#characters(t as Chars);
    if (t.type === "comment") return this.#comment();
    if (t.type === "doctype") return;
    if (t.type === "start") switch (t.name) {
      case "html": return this.#inBody(t);
      case "base": {
        const e = this.#addEmpty(t), href = e.attrs.has("href") && !this.#baseSet ? resolveUrl(this.base, e.attr("href")) : "";
        if (href !== "") { this.base = href; this.#baseSet = true; }
        return;
      }
      case "basefont": case "bgsound": case "link": case "meta": this.#addEmpty(t); return;
      case "title": case "noframes": case "style": case "script": return this.#textOf(t);
      case "noscript": return this.#startNoscript(t);
      case "head": return;
      case "template":
        this.#add(t);
        this.#enlist(this.#formatting.length, null);
        this.#framesetOk = false;
        this.#state = "inTemplate";
        this.#templates.push("inTemplate");
        return;
    }
    if (t.type === "end") {
      if (t.name === "head") { this.#stack.pop(); this.#state = "afterHead"; return; }
      if (t.name === "template") {
        if (!this.#open("template")) return;
        this.#implied(null, IMPLIED_MORE);
        this.#popTo("template");
        this.#clearFormatting();
        this.#templates.pop();
        return this.#reset();
      }
      if (!BODY_BR_HTML.has(t.name)) return;
    }
    this.#process(end("head"));
    this.#process(t);
  }
  #startNoscript(t: Tag): void {
    this.#noscript = { boundary: this.#add(t), form: this.#form };
    this.#form = null;
  }
  #endNoscript(): void {
    const { boundary, form } = this.#noscript!, at = this.#stack.lastIndexOf(boundary);
    if (at >= 0) this.#stack.length = at;
    this.#noscript = null;
    this.#form = form;
  }
  #inNoscript(t: Token): void {
    switch (t.type) {
      case "start": {
        const mode = modeOf(t.name, "html"), e = this.#add(t);
        if (mode && t.selfClosing) { if (this.#stack.at(-1) === e) this.#stack.pop(); }
        else if (mode) { this.#tokens.mode(mode); this.#original = this.#state; this.#state = "text"; }
        this.#framesetOk = false;
        return;
      }
      case "end":
        if (t.name === "noscript") return this.#endNoscript();
        if (this.#stack.slice(this.#stack.lastIndexOf(this.#noscript!.boundary) + 1).some(e => e.name === t.name)) this.#popTo(t.name);
        return;
      case "comment": return this.#comment();
      case "chars":
        this.#characters(t);
        if (!isBlank(t.data.replaceAll("\0", ""))) this.#framesetOk = false;
        return;
      case "eof": this.#endNoscript(); return this.#process(t);
    }
  }
  #afterHead(t: Token): void {
    if (white(t)) return this.#characters(t as Chars);
    if (t.type === "comment") return this.#comment();
    if (t.type === "doctype") return;
    if (t.type === "start") {
      if (t.name === "html") return this.#inBody(t);
      if (t.name === "body") { this.#add(t); this.#framesetOk = false; this.#state = "inBody"; return; }
      if (t.name === "frameset") { this.#add(t); this.#state = "inFrameset"; return; }
      if (t.name === "head") return;
      if (TO_HEAD.has(t.name)) {
        const head = this.#head;
        if (head) this.#stack.push(head);
        this.#inHead(t);
        if (head) this.#remove(head);
        return;
      }
    } else if (t.type === "end") {
      if (t.name === "template") return this.#inHead(t);
      if (!BODY_BR_HTML.has(t.name)) return;
    }
    this.#process(start("body"));
    this.#framesetOk = true;
    this.#process(t);
  }

  #inBody(t: Token): void {
    switch (t.type) {
      case "comment": return this.#comment();
      case "doctype": return;
      case "start": return this.#bodyStart(t);
      case "end": return this.#bodyEnd(t);
      case "eof": if (this.#templates.length > 0) this.#inTemplate(t); return;
      case "chars": {
        const data = t.data.replaceAll("\0", "");
        if (data === "") return;
        this.#reconstruct();
        this.#characters(t);
        if (!isBlank(data)) this.#framesetOk = false;
      }
    }
  }
  #bodyStart(t: Tag): void {
    const { name } = t;
    switch (name) {
      case "a": {
        if (this.#active("a")) {
          this.#process(end("a"));
          const left = this.#open("a");
          if (left) { this.#forget(left); this.#remove(left); }
        }
        this.#reconstruct();
        return this.#push(this.#add(t));
      }
      case "b": case "big": case "code": case "em": case "font": case "i": case "s": case "small": case "strike": case "strong": case "tt": case "u":
        this.#reconstruct();
        return this.#push(this.#add(t));
      case "nobr":
        this.#reconstruct();
        if (this.#inScope("nobr")) { this.#process(end("nobr")); this.#reconstruct(); }
        return this.#push(this.#add(t));
      case "li": case "dd": case "dt": {
        this.#framesetOk = false;
        const li = name === "li", lowest = li ? 1 : Math.max(0, this.#stack.length - 25);
        for (let i = this.#stack.length - 1; i >= lowest; i--) {
          const e = this.#stack[i]!;
          if (li ? e.name === "li" : e.name === "dd" || e.name === "dt") { this.#process(end(e.name)); break; }
          if (isSpecial(e) && !LI_BREAKERS.has(e.name)) break;
        }
        this.#closeP();
        this.#add(t);
        return;
      }
      case "html": if (!this.#open("template") && this.#stack[0]) merge(t, this.#stack[0]); return;
      case "body": {
        if (this.#stack[1]?.name !== "body" || this.#open("template")) return;
        this.#framesetOk = false;
        const body = this.#open("body");
        if (body) merge(t, body);
        return;
      }
      case "frameset": {
        const second = this.#stack[1];
        if (second?.name !== "body" || !this.#framesetOk) return;
        detach(second);
        this.#stack.length = 1;
        this.#add(t);
        this.#state = "inFrameset";
        return;
      }
      case "form":
        if (this.#form && !this.#open("template")) return;
        if (this.#inScope("p", BUTTONS)) this.#close("p", "p");
        return this.#addForm(t, true);
      case "plaintext":
        this.#closeP();
        this.#add(t);
        return this.#tokens.mode("plaintext");
      case "button":
        if (this.#inScope("button")) { this.#process(end("button")); return this.#process(t); }
        this.#reconstruct();
        this.#add(t);
        this.#framesetOk = false;
        return;
      case "table":
        if (!this.#quirks) this.#closeP();
        this.#add(t);
        this.#framesetOk = false;
        this.#state = "inTable";
        return;
      case "input":
        if (this.#inScope("select")) this.#popTo("select");
        this.#reconstruct();
        if (lower(this.#addEmpty(t).attr("type")) !== "hidden") this.#framesetOk = false;
        return;
      case "hr":
        this.#closeP();
        if (this.#inScope("select")) this.#implied();
        this.#addEmpty(t);
        this.#framesetOk = false;
        return;
      case "image":
        t.name = "img";
        return this.#process(t);
      case "textarea":
        this.#tokens.skipLineEnd();
        this.#framesetOk = false;
        return this.#textOf(t);
      case "xmp":
        this.#closeP();
        this.#reconstruct();
        this.#framesetOk = false;
        return this.#textOf(t);
      case "iframe": this.#framesetOk = false; return this.#textOf(t);
      case "noembed": return this.#textOf(t);
      case "noscript": this.#reconstruct(); return this.#startNoscript(t);
      case "select":
        if (this.#inScope("select")) return this.#popTo("select");
        this.#reconstruct();
        this.#add(t);
        this.#framesetOk = false;
        return;
      case "math": case "svg": this.#reconstruct(); return this.#addForeign(t, name);
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
        this.#closeP();
        if (HEADINGS.has(this.#stack.at(-1)?.name ?? "")) this.#stack.pop();
        this.#add(t);
        return;
      case "pre": case "listing":
        this.#closeP();
        this.#add(t);
        this.#tokens.skipLineEnd();
        this.#framesetOk = false;
        return;
      case "option": case "optgroup":
        if (this.#inScope("select")) this.#implied(name === "option" ? "optgroup" : null);
        else if (this.#currentIs("option")) this.#process(end("option"));
        this.#reconstruct();
        this.#add(t);
        return;
      case "rb": case "rtc": case "rp": case "rt":
        if (this.#inScope("ruby")) this.#implied(name === "rp" || name === "rt" ? "rtc" : null);
        this.#add(t);
        return;
      case "area": case "br": case "embed": case "img": case "keygen": case "wbr":
        this.#reconstruct();
        this.#addEmpty(t);
        this.#framesetOk = false;
        return;
    }
    if (TO_HEAD.has(name)) return this.#inHead(t);
    if (P_CLOSERS.has(name)) { this.#closeP(); this.#add(t); return; }
    if (MEDIA.has(name)) { this.#addEmpty(t); return; }
    if (DROPPED_IN_BODY.has(name)) return;
    this.#reconstruct();
    this.#add(t);
    if (!APPLETS.has(name)) return;
    this.#enlist(this.#formatting.length, null);
    this.#framesetOk = false;
  }
  #bodyEnd(t: Tag): void {
    const { name } = t;
    switch (name) {
      case "template": return this.#inHead(t);
      case "li": if (this.#inScope("li", LISTS)) this.#close("li", "li"); return;
      case "dd": case "dt": if (this.#inScope(name)) this.#close(name, name); return;
      case "body": if (this.#inScope("body")) this.#state = "afterBody"; return;
      case "html": if (this.#open("body")) this.#again("afterBody", t); return;
      case "form": {
        const form = this.#form, inside = this.#open("template") !== undefined;
        if (!inside) this.#form = null;
        if (!inside && !form || !this.#inScope("form")) return;
        this.#implied();
        if (inside) this.#popTo("form"); else this.#remove(form!);
        return;
      }
      case "p":
        if (this.#inScope("p", BUTTONS)) return this.#close("p", "p");
        this.#process(start("p"));
        return this.#process(t);
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
        if (!this.#inScope(HEADINGS)) return;
        this.#implied(name);
        return this.#popTo(...HEADINGS);
      case "br": return this.#process(start("br"));
    }
    if (FORMATTING.has(name)) return this.#adoption(t);
    if (!END_CLOSERS.has(name) && !APPLETS.has(name)) return this.#otherEnd(t);
    // jsoup asks here whether an element called "name" is in scope, and then does nothing.
    if (APPLETS.has(name) && this.#inScope("name") || !this.#inScope(name)) return;
    this.#close(name);
    if (APPLETS.has(name)) this.#clearFormatting();
  }
  #otherEnd({ name }: Tag): void {
    if (!this.#open(name)) return;
    for (let i = this.#stack.length - 1; i >= 0; i--) {
      if (this.#stack[i]!.name === name) return this.#close(name, name);
      if (isSpecial(this.#stack[i]!)) return;
    }
  }
  #inText(t: Token): void {
    if (t.type === "chars") return this.#characters(t);
    if (t.type !== "end" && t.type !== "eof") return;
    this.#stack.pop();
    this.#state = this.#original === "text" && t.type === "eof" ? "inBody" : this.#original;
    if (t.type === "eof") this.#process(t);
  }

  #inTableRules(t: Token): void {
    if (t.type === "chars" && FOSTER.has(this.#stack.at(-1)?.name ?? "")) {
      this.#pending = [];
      this.#original = this.#state;
      return this.#again("inTableText", t);
    }
    if (t.type === "comment") return this.#comment();
    if (t.type === "doctype") return;
    if (t.type === "eof") return this.#inBody(t);
    if (t.type === "end") {
      if (t.name === "table") { if (this.#inTable("table")) { this.#popTo("table"); this.#reset(); } return; }
      if (TABLE_END_ERRORS.has(t.name)) return;
      if (t.name === "template") return this.#inHead(t);
    }
    if (t.type === "start") {
      const { name } = t, into = (state: State): void => { this.#clearTo("table", "template");
        if (state === "inCaption") this.#enlist(this.#formatting.length, null); this.#add(t); this.#state = state; };
      if (name === "caption") return into("inCaption");
      if (name === "colgroup") return into("inColumnGroup");
      if (T_BODIES.has(name)) return into("inTableBody");
      if (name === "col" || CELLS_ROW.has(name)) {
        this.#clearTo("table", "template");
        this.#process(start(name === "col" ? "colgroup" : "tbody"));
        return this.#process(t);
      }
      if (name === "table") {
        if (!this.#inTable("table")) return;
        const before = this.#state;
        this.#popTo("table");
        this.#reset();
        if (this.#state === before) this.#add(t); else this.#process(t);
        return;
      }
      if (TABLE_TO_HEAD.has(name)) return this.#inHead(t);
      if (name === "noscript") return this.#startNoscript(t);
      if (name === "input" && lower(t.attrs.get("type") ?? "") === "hidden") { this.#addEmpty(t); return; }
      if (name === "form") { if (!this.#form || this.#open("template")) this.#addForm(t, false); return; }
    }
    this.#fostered(t);
  }
  /** Reads what doesn't belong in a table as if it stood in the body; it goes before the table. */
  #fostered(t: Token): void {
    const before = this.#foster;
    this.#foster = true;
    this.#inBody(t);
    this.#foster = before;
  }
  #inTableText(t: Token): void {
    if (t.type === "chars") {
      const data = t.data.replaceAll("\0", "");
      if (data !== "") this.#pending.push(data);
      return;
    }
    for (const data of this.#pending.splice(0)) {
      const c: Chars = { type: "chars", data };
      if (isBlank(data)) this.#characters(c); else this.#fostered(c);
    }
    this.#again(this.#original, t);
  }
  #inCaption(t: Token): void {
    const ends = t.type === "end" && t.name === "caption";
    if (!ends && !(t.type === "start" && TABLE_PARTS.has(t.name) || t.type === "end" && t.name === "table")) {
      if (!(t.type === "end" && CAPTION_END_IGNORED.has(t.name))) this.#inBody(t);
      return;
    }
    if (!this.#inTable("caption")) return;
    this.#close("caption");
    this.#clearFormatting();
    this.#state = "inTable";
    if (!ends) this.#inTableRules(t);
  }
  #inColumnGroup(t: Token): void {
    if (white(t)) return this.#characters(t as Chars);
    if (t.type === "comment") return this.#comment();
    if (t.type === "doctype") return;
    if (t.type === "eof" || t.type === "start" && t.name === "html") return this.#inBody(t);
    if (t.type === "start" && t.name === "col") { this.#addEmpty(t); return; }
    if (t.type !== "chars" && t.name === "template") return this.#inHead(t);
    if (t.type === "end" && t.name === "col" || !this.#currentIs("colgroup")) return;
    this.#stack.pop();
    this.#state = "inTable";
    if (!(t.type === "end" && t.name === "colgroup")) this.#process(t);
  }
  #inTableBody(t: Token): void {
    if (t.type === "start") {
      if (t.name === "tr") { this.#clearTo("tbody", "tfoot", "thead", "template"); this.#add(t); this.#state = "inRow"; return; }
      if (CELLS.has(t.name)) { this.#process(start("tr")); return this.#process(t); }
    } else if (t.type === "end") {
      if (T_BODIES.has(t.name)) {
        if (!this.#inTable(t.name)) return;
        this.#clearTo("tbody", "tfoot", "thead", "template");
        this.#stack.pop();
        this.#state = "inTable";
        return;
      }
      if (BODY_END_IGNORED.has(t.name)) return;
    }
    if (t.type === "start" && BODY_EXIT.has(t.name) || t.type === "end" && t.name === "table") {
      if (![...T_BODIES].some(n => this.#inTable(n))) return;
      this.#clearTo("tbody", "tfoot", "thead", "template");
      this.#process(end(this.#current.name));
      return this.#process(t);
    }
    this.#inTableRules(t);
  }
  #inRow(t: Token): void {
    if (t.type === "start" && CELLS.has(t.name)) {
      this.#clearTo("tr", "template");
      this.#add(t);
      this.#state = "inCell";
      return this.#enlist(this.#formatting.length, null);
    }
    const ends = t.type === "end" && t.name === "tr", bodies = t.type === "end" && T_BODIES.has(t.name);
    if (ends || bodies || t.type === "start" && ROW_EXIT.has(t.name) || t.type === "end" && t.name === "table") {
      if (bodies && !this.#inTable(t.name) || !this.#inTable("tr")) return;
      this.#clearTo("tr", "template");
      this.#stack.pop();
      this.#state = "inTableBody";
      if (!ends) this.#process(t);
      return;
    }
    if (!(t.type === "end" && ROW_END_IGNORED.has(t.name))) this.#inTableRules(t);
  }
  #inCell(t: Token): void {
    if (t.type === "end" && CELLS.has(t.name)) {
      const open = this.#inTable(t.name);
      this.#state = "inRow";
      if (!open) return;
      this.#close(t.name);
      return this.#clearFormatting();
    }
    if (t.type === "end" && CELL_END_IGNORED.has(t.name)) return;
    if (t.type === "end" && CELL_TABLE.has(t.name) ? !this.#inTable(t.name) : t.type === "start" && TABLE_PARTS.has(t.name) && !this.#inTable("td")
      && !this.#inTable("th")) return;
    if (t.type === "end" && CELL_TABLE.has(t.name) || t.type === "start" && TABLE_PARTS.has(t.name)) {
      this.#process(end(this.#inTable("td") ? "td" : "th"));
      return this.#process(t);
    }
    this.#inBody(t);
  }
  #inTemplate(t: Token): void {
    if (t.type === "comment" || t.type === "doctype" || t.type === "chars") return this.#inBody(t);
    if (t.type === "eof") {
      if (!this.#open("template")) return;
      while (this.#open("template")) { this.#popTo("template"); this.#clearFormatting(); this.#templates.pop(); this.#reset(); }
      return this.#process(t);
    }
    if (t.type === "end" || TO_HEAD.has(t.name)) { if (t.type === "start" || t.name === "template") this.#inHead(t); return; }
    const state = TEMPLATE_TABLE.has(t.name) ? "inTable" : t.name === "col" ? "inColumnGroup" : t.name === "tr" ? "inTableBody" : CELLS.has(t.name) ? "inRow"
      : "inBody";
    this.#templates.pop();
    this.#templates.push(state);
    this.#again(state, t);
  }

  #toBody(t: Token): void {
    if (!this.#open("body")) this.#stack.push(childOf(childOf(this.doc, "html"), "body", "frameset"));
    this.#again("inBody", t);
  }
  #afterBody(t: Token): void {
    const html = this.#open("html");
    const space = white(t);
    if (space) { if (html) html.append(this.#textNode(space.data, space, html)); else this.#inBody(t); return; }
    if (t.type === "comment") return this.#comment(html);
    if (t.type === "doctype" || t.type === "eof") return;
    if (t.type === "start" && t.name === "html") return this.#inBody(t);
    if (t.type === "end" && t.name === "html") { this.#state = "afterAfterBody"; return; }
    this.#toBody(t);
  }
  #afterAfterBody(t: Token): void {
    if (t.type === "comment") return this.#comment(this.doc);
    if (t.type === "doctype" || t.type === "start" && t.name === "html") return this.#inBody(t);
    const space = white(t);
    if (space) return this.doc.append(this.#textNode(space.data, space, this.doc));
    if (t.type !== "eof") this.#toBody(t);
  }
  /** Only the white space of a text between frames stays. */
  #betweenFrames(t: Chars): void {
    const data = isBlank(t.data) ? t.data : t.data.replace(/[^\t\n\f\r ]/g, "");
    if (data !== "") this.#characters({ ...t, data });
  }
  #inFrameset(t: Token): void {
    if (t.type === "chars") return this.#betweenFrames(t);
    if (t.type === "comment") return this.#comment();
    if (t.type === "start") switch (t.name) {
      case "html": return this.#inBody(t);
      case "frameset": this.#add(t); return;
      case "frame": this.#addEmpty(t); return;
      case "noframes": return this.#inHead(t);
    }
    if (t.type !== "end" || t.name !== "frameset" || !this.#currentIs("frameset")) return;
    this.#stack.pop();
    if (!this.#currentIs("frameset")) this.#state = "afterFrameset";
  }
  #afterFrameset(t: Token): void {
    if (t.type === "chars") return this.#betweenFrames(t);
    if (t.type === "comment") return this.#comment();
    if (t.type === "start" && t.name === "html") return this.#inBody(t);
    if (t.type === "end" && t.name === "html") this.#state = "afterAfterFrameset";
    else if (t.type === "start" && t.name === "noframes") this.#inHead(t);
  }
  #afterAfterFrameset(t: Token): void {
    if (t.type === "comment") return this.#comment(this.doc);
    if (t.type === "doctype" || white(t) || t.type === "start" && t.name === "html") return this.#inBody(t);
    if (t.type === "start" && t.name === "noframes") this.#inHead(t);
  }

  /** Inside SVG and MathML. */
  #foreign(t: Token): void {
    switch (t.type) {
      case "comment": return this.#comment();
      case "chars": {
        this.#characters(t, "\ufffd");
        if (!isBlank(t.data.replaceAll("\0", ""))) this.#framesetOk = false;
        return;
      }
      case "start": {
        if (FOREIGN_BREAKOUT.has(t.name) || t.name === "font" && ["color", "face", "size"].some(a => t.attrs.has(a))) return this.#breakout(t);
        const { space } = this.#current, mode = modeOf(t.name, space);
        this.#addForeign(t, space);
        if (mode) this.#tokens.mode(mode);
        return;
      }
      case "end": {
        if (t.name === "br" || t.name === "p") return this.#breakout(t);
        for (let i = this.#stack.length - 1; i > 0; i--) {
          if (this.#stack[i]!.name === t.name) { this.#stack.length = i; return; }
          if (this.#stack[i - 1]!.space === "html") return this.#by(this.#state, t);
        }
      }
    }
  }
  /** Leaves SVG or MathML for a tag that can only be HTML's. */
  #breakout(t: Token): void {
    while (this.#stack.length > 0) {
      const e = this.#current;
      if (e.space === "html" || e.space === "math" && MATH_TEXT.has(e.name) || isHtmlIntegration(e)) break;
      this.#stack.pop();
    }
    this.#by(this.#state, t);
  }
}

/** White space, or null; not a type guard, as other characters would then be ruled out too. */
const white = (t: Token): Chars | null => t.type === "chars" && isBlank(t.data) ? t : null;
const copy = (e: Element): Element => new Element(e.name, e.space, new Map(e.attrs));
/** Gives an element the attributes of a second tag that it doesn't have. */
function merge({ attrs }: Tag, into: Element): void { for (const [k, v] of attrs) if (into.attrs.size < MAX_ATTRIBUTES && !into.attrs.has(k)) into.attrs.set(k,
  v); }
function modeOf(name: string, space: Space): "rcdata" | "rawtext" | "script" | null {
  if (name === "script" && space !== "math") return "script";
  return space !== "html" ? null : RCDATA.has(name) ? "rcdata" : DATA.has(name) ? "rawtext" : null;
}
const isHtmlIntegration = (e: Element): boolean => e.space === "svg" ? SCOPE_SVG.has(e.name)
  : e.space === "math" && e.name === "annotation-xml" && ["text/html", "application/xhtml+xml"].includes(lower(e.attr("encoding")));
