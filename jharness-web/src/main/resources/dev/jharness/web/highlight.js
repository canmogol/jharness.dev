// Syntax highlighting for code blocks in the session viewer (spec 127, D-162): JavaScript and TypeScript, Java, Python,
// shell, JSON and diffs. The same scanner as the TUI's Highlighter.java; both pass highlight-vectors.json. No regular
// expressions: each line is read once, so the time is linear, and only the first MAX characters of a block are
// highlighted. Tokens become spans whose text is set with textContent, so code can't become markup.
"use strict";
var JHarnessHighlight = (function () {
  const MAX = 20000;
  const LANGS = { js: "js", javascript: "js", mjs: "js", cjs: "js", jsx: "js", ts: "js", typescript: "js", tsx: "js",
    java: "java", python: "python", py: "python", sh: "shell", bash: "shell", shell: "shell", zsh: "shell",
    json: "json", diff: "diff", patch: "diff" };
  function set(words) {
    const s = Object.create(null);
    words.split(" ").forEach(w => { s[w] = true; });
    return s;
  }
  const KEYWORDS = {
    js: set("abstract as async await break case catch class const continue debugger declare default delete do else enum export "
      + "extends false finally for from function if implements import in instanceof interface keyof let namespace new null of "
      + "private protected public readonly return static super switch this throw true try type typeof undefined var void while "
      + "with yield"),
    java: set("abstract assert boolean break byte case catch char class continue default do double else enum extends false final "
      + "finally float for if implements import instanceof int interface long native new null package permits private protected "
      + "public record return sealed short static super switch synchronized this throw throws transient true try var void "
      + "volatile while yield"),
    python: set("False None True and as assert async await break case class continue def del elif else except finally for from "
      + "global if import in is lambda match nonlocal not or pass raise return try while with yield"),
    shell: set("break case continue declare do done elif else esac exit export fi for function if in local readonly return select "
      + "shift then until unset while"),
    json: set("false null true"),
  };
  const NORMAL = 0, BLOCK_COMMENT = 1, TEMPLATE = 2, TRIPLE_DOUBLE = 3, TRIPLE_SINGLE = 4, SHELL_SINGLE = 5, SHELL_DOUBLE = 6;

  function lang(label) {
    if (typeof label !== "string") return null;
    const l = label.toLowerCase();
    return Object.prototype.hasOwnProperty.call(LANGS, l) ? LANGS[l] : null;
  }

  function closeComment(s, i) {
    const j = s.indexOf("*/", i);
    return j < 0 ? -1 : j + 2;
  }
  function closeQuote(s, i, q) {
    const n = s.length;
    while (i < n) {
      const c = s[i];
      if (c === "\\") i += 2;
      else if (c === q) return i + 1;
      else i++;
    }
    return -1;
  }
  function closeTriple(s, i, q) {
    const n = s.length;
    while (i < n) {
      const c = s[i];
      if (c === "\\") i += 2;
      else if (c === q && i + 2 < n && s[i + 1] === q && s[i + 2] === q) return i + 3;
      else i++;
    }
    return -1;
  }
  function closeShellSingle(s, i) {
    const j = s.indexOf("'", i);
    return j < 0 ? -1 : j + 1;
  }
  function identStart(c, dollar) {
    return (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c.charCodeAt(0) >= 0x80 || (dollar && c === "$");
  }
  function digit(c) {
    return c >= "0" && c <= "9";
  }
  function prefix(w) {
    if (w.length > 2) return false;
    for (const c of w) if ("rbfuRBFU".indexOf(c) < 0) return false;
    return true;
  }

  // A string whose quote is at q: [end, mode], or null for a quote that starts no string in this language.
  function string(s, q, l) {
    const c = s[q];
    const n = s.length;
    if (l === "js") {
      if (c === "`") {
        const end = closeQuote(s, q + 1, "`");
        return end < 0 ? [n, TEMPLATE] : [end, NORMAL];
      }
    } else if (l === "java" || l === "python") {
      if (c === "`") return null;
      if (l === "java" ? s.startsWith('"""', q) : s.startsWith(c === '"' ? '"""' : "'''", q)) {
        const end = closeTriple(s, q + 3, c);
        return end < 0 ? [n, c === '"' ? TRIPLE_DOUBLE : TRIPLE_SINGLE] : [end, NORMAL];
      }
    } else if (l === "shell") {
      if (c === "`") return null;
      const end = c === "'" ? closeShellSingle(s, q + 1) : closeQuote(s, q + 1, '"');
      return end < 0 ? [n, c === "'" ? SHELL_SINGLE : SHELL_DOUBLE] : [end, NORMAL];
    } else if (c !== '"') {
      return null;
    }
    const end = closeQuote(s, q + 1, c);
    return [end < 0 ? n : end, NORMAL];
  }

  // Scans one line (without its newline) starting in mode; pushes [start, end, type] moved by offset; returns the next mode.
  function line(s, l, mode, offset, out) {
    const n = s.length;
    const add = (a, b, t) => { if (b > a) out.push([offset + a, offset + b, t]); };
    if (l === "diff") {
      if (n > 0 && !s.startsWith("+++") && !s.startsWith("---")) {
        const t = s[0] === "+" ? "added" : s[0] === "-" ? "removed" : s.startsWith("@@") ? "hunk" : null;
        if (t) add(0, n, t);
      }
      return NORMAL;
    }
    const cLike = l === "js" || l === "java";
    const keywords = KEYWORDS[l];
    let i = 0;
    if (mode !== NORMAL) {
      const end = mode === BLOCK_COMMENT ? closeComment(s, 0) : mode === TEMPLATE ? closeQuote(s, 0, "`")
        : mode === TRIPLE_DOUBLE ? closeTriple(s, 0, '"') : mode === TRIPLE_SINGLE ? closeTriple(s, 0, "'")
        : mode === SHELL_SINGLE ? closeShellSingle(s, 0) : closeQuote(s, 0, '"');
      const type = mode === BLOCK_COMMENT ? "comment" : "string";
      if (end < 0) {
        add(0, n, type);
        return mode;
      }
      add(0, end, type);
      i = end;
    }
    while (i < n) {
      const c = s[i];
      if ((cLike && c === "/" && s[i + 1] === "/") || (l === "python" && c === "#")
          || (l === "shell" && c === "#" && (i === 0 || " \t;|&(".indexOf(s[i - 1]) >= 0))) {
        add(i, n, "comment");
        return NORMAL;
      }
      if (cLike && c === "/" && s[i + 1] === "*") {
        const end = closeComment(s, i + 2);
        if (end < 0) {
          add(i, n, "comment");
          return BLOCK_COMMENT;
        }
        add(i, end, "comment");
        i = end;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") {
        const r = string(s, i, l);
        if (r) {
          add(i, r[0], "string");
          if (r[1] !== NORMAL) return r[1];
          i = r[0];
        } else {
          i++;
        }
        continue;
      }
      if (digit(c)) {
        let j = i + 1;
        const hex = c === "0" && (s[j] === "x" || s[j] === "X");
        while (j < n) {
          const d = s[j];
          if (digit(d) || (d >= "a" && d <= "z") || (d >= "A" && d <= "Z") || d === "_" || d === "."
              || ((d === "+" || d === "-") && !hex && (s[j - 1] === "e" || s[j - 1] === "E"))) j++;
          else break;
        }
        add(i, j, "number");
        i = j;
        continue;
      }
      if (identStart(c, cLike)) {
        let j = i + 1;
        while (j < n && (identStart(s[j], cLike) || digit(s[j]))) j++;
        const word = s.slice(i, j);
        if (l === "python" && j < n && (s[j] === '"' || s[j] === "'") && prefix(word)) {
          const r = string(s, j, l);
          add(i, r[0], "string");
          if (r[1] !== NORMAL) return r[1];
          i = r[0];
          continue;
        }
        if (keywords[word] === true) {
          add(i, j, "keyword");
        } else if (l !== "json") {
          let k = j;
          while (k < n && (s[k] === " " || s[k] === "\t")) k++;
          if (s[k] === "(") add(i, j, "function");
        }
        i = j;
        continue;
      }
      i++;
    }
    return NORMAL;
  }

  /** The tokens of text in the language label names, as [start, end, type]; none for another language. */
  function tokens(text, label) {
    const l = lang(label);
    const out = [];
    if (!l) return out;
    text = String(text);
    let mode = NORMAL;
    let at = 0;
    for (;;) {
      const nl = text.indexOf("\n", at);
      const end = nl < 0 ? text.length : nl;
      if (end > MAX) break;
      mode = line(text.slice(at, end), l, mode, at, out);
      if (nl < 0) break;
      at = nl + 1;
    }
    return out;
  }

  /**
   * Replaces node's children with text, each token a span of class tok-TYPE. Returns false, leaving node alone, for a
   * language it doesn't know.
   */
  function render(node, text, label) {
    if (!lang(label)) return false;
    text = String(text);
    const list = tokens(text, label);
    while (node.firstChild) node.removeChild(node.firstChild);
    let at = 0;
    for (const [a, b, t] of list) {
      if (a > at) node.appendChild(document.createTextNode(text.slice(at, a)));
      const span = document.createElement("span");
      span.className = "tok-" + t;
      span.textContent = text.slice(a, b);
      node.appendChild(span);
      at = b;
    }
    if (at < text.length) node.appendChild(document.createTextNode(text.slice(at)));
    return true;
  }

  return { tokens: tokens, render: render, lang: lang, MAX: MAX };
})();
