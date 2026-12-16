// Spec 170: a small stand-in for the browser, so SessionLogGoldenTest can run the viewer's app.js in GraalJS and read
// what it shows. Elements keep their tag, class, dataset, attributes and children; everything else a page may call
// (layout, scrolling, focus, observers, timers, network) does nothing. The viewer's EventSource is kept in
// jharnessTestSource, so the test can hand it the event lines.
"use strict";

class TestClassList {
  constructor(el) { this.el = el; }
  list() { return String(this.el.className || "").split(/\s+/).filter(Boolean); }
  set(l) { this.el.className = l.join(" "); }
  add(...cs) { const l = this.list(); for (const c of cs) if (!l.includes(c)) l.push(c); this.set(l); }
  remove(...cs) { this.set(this.list().filter(c => !cs.includes(c))); }
  contains(c) { return this.list().includes(c); }
  toggle(c, force) {
    const on = force === undefined ? !this.contains(c) : !!force;
    if (on) this.add(c); else this.remove(c);
    return on;
  }
}

class TestStyle {
  setProperty(k, v) { this[k] = String(v); }
  removeProperty(k) { delete this[k]; }
  getPropertyValue(k) { return this[k] || ""; }
}

class TestElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.nodeName = this.tagName;
    this.nodeType = 1;
    this.children = [];
    this.parentNode = null;
    this.text = "";
    this.className = "";
    this.dataset = {};
    this.style = new TestStyle();
    this.attributes = {};
    this.classList = new TestClassList(this);
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.open = false;
    this.hidden = false;
    this.id = "";
    this.src = "";
    this.href = "";
    this.title = "";
    this.placeholder = "";
    this.options = [];
    this.selectedIndex = -1;
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.scrollHeight = 0;
    this.scrollWidth = 0;
    this.clientHeight = 0;
    this.clientWidth = 0;
    this.offsetHeight = 0;
    this.offsetWidth = 0;
    this.offsetTop = 0;
  }
  // As in a browser, text is a child node: setting textContent replaces the children with one text node.
  get textContent() { return this.tagName === "#TEXT" ? this.text : this.children.map(c => c.textContent).join(""); }
  set textContent(v) {
    if (this.tagName === "#TEXT") { this.text = v == null ? "" : String(v); return; }
    this.children.forEach(c => { c.parentNode = null; });
    this.children = [];
    if (v != null && String(v) !== "") this.appendChild(doc.createTextNode(v));
  }
  get data() { return this.text; }
  set data(v) { this.text = String(v); }
  get nodeValue() { return this.tagName === "#TEXT" ? this.text : null; }
  get innerText() { return this.textContent; }
  set innerText(v) { this.textContent = v; }
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get firstElementChild() { return this.firstChild; }
  get lastElementChild() { return this.lastChild; }
  get childElementCount() { return this.children.length; }
  get parentElement() { return this.parentNode; }
  get nextSibling() { return this.sibling(1); }
  get previousSibling() { return this.sibling(-1); }
  get nextElementSibling() { return this.sibling(1); }
  get previousElementSibling() { return this.sibling(-1); }
  get isConnected() { return true; }
  get content() { return this; }
  sibling(d) {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return this.parentNode.children[i + d] || null;
  }
  adopt(c) {
    if (typeof c === "string") { const t = new TestElement("#text"); t.text = c; c = t; }
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    return c;
  }
  appendChild(c) { c = this.adopt(c); this.children.push(c); return c; }
  append(...cs) { cs.forEach(c => this.appendChild(c)); }
  prepend(...cs) { cs.reverse().forEach(c => { c = this.adopt(c); this.children.unshift(c); }); }
  insertBefore(c, ref) {
    if (!ref) return this.appendChild(c);
    c = this.adopt(c);
    const i = this.children.indexOf(ref);
    this.children.splice(i < 0 ? this.children.length : i, 0, c);
    return c;
  }
  insertAdjacentElement(where, c) {
    if (where === "afterend" && this.parentNode) return this.parentNode.insertBefore(c, this.nextSibling);
    if (where === "beforebegin" && this.parentNode) return this.parentNode.insertBefore(c, this);
    if (where === "afterbegin") { this.prepend(c); return c; }
    return this.appendChild(c);
  }
  before(c) { if (this.parentNode) this.parentNode.insertBefore(c, this); }
  after(c) { if (this.parentNode) this.parentNode.insertBefore(c, this.nextSibling); }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceChildren(...cs) { this.textContent = ""; this.append(...cs); }
  replaceWith(c) { if (this.parentNode) { this.parentNode.insertBefore(c, this); this.remove(); } }
  cloneNode(deep) {
    const c = new TestElement(this.tagName);
    c.className = this.className; c.text = this.text; c.nodeType = this.nodeType; Object.assign(c.dataset, this.dataset); Object.assign(c.attributes, this.attributes);
    if (deep) this.children.forEach(x => c.appendChild(x.cloneNode(true)));
    return c;
  }
  contains(o) { return o === this || this.children.some(c => c.contains(o)); }
  setAttribute(k, v) { this.attributes[k] = String(v); if (k === "class") this.className = String(v); if (k === "id") this.id = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  removeAttribute(k) { delete this.attributes[k]; }
  hasAttribute(k) { return k in this.attributes; }
  toggleAttribute(k, force) { const on = force === undefined ? !this.hasAttribute(k) : !!force; if (on) this.attributes[k] = ""; else delete this.attributes[k]; return on; }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() { return true; }
  querySelector(sel) { return jharnessTestDocument.find(this, sel); }
  querySelectorAll(sel) { return jharnessTestDocument.findAll(this, sel); }
  getElementsByTagName(t) { return jharnessTestDocument.findAll(this, String(t).toLowerCase()); }
  closest() { return null; }
  matches() { return false; }
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }; }
  getClientRects() { return []; }
  scrollIntoView() {}
  scrollTo() {}
  scrollBy() {}
  focus() {}
  blur() {}
  click() {}
  select() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  setPointerCapture() {}
  releasePointerCapture() {}
  setSelectionRange() {}
  animate() { return { finished: Promise.resolve(), cancel() {} }; }
}

const jharnessTestDocument = (() => {
  const byId = new Map();
  // A selector is matched only in its simplest forms (#id, .class, tag, tag.class); the rest finds nothing.
  function test(el, sel) {
    const m = /^([a-z0-9]*)(?:#([\w-]+))?((?:\.[\w-]+)*)$/i.exec(sel.trim());
    if (!m) return false;
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    if (m[2] && el.id !== m[2]) return false;
    return m[3].split(".").filter(Boolean).every(c => el.classList.contains(c));
  }
  function walk(root, out) { for (const c of root.children) { out.push(c); walk(c, out); } return out; }
  return {
    byId,
    find(root, sel) { return walk(root, []).find(e => test(e, sel)) || (sel.trim().startsWith("#") ? doc.getElementById(sel.trim().slice(1)) : null); },
    findAll(root, sel) { return walk(root, []).filter(e => test(e, sel)); },
  };
})();

const jharnessTestBody = new TestElement("body");
const jharnessTestHtml = new TestElement("html");
jharnessTestHtml.appendChild(jharnessTestBody);

const doc = {
  body: jharnessTestBody,
  documentElement: jharnessTestHtml,
  scrollingElement: jharnessTestHtml,
  activeElement: null,
  title: "",
  visibilityState: "visible",
  hidden: false,
  getElementById(id) {
    const m = jharnessTestDocument.byId;
    if (!m.has(id)) {
      const e = new TestElement("div");
      e.id = id;
      m.set(id, e);
    }
    return m.get(id);
  },
  createElement(tag) { return new TestElement(tag); },
  createElementNS(ns, tag) { return new TestElement(tag); },
  createTextNode(t) { const e = new TestElement("#text"); e.nodeType = 3; e.text = String(t); return e; },
  createDocumentFragment() { return new TestElement("#fragment"); },
  querySelector(sel) { return jharnessTestDocument.find(jharnessTestHtml, sel); },
  querySelectorAll(sel) { return jharnessTestDocument.findAll(jharnessTestHtml, sel); },
  addEventListener() {},
  removeEventListener() {},
};

// The page: index.html parsed into elements, enough for a well-formed page (no implied end tags but void elements').
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0", ldquo: "\u201c", rdquo: "\u201d",
  lsquo: "\u2018", rsquo: "\u2019", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013", times: "\u00d7", middot: "\u00b7" };
function jharnessTestDecode(t) {
  return t.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => e[0] === "#"
    ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITIES[e] ?? m));
}
function jharnessTestLoad(html) {
  const tokens = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/gi;
  const attrs = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  const stack = [new TestElement("#root")];
  let m, raw = null;
  while ((m = tokens.exec(html))) {
    const top = stack[stack.length - 1];
    if (raw && !(m[1] && m[1].toLowerCase() === raw)) continue;
    if (m[1]) {
      const tag = m[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tagName === tag) { stack.length = i; break; }
      raw = null;
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const el = tag === "html" ? jharnessTestHtml : tag === "body" ? jharnessTestBody : new TestElement(tag);
      for (const a of (m[3] || "").matchAll(attrs)) {
        const k = a[1], v = jharnessTestDecode(a[2] ?? a[3] ?? a[4] ?? "");
        if (k === "id") { el.id = v; jharnessTestDocument.byId.set(v, el); }
        else if (k === "class") el.className = v;
        else if (k.startsWith("data-")) el.dataset[k.slice(5).replace(/-(\w)/g, (x, c) => c.toUpperCase())] = v;
        else if (["checked", "disabled", "open", "hidden", "selected"].includes(k)) el[k] = true;
        else if (["type", "value", "src", "href", "placeholder", "title", "for"].includes(k)) el[k] = v;
        el.attributes[k] = v;
      }
      if (el !== jharnessTestHtml || stack.length === 1) top.appendChild(el);
      if (!VOID_TAGS.has(tag) && !m[4]) stack.push(el);
      if (tag === "script" || tag === "style") raw = tag;
    } else if (m[5] && m[5].trim()) {
      top.appendChild(doc.createTextNode(jharnessTestDecode(m[5])));
    }
  }
}

let jharnessTestSource = null;
class EventSource {
  constructor(url) { this.url = url; jharnessTestSource = this; this.onmessage = null; this.onopen = null; this.onerror = null; }
  close() {}
}

class URL {
  constructor(u) {
    const q = String(u).split("?")[1] || "";
    const params = new Map(q.split("&").filter(Boolean).map(p => p.split("=").map(decodeURIComponent)));
    this.searchParams = { get: k => (params.has(k) ? params.get(k) : null) };
  }
}

const storage = new Map();
const window = globalThis;
globalThis.document = doc;
globalThis.EventSource = EventSource;
globalThis.URL = URL;
globalThis.Event = class Event { constructor(type) { this.type = type; } };
globalThis.navigator = { platform: "Linux x86_64", userAgent: "test", mediaDevices: null };
globalThis.localStorage = {
  getItem: k => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k),
};
// Spec 186: the page's address, already without its token (app.js only moves a token it finds there).
globalThis.location = { href: "http://127.0.0.1:1/", pathname: "/", search: "", hash: "" };
globalThis.history = { state: null, replaceState() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
globalThis.getComputedStyle = () => new TestStyle();
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.scrollTo = () => {};
globalThis.scrollBy = () => {};
globalThis.scrollY = 0;
globalThis.innerHeight = 800;
globalThis.innerWidth = 1280;
globalThis.isSecureContext = false;
globalThis.confirm = () => false;
globalThis.alert = () => {};
// Timers never run. Animation frames run after each event (two rounds, so a frame that asks for another ends), as a
// browser draws between the events a stream delivers.
let jharnessTestFrames = [];
globalThis.setTimeout = () => 0;
globalThis.clearTimeout = () => {};
globalThis.setInterval = () => 0;
globalThis.clearInterval = () => {};
globalThis.requestAnimationFrame = fn => { jharnessTestFrames.push(fn); return jharnessTestFrames.length; };
globalThis.cancelAnimationFrame = () => {};
function jharnessTestDraw() {
  for (let round = 0; round < 2 && jharnessTestFrames.length; round++) {
    const now = jharnessTestFrames;
    jharnessTestFrames = [];
    now.forEach(fn => fn(0));
  }
}
globalThis.fetch = () => new Promise(() => {});
globalThis.AbortController = class AbortController { constructor() { this.signal = {}; } abort() {} };

// The page as text: one line per element, indented, "tag.class [agent]", and its text when its only child is text.
function jharnessTestRender(el, depth) {
  const lines = [];
  for (const c of el.children) {
    const pad = "  ".repeat(depth);
    if (c.tagName === "#TEXT") { if (c.text) lines.push(pad + JSON.stringify(c.text)); continue; }
    const cls = String(c.className || "").split(/\s+/).filter(Boolean).map(x => "." + x).join("");
    const agent = c.dataset.agent && c.dataset.agent !== "main" ? " [" + c.dataset.agent + "]" : "";
    const only = c.children.length === 1 && c.children[0].tagName === "#TEXT";
    lines.push(pad + c.tagName.toLowerCase() + cls + agent + (only ? " " + JSON.stringify(c.children[0].text) : ""));
    if (!only) lines.push(...jharnessTestRender(c, depth + 1));
  }
  return lines;
}

function jharnessTestFeed(line) {
  jharnessTestSource.onmessage({ data: line });
  jharnessTestDraw();
}

function jharnessTestPage() {
  const head = ["title: " + doc.getElementById("title").textContent, "where: " + doc.getElementById("where").textContent];
  return head.concat(jharnessTestRender(doc.getElementById("log"), 0)).join("\n") + "\n";
}
