// Asks this port and the original's own classes the same random questions about addresses, network rules, URLs, request heads,
// pages, git hosts' answers and action reviews. compare/net/run.sh runs both sides and compares them.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import entities from "../../assets/entities.json" with { type: "json" };
import { ConfigError } from "../../src/config/check.ts";
import * as Uri from "../../src/config/uri.ts";
import * as A from "../../src/net/address.ts";
import { ConnError, contentLength, parseHead } from "../../src/net/conn.ts";
import * as Proxy from "../../src/net/egressproxy.ts";
import * as Rules from "../../src/net/networkrules.ts";
import * as Editor from "../../src/net/ruleseditor.ts";
import * as Http from "../../src/net/httpoperations.ts";
import { pageText } from "../../src/net/pagetext.ts";
import { resolveUrl } from "../../src/net/weburl.ts";
import { DEFAULTS as TIMEOUTS } from "../../src/config/timeouts.ts";
import { EventBus, main } from "../../src/events/bus.ts";
import { double, Num, parse, write, type Fields } from "../../src/events/json.ts";
import { keysFor } from "../../src/config/gitcredentials.ts";
import { KINDS, type HostKind } from "../../src/config/gitsettings.ts";
import { DEFAULTS as REVIEWER, type ReviewerSettings } from "../../src/config/reviewersettings.ts";
import { cut as cutText, DecisionReviewer, Failure, twoPlaces } from "../../src/net/decisionreviewer.ts";
import * as F from "../../src/net/forge.ts";
import * as ForgeClient from "../../src/net/forgeclient.ts";
import * as Forges from "../../src/net/forges.ts";
import * as Remote from "../../src/net/gitremote.ts";
import { localReviewer, shorten } from "../../src/net/localreviewer.ts";
import { follow } from "../../src/net/modelstore.ts";
import { cut, line, listedJson, PullView } from "../../src/net/pullview.ts";
import { redact, summaryFor } from "../../src/net/reviewsummary.ts";
import { check, toolWords } from "../../src/net/rulechecks.ts";
import type { Operation } from "../../src/security/operation.ts";
import { strip } from "../../src/events/paths.ts";
import { Gen } from "../../test/support/gen.ts";
import { pages } from "./pages.ts";

const [out = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size), ROOT = join(import.meta.dir, "../..");
mkdirSync(out, { recursive: true });
type Question = { kind: string; text?: string } & Record<string, unknown>;
const questions: Question[] = [], answers: string[] = [];
const times = (n: number, f: (i: number) => void): void => { for (let i = 0; i < n * k; i++) f(i); };
function tried(f: () => string): string {
  try { return f(); }
  catch (e) {
    if (e instanceof ConfigError || e instanceof RangeError || (e as Error).constructor === Error) return "no: " + (e as Error).message;
    return "crash: " + (e as Error).stack;
  }
}
const ask = (q: Question, answer: () => string): void => { questions.push(q); answers.push(tried(answer)); };
const some = <T>(from: readonly T[], min: number, max: number): T[] => Array.from({ length: min + g.below(max - min + 1) }, () => g.of(from));
/** A text with a few of `bits` put in, or characters taken out. */
function mutate(s: string, bits: readonly string[], most = 3): string {
  for (let n = g.below(most + 1); n > 0; n--) { const at = g.below(s.length + 1); s = s.slice(0, at) + (g.below(3) ? g.of(bits) : "") + s.slice(at + g.below(3)); }
  return s;
}

// --- addresses and rules

const byte = (): string => String(g.of([0, 1, 10, 100, 127, 169, 172, 192, 255, 256, 999, g.below(256)])), group = (): string => g.of(["0", "1", "ffff", "fe80", "fc00", "7f00", "ABCD", "00001", "12345", g.below(65536).toString(16)]);
function address(): string {
  switch (g.below(7)) {
    case 0: return some([0], 1, 5).map(byte).join(".");
    case 1: return some([0], 4, 4).map(byte).join(".");
    case 2: return g.of(["0x7f.1", "0177.0.0.1", "2130706433", "4294967295", "4294967296", "127.65536", "1.2.65535", "010.1.1.1", "0000000000000001", "127.0.0.00000001"]);
    case 3: return some([0], 7, 9).map(group).join(":");
    case 4: return some([0], 0, 5).map(group).join(":") + "::" + some([0], 0, 4).map(group).join(":");
    case 5: return g.of(["::ffff:", "::", "64:ff9b::", "1:2:3:4:5:6:", "::ffff:0:"]) + some([0], 3, 4).map(byte).join(".");
    default: return g.of(["::1", "::", "fe80::1", "::1%1", "fe80::1%2", "fe80::1%nope", "fe80::1%", "[::1]", "[]", "[1.2.3.4]", "::ffff:1.2.3.4%1", "fe80::1%2147483647", "fe80::1%2147483648", "fe80::1%01"]);
  }
}
const good = (): string => { for (;;) { const a = address(); if (A.parse(a)) return a; } };
/** An address that shares most of another one's bits. */
function near(text: string): string {
  const a = A.parse(text), b = a?.bytes.slice();
  if (!b) return good();
  b[g.below(b.length)]! ^= 1 << g.below(8);
  return A.text({ bytes: b });
}
const ODD = [":", "::", ".", "%", "[", "]", "/", "x", "0", " ", "é", "1"];
times(20_000, () => {
  const text = mutate(address(), ODD, g.below(3) ? 0 : 2);
  ask({ kind: "address", text }, () => { const a = A.literal(text); return `${A.text(a)} ${a.bytes.length} ${Rules.isLocal(text)}`; });
  ask({ kind: "local", text }, () => String(Rules.isLocal(text)));
});
times(10_000, () => {
  const text = address() + g.of(["", "/", "/0", "/8", "/" + g.below(140), "/033", "/1000", "/-1", "/x"]), other = g.below(2) ? good() : near(text.split("/")[0]!);
  ask({ kind: "range", text, other }, () => { const r = A.range(text); return `Range[[${[...Int8Array.from(r.base)].join(", ")}]/${r.bits}] ${A.contains(r, A.literal(other))}`; });
});
const HOSTS = ["example.com", "api.example.com", "API.Example.com", "x.y.example.com", "evil.com", "localhost", "a", "10.example", "a-b.c", "xn--e1afmkfd.com"];
const target = (): string => {
  const host = g.of([...HOSTS, "*.example.com", "*.com", "*.", "a*.b", "-a.com", "a-.com", "a..b", "a_b", ""]), range = address() + g.of(["", "", "/8", "/16", "/24", "/7", "/0"]);
  return g.of([host, host, range, `[${range}]`]) + g.of(["", "", ":443", ":80", ":0", ":65536", ":x", "]", ":0443"]);
};
times(15_000, () => { const text = mutate(target(), [...ODD, "*", "-", "A"], g.below(4) ? 0 : 2); ask({ kind: "rule", text }, () => Rules.line(Rules.rule("allow", text, "s"))); });
const verb = (): string => g.of(["allow", "allow", "deny", "deny", "ALLOW", "Deny"]);
function rulesText(clean: boolean): string {
  const line = (): string => {
    const t = clean ? g.of(["example.com", "*.example.com", "evil.com", "*.com", "10.0.0.0/8", "10.1.0.0/16", "127.0.0.1", "[::1]", "93.184.216.0/24", "0.0.0.0/0", "::/0", "localhost", "fc00::/7", "api.example.com", "192.168.0.0/16"]) + "" : target();
    return `${g.of(["", "", "  ", "\t"])}${verb()}${g.of([" ", " ", "  ", "\t", "\v"])}${clean && !t.includes(":") && g.below(3) === 0 ? t.replace(/(\/\d+)?$/, "$1:" + g.of([443, 80])) : t}${g.of(["", "", " ", " # why", "#x", "\r"])}`;
  };
  const lines = some([0], 0, 6).map(() => g.below(8) === 0 ? g.of(["", "# note", " ", "\u3000", "\u00a0", clean ? "" : "permit x", clean ? "" : "allow", clean ? "" : "allow a b"]) : line()).filter(l => !clean || l !== "\u00a0");
  if (g.below(3) === 0) lines.splice(g.below(lines.length + 1), 0, `${g.of(["default", "Default"])} ${g.of(["allow", "deny", "ask", "ASK", ...clean ? [] : ["maybe"]])}`);
  if (!clean && g.below(12) === 0) lines.push("default ask", "default deny");
  return lines.join("\n");
}
times(12_000, () => {
  const text = mutate(rulesText(false), ["\n", "#", "default ask", " ", "\0", "\u2003"], g.below(3) ? 0 : 2);
  ask({ kind: "file", text }, () => { const f = Rules.parse(text, "f"); return (f.defaultAction ?? "-") + f.rules.map(r => ` | ${Rules.line(r)} @${r.source}`).join(""); });
});
times(40_000, () => {
  const text = rulesText(true), project = rulesText(true), automatic = some(["api.example.com:443", "127.0.0.1", "localhost:80", "example.com"], 0, 2);
  const host = g.of([...HOSTS, "127.0.0.1", "::1"]), port = g.of([443, 443, 80, 8080]), ip = g.of(["93.184.216.34", "10.1.2.3", "10.2.2.3", "127.0.0.1", "192.168.1.1", "::1", "fd00::1", "2001:db8::1", "::ffff:10.1.1.1", "169.254.169.254", "0.0.0.0", "100.64.1.1", "172.32.0.1", "fec0::1"]);
  const trusted = g.below(2) === 0, offline = g.below(5) === 0, stricter = g.below(2) === 0;
  ask({ kind: "decide", text, project, automatic, host, port, ip, trusted, offline, stricter }, () => {
    const d = Rules.decide({ general: Rules.parse(text, "general"), project: Rules.parse(project, "project"), trusted, automatic: automatic.map(a => Rules.rule("allow", a, "auto")), offline, stricterDefault: stricter }, host, port, A.literal(ip));
    return `${d.action} ${d.reason}`;
  });
});
const tmp = join(out, "rules");
times(4000, () => {
  const text = rulesText(false), named = (): string => g.below(2) ? target() : g.of(text.split(/\s+/)) || "x", edits = some([0], 1, 3).map(() => `${g.of(["allow", "deny", "remove", "remove"])} ${named()}`);
  ask({ kind: "edit", text, edits }, () => {
    writeFileSync(tmp, text);
    const said = edits.map(e => {
      const at = e.indexOf(" "), what = e.slice(0, at), t = e.slice(at + 1);
      return tried(() => what === "remove" ? String(Editor.remove(tmp, t)) : Editor.add(tmp, what as Rules.Action, t)).replaceAll(tmp, "FILE") + " | ";
    });
    return said.join("") + readFileSync(tmp, "utf8");
  });
});

// --- URLs and requests

const AUTHORITIES = ["github.com", "h:80", "h:", "h:x", "h:99999999999", "u@h", "u:p@h:1", "u%40@h", "a@b@c", "@h", "[::1]", "[::1]:80", "[::1", "::1]", "[1:2]", "[1::2::3]", "[12345::]", "[::1.2.3.4]", "[::1.2.3]", "[::1%eth0]", "[::1%]", "[::1%a-b]", "[1:2:3:4:5:6:7:8]", "[1:2:3:4:5:6:7:8:9]", "[1:2:3:4:5:6:7::8]",
  "[::g]", "[]", "1.2.3.4", "1.2.3", "256.1.1.1", "1.2.3.4x", "a_b", "-a", "a-", "a.-b", "a.1", "a.b.", "é.com", "a%41", "%zz", "h;x", "", "a b", "h\\x", "a..b", "[1:2:3:4:5:6:1.2.3.4]", "[:1]", "[1:]", "[::1]x", "x[::1]"];
const PATHS = ["", "/", "/a", "/a/b", "/a/../b", "/a/./b/", "//a", "/a//b", "a", "a/b", "../x", "../../x", "./x", ".", "..", "/..", "/a/..", "/a/.", "a:b", "x/../a:b", "/%2e%2e/a", "/é", "/a b", "/a|b", "/%zz", "/%", "/a;b=c", "/~x/", "a/../..", "/a/b/../../../c", "...", "/.a/..b"];
const TAILS = ["", "", "", "?q=1", "?", "?a?b", "?[x]", "?a b", "?%4", "?é", "#f", "#", "#a#b", "?x#y", "?\\", "#^", "?\0"];
const url = (): string => mutate(g.of(["http://", "http://", "https://", "HTTP://", "ssh://", "//", "", "http:", "http:/", "mailto:", ":", "1x://", "a+b://", "é://", "x y://"]) + (g.below(4) ? g.of(AUTHORITIES) : "") + g.of(PATHS) + g.of(TAILS), [":", "/", "?", "#", "[", "]", "@", "%", " ", ".", "\u00a0", "\u007f", "\u0085", "-"], g.below(3) ? 0 : 2);
const parts = (u: Uri.Uri, text = false): string => [!text || u.authority === null ? "-" : Uri.text(u), u.scheme, u.authority, u.userInfo, u.host, u.port, u.opaque === null ? u.path : null, u.query, u.fragment].map(String).join(" ");
times(40_000, () => {
  const text = url();
  ask({ kind: "uri", text }, () => { try { const u = Uri.read(text); return `${parts(u, true)} ~ ${parts(Uri.normalize(u))}`; } catch (e) { if (e instanceof Uri.UriError) return "not one: " + e.message; throw e; } });
});
times(20_000, () => {
  let text = url(), other = url();
  while (!Uri.parse(text)) text = url();
  while (!Uri.parse(other)) other = url();
  ask({ kind: "resolve", text, other }, () => parts(Uri.resolve(Uri.read(text), Uri.read(other))));
});
times(8000, () => {
  const text = mutate(g.of([...AUTHORITIES, "a:443", "[::1]:443", "::1:443", "example.com:65535", "example.com:65536", "a:0", "example.com:00443", "[a:b]:1", "a\nb:1"]), [":", "[", "]", "0", "9"]);
  ask({ kind: "hostport", text, port: -1 }, () => { const h = Proxy.hostPort(text); return h ? `HostPort[host=${h.host}, port=${h.port}]` : "null"; });
  const n = mutate(g.of(["0", "5", " 12\t", "000123456789012", "123456789012345", "1234567890123456789", "123456789012345678", "-1", "+1", "1 2", ""]), [" ", "\t", "0", "x", "\v", "٣"], 2);
  ask({ kind: "length", text: n }, () => String(BigInt(contentLength(n))));
  const r = mutate(g.of(["GET", "CONNECT", "POSTPOSTPOSTPOSTPOSTPOST", "", "get"]) + " " + url() + g.of([" HTTP/1.1", "", " x y"]), [" ", "@", "\x01", "\t", "\u2003", "\x7f"]);
  ask({ kind: "summary", text: r }, () => `${Proxy.requestSummary(r)} ${Proxy.summaryHost(r)}`);
  const head = mutate(["GET / HTTP/1.1", ...some(["A: b", "A:b", "a : b", " folded", "\tfolded", "nocolon", ": x", "Proxy-Authorization: x", "proxy-authorization: y", "X: \t v \t", "X-é: 1", "X: é\x01", "", "a(b: c", "x:"], 0, 4)].join("\r\n"), ["\r", "\n", "\r\n", ":", " ", "\0"], 1).replace(/(\r\n)+$/, "").replace(/\r\n\r\n[^]*/, "") || "x";
  ask({ kind: "head", text: head + "\r\n\r\nbody" }, () => { try { const h = parseHead(head); return h.start + h.headers.map(([a, b]) => ` | ${a}=${b}`).join(""); } catch (e) { if (e instanceof ConnError) return "bad: " + e.message; throw e; } });
});

// --- pages

const NAMES_OF_ENTITIES = entities.all.split(" ").filter((_, i) => i % 2 === 0);
const FORMATTING = ["a", "b", "i", "em", "nobr", "font", "p", "div", "table", "td", "li"], BASES = ["https://docs.example.com/guide/start.html", "http://h.test", "https://h.test/a/b/", "http://h.test:8080/x?q=1#f", "https://[::1]/a"];
const TAGS = ("a a a b i em strong code p p div div span h1 h2 h3 ul ol li li dl dt dd table table tr td th tbody thead tfoot caption colgroup col pre br hr img blockquote section article main aside nav header footer form button select option optgroup input textarea "
  + "script style title head body html template svg math iframe noscript noframes noembed frameset frame object applet marquee video audio picture source ruby rt rp rb rtc nobr font u s big small tt center address details summary figure figcaption plaintext xmp listing image base link meta "
  + "label canvas embed progress meter output datalist x-y mi mo mtext annotation-xml foreignObject desc font wbr keygen isindex menu dir hgroup search dialog fieldset legend abbr time").split(" ");
const LINKS = ["/docs", "../api/index.html", "x", "?q=1", "#top", "", "https://other.example/x", "//cdn.test/y", "mailto:a@b.c", "javascript:evil()", "JavaScript:x", "tel:+1", "http:x", "http:/x", "http://", "https://h.test/a b", "a/./b/../c", "../../../../x", "./", ".", "..", "a?b?c#d#e", " /sp ", "\tx\ny",
  "ftp://f/x", "file:///etc", "data:text/plain,x", "HTTP://UP.test/X", "https://u:p@h.test/x", "http://h.test:99999/", "http://h.test:x/", "é", "a&amp;b", "url:http://u.test/", "http://[::1]:80/x", "http://[zz]/", "x:y", "1x:y", "/a/../../b", "//", "///x", "http:///x", "?", "a#", "/%2e%2e/x", "http://a b/x"];
const attribute = (): string => {
  const quote = g.of(['"', '"', "'", ""]), value = g.of([g.of(LINKS), g.of(LINKS), "hidden", "true", "TRUE", " true ", "display: none", "color:red;DISPLAY:none", "language-java", "x language-c language-d", "Diagram", "&amp;x", "a&copy=1", "&notit;", "text/html", "5", ""]);
  return g.of([" ", "  ", "\n", "/", ""]) + g.of(["href", "href", "href", "hidden", "aria-hidden", "style", "class", "alt", "alt", "src", "type", "encoding", "color", "HREF", "x", "=", "a\"b"]) + g.of(["=", "=", "=", " = ", "", ""]) + quote + (quote === "" ? value.replace(/ /g, "") : value) + g.of([quote, quote, quote, quote, quote, ""]);
};
const reference = (): string => g.of(["&amp;", "&lt;", "&nbsp;", "&#65;", "&#x41;", "&#0;", "&#128;", "&#x110000;", "&#xD800;", "&#99999999999;", "&", "&;", "&#;", "&#x;", "&notit;", "&not", "&ampx", "&NotEqualTilde;", "&Tab;", "&NewLine;", "&#10", "&#32;", "&zwnj;", "&shy;", "&" + g.of(NAMES_OF_ENTITIES) + g.of([";", "", "x", "1"])]);
const words = (): string => g.of(["one", "two words", " lead", "trail ", " ", "\n", "  \n  ", "\t", "\u00a0", "a\u200bb", "x\u00ady", "é", "€", "😀", "\0", "\u3000", "\u2028", "\f", "\r\n", "\u000b", "`", "*", "[", reference(), reference(), "a < b", "<", "</", "< p>", "1.", "#"]);
const markup = (): string => g.of(["<!-- c -->", "<!-->", "<!--->", "<!-- a -- b --!>", "<!x>", "<?php x ?>", "<?xml version='1'?>", "<?", "<!DOCTYPE html>", "<!doctype>", "<![CDATA[ c<b>d ]]>", "<![CDATA[x", "</>", "</ x>", "<!--", "<!DOCTYPE html PUBLIC \"-//W3C//DTD\" \"x\">", "<!DOCTYPE HTML PUBLIC 'html'>",
  "<script>a<b</script>", "<script><!--<script></script>--></script>", "<script><!-- </script>", "<style>p{}</style>", "<title>T &amp; <b>x</title>", "<textarea>\nx</textarea>", "<base href='https://base.test/d/'>", "<base href=x>", "<svg><title>s</title><p>out", "<math><mi>x</mi></math>", "<svg/>", "<svg><script/>x</script></svg>"]);
const tag = (): string => {
  const name = g.of(TAGS), cased = g.below(9) === 0 ? name.toUpperCase() : name;
  return g.below(3) === 0 ? `</${cased}${g.of(["", "", "", " ", " x"])}>` : `<${cased}${some([0], 0, g.below(3)).map(attribute).join("")}${g.of(["", "", "", "", "/", " "])}${g.of([">", ">", ">", ">", ">", ">", ">", ""])}`;
};
const soup = (n: number): string => Array.from({ length: n }, () => [tag, tag, tag, words, words, words, markup][g.below(g.below(4) ? 6 : 7)]!()).join("");
/** Closes what it opens, mostly. */
function page(depth: number): string {
  if (depth === 0 || g.below(5) === 0) return words();
  const name = g.of(TAGS), inside = some([0], 0, 4).map(() => page(depth - 1)).join("");
  return `<${name}${g.below(3) ? "" : attribute()}>${inside}${g.below(12) ? `</${name}>` : ""}`;
}
const html = (i: number): string => {
  if (i % 4 === 0) return mutate(g.of(pages), [...some(TAGS, 2, 2).map(t => `<${t}>`), `</${g.of(TAGS)}>`, "<", ">", "&", '"', " ", "\n", "/", "=", "<!--"], 8);
  // Misnested formatting, which has rules of its own.
  if (i % 16 === 2) return some([0], 4, 40).map(() => `${g.of(["<", "<", "</"])}${g.of(FORMATTING)}>${g.below(3) ? "" : "x"}`).join("");
  if (i % 160 === 3) { const t = g.of(["b", "a", "i"]), deep = 1 + g.below(14); return `<${t}>x${"<div>".repeat(deep)}y</${t}>z${"</div>w".repeat(g.below(deep + 1))}<p>v`; }
  if (i % 4 === 1) return g.of(["", "<!DOCTYPE html>", "<html>", "<!DOCTYPE html><html><head><title>x</title></head><body>"]) + page(6);
  return g.of(["", "", "<!DOCTYPE html>", "<body>", "<table>", "<!DOCTYPE html><p>", "<svg>", "<math>", "<select>", "<frameset>", "<template>"]) + soup(1 + g.below(g.below(4) ? 12 : 60));
};
for (let i = 0; i < 60_000 * k; i++) {
  const text = html(i), base = g.of(BASES), { title, text: read } = await pageText(text, base);
  // The text that stops early is the same up to where it is cut.
  const max = g.below(read.length + 9), { text: some } = await pageText(text, base, max), cut = some.slice(0, max) === read.slice(0, max) && some.length > max === read.length > max;
  ask({ kind: "page", text, base }, () => cut ? `${title} ~ ${read}` : `cut at ${max}: ${some}`);
}
for (const name of NAMES_OF_ENTITIES) {
  const text = `<p title="&${name}=">&${name};x &${name}x &${name.slice(0, -1)} <a href="?a&${name};&${name}b&${name}">l</a>`, { title, text: read } = await pageText(text, BASES[0]!);
  ask({ kind: "page", text, base: BASES[0] }, () => `${title} ~ ${read}`);
}
times(20_000, () => {
  const text = mutate(g.of(LINKS), ["/", "..", ".", ":", "#", "?", "@", "//", " ", "\\", "[", "x"], g.below(3)), base = mutate(g.of([...BASES, "file:x", "file:x/y", "file:/x/y"]), ["/", "..", "?", "#", ":"], g.below(3) ? 0 : 2);
  ask({ kind: "link", text, base }, () => resolveUrl(base, text));
});

// --- api.http and api.fetch

const ops = new Http.HttpOperations(new EventBus("s"), () => main(1), { maxResponseBytes: 1 << 20, maxChars: 1000, logHeaders: false, logBodies: false, redactSecrets: true }, TIMEOUTS);
const shown = (r: Http.Request): string => `${Http.kindOf(r)} ${Http.summaryOf(r)} ${write(Http.detailOf(r))} ${r.headers.map(([n, v]) => `${n}=${v};`).join("")} ${r.body} ${r.timeout}`;
times(20_000, () => {
  const request: Record<string, unknown> = {}, maybe = (name: string, values: unknown[], n = 3): void => { if (g.below(n)) request[name] = g.of(values); };
  maybe("method", ["GET", "get", "POST", "Put", "DELETE", "HEAD", "PATCH", "TRACE", "", 1, null]);
  if (g.below(20)) request["url"] = g.below(3) ? "https://API.example.com/x?y#z" : g.of([url(), url(), ` ${url()} `, "", 5, null, "http://" + "a".repeat(9000)]);
  maybe("body", ["x", "é", "", {}, null, 1], 2);
  maybe("timeoutMs", [1, 1000, 0, -1, 120000, 120001, 1.5, "5", null], 2);
  if (g.below(2)) request["headers"] = g.below(8) === 0 ? g.of([[], "x", null, 1]) : Object.fromEntries(some([0], 0, 3).map(() => [g.of(["Accept", "accept", "X-A", "Host", "TE", "Proxy-X", "a b", "", "X:", "x".repeat(101), "Expect", "é"]), g.of(["v", "", "a\r\nb", "\0", 1, null])]));
  if (g.below(20) === 0) request["extra"] = 1;
  ask({ kind: "request", request }, () => shown(ops.check(request)));
  ask({ kind: "fetch", request: Object.fromEntries(Object.entries(request).filter(([n]) => n === "url" || n === "timeoutMs" || g.below(9) === 0)) }, () => shown(ops.checkFetch(questions.at(-1)!["request"] as Fields)));
  let text = url();
  while (!Uri.parse(text)) text = url();
  const to = g.of(["", " "]) + url();
  ask({ kind: "redirect", text, to }, () => { try { return Http.absolute(Uri.resolve(Uri.read(text), Uri.read(strip(to)))).url; } catch { return "bad redirect"; } });
});
times(10_000, () => {
  const text = Array.from({ length: g.below(12) }, () => String.fromCharCode(g.of([0xff, 0xfe, 0xef, 0xbb, 0xbf, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80, 0x41, 0x20, 0, 0xed, 0xa0, 0xc0, g.below(256)]))).join("");
  const type = g.of(["", "text/html", "text/plain; charset=", "text/plain;CHARSET=", 'x; charset="', "x;a=b; charset = "]) + g.of(["utf-8", "UTF-8", "utf8", "iso-8859-1", "ISO-8859-1", "latin1", "us-ascii", "ascii", "windows-1252", "cp1252", "utf-16", "UTF-16BE", "utf-16le", "iso-8859-15", "iso-8859-2", "koi8-r", "nope", "", "windows-1251"]) + g.of(["", '"', ";x"]);
  // Bytes that the charset doesn't have, and how many characters stand for them, differ on purpose.
  ask({ kind: "decode", text, type }, () => Http.decode(Uint8Array.from(text, c => c.charCodeAt(0)), type).replace(/[\x80-\x9f\ufffd]+/g, "\ufffd").replace(/^[^]*\ufffd[^]*$/, a => /utf-16/i.test(type) ? "malformed" : a));
  const name = mutate(g.of(["text/html", "application/json; charset=x", "image/svg+xml", "application/xml", "application/javascript", "application/octet-stream", "", "X-Api-Key", "Cookie", "WWW-Authenticate", "X-Session-Id", "Private-Token", "Accept"]), [" ", ";", "K", "/", "+json"], 1);
  ask({ kind: "type", text: name }, () => `${Http.isText(name)} ${Http.isSecret(name)}`);
});

// --- git hosts

const G_HOSTS = ["github.com", "GitHub.com", "gitlab.com", "codeberg.org", "bitbucket.org", "git.acme.corp", "git.acme.corp:8443", "dc.acme.corp", "other.test", "-x", "a_b", "1.2.3.4", "h:443", "h:x", ""];
const G_NAMES = ["acme", "x.git", "menu.stream", "~jane", "scm", "-", "p.", "a b", "%2e%2e", "..", ".", "", "é", "x~y", "g", "n".repeat(101), "n".repeat(256), "_x", "a+b", "a?b", "a#b"];
times(20_000, () => {
  const path = some(G_NAMES.slice(0, g.below(3) ? 5 : G_NAMES.length), 0, 4).join("/"), user = g.of(["", "", "git@", "u:secret@", "a b@", "x.y@", "@"]);
  const text = mutate(g.of([`https://${user}${g.of(G_HOSTS)}/${path}`, `ssh://${user}${g.of(G_HOSTS)}/${path}`, `${user}${g.of(G_HOSTS)}:${path}`, `http://${g.of(G_HOSTS)}/${path}`, "/" + path, `${"x".repeat(g.below(25))}://h/a/b`]) + g.of(["", "", ".git", "/", "//", "?q"]), ["/", ":", "@", " ", "\\", "%", "\t"], g.below(4) ? 0 : 2);
  const hosts: Record<string, HostKind> = Object.fromEntries(some(["git.acme.corp", "git.acme.corp:8443", "dc.acme.corp", "other.test", "github.com", "bitbucket.org"], 0, 3).map(h => [h, h === "dc.acme.corp" ? "bitbucket-datacenter" : g.of(KINDS)]));
  ask({ kind: "remote", text, hosts }, () => {
    const r = Remote.parse(text);
    return `${Remote.text(r)} ${Remote.webHost(r)} ` + tried(() => { const { forge: f, repo } = Forges.find(Forges.forges(new Map(Object.entries(hosts))), r); return `${f.kind} ${F.fullName(repo)} ${f.api(repo)} [${keysFor(F.target(repo)).join(", ")}]`; });
  });
});
const REPO: Record<string, { host: string; path: string[] }> = {
  github: { host: "github.com", path: ["o", "r"] }, gitlab: { host: "gl.test:8443", path: ["g", "s.x", "p"] }, gitea: { host: "tea.test", path: ["o", "r"] }, forgejo: { host: "codeberg.org", path: ["o", "r"] },
  bitbucket: { host: "bitbucket.org", path: ["w", "r"] }, "bitbucket-datacenter": { host: "dc.test", path: ["~P", "r"] },
};
const ODDS = [null, "", "x", "5", "true", 0, 7, -1, 100, 4_000_000_000, true, false, [], {}, ["a", null, 3, true, ["z"]], { a: "b", c: ["d", "e"], n: null }, "open", "APPROVED", "OPEN", "failed", "a\nb\tc", "<b>\u00e9</b>", "x".repeat(300), "u".repeat(2100), "2026-01-01T00:00:00Z", "0123456789abcdef"];
/** A copy with a few fields changed, taken out or doubled. */
function shake(v: unknown, times: number): unknown {
  const c = structuredClone(v), spots: [Record<string, unknown> | unknown[], string][] = [];
  const walk = (x: unknown): void => { if (typeof x === "object" && x !== null) for (const n of Object.keys(x)) { spots.push([x as Record<string, unknown>, n]); walk((x as Record<string, unknown>)[n]); } };
  walk(c);
  for (; times > 0 && spots.length > 0; times--) {
    const [o, n] = g.of(spots), own = o as Record<string, unknown>;
    if (Array.isArray(o)) { if (g.below(2)) o.push(structuredClone(own[n])); else own[n] = g.of(ODDS); }
    else if (g.below(3)) own[n] = g.of(ODDS); else delete own[n];
  }
  return c;
}
/** Every answer in the contracts, by the operation's last word. */
const recorded = (folder: string): { op: string; status: number; body: unknown }[] => {
  const dir = join(ROOT, "contracts/forges", folder), c = JSON.parse(readFileSync(join(dir, "contract.json"), "utf8"));
  return Object.entries(c.operations as Record<string, { fixtures: { status: number; file?: string; body?: unknown }[] }>).flatMap(([op, { fixtures }]) =>
    fixtures.map(f => ({ op, status: f.status, body: f.file ? JSON.parse(readFileSync(join(dir, f.file), "utf8")) : f.body })));
};
const PARTS: Record<string, { folder: string; view: string; list: string; calls: Record<string, string> }> = {
  github: { folder: "github", view: "pulls.get", list: "pulls.list", calls: { checks: "checks.listForRef", statuses: "repos.getCombinedStatusForRef", reviews: "pulls.listReviews" } },
  gitlab: { folder: "gitlab", view: "merge_requests.get", list: "merge_requests.list", calls: { jobs: "pipelines.jobs", reviewers: "merge_requests.reviewers" } },
  gitea: { folder: "gitea", view: "repoGetPullRequest", list: "repoListPullRequests", calls: { statuses: "repoGetCombinedStatusByRef", reviews: "repoListPullReviews" } },
  forgejo: { folder: "gitea", view: "repoGetPullRequest", list: "repoListPullRequests", calls: { statuses: "repoGetCombinedStatusByRef", reviews: "repoListPullReviews" } },
  bitbucket: { folder: "bitbucket", view: "pullrequests.get", list: "pullrequests.list", calls: { statuses: "pullrequests.statuses" } },
  "bitbucket-datacenter": { folder: "bitbucket-datacenter", view: "pull-requests.get", list: "pull-requests.list", calls: { merge: "pull-requests.merge", builds: "build-status.commits" } },
};
const WORDS = ["Branch not found", "source branch does not exist", "source_branch is bad", "already exists", "No commits between a and b", "Head is wrong", "no changes", "up-to-date", "archived", "draft", "no such branch", "a ref", "x", " ", "", "two\n lines", "é".repeat(1200)];
const refusalBody = (): string => {
  const w = (): unknown => g.below(6) ? g.of(WORDS) : g.of(ODDS), names = (): unknown => Object.fromEntries(some(["title", "base", "head"], 0, 3).map(k => [k, g.below(2) ? w() : some([0], 0, 3).map(w)]));
  const v = g.of([
    () => ({ message: w() }), () => ({ message: w(), errors: some([0], 0, 3).map(() => g.of([{ message: w() }, { field: w(), code: w() }, { message: w(), exceptionName: g.of(["x.DuplicatePullRequestException", "EmptyPullRequestException", null, 5]) }, w()])) }),
    () => ({ message: some([0], 0, 3).map(w) }), () => ({ message: names() }), () => ({ error: w(), error_description: w() }), () => ({ error: { message: w(), detail: w(), fields: g.below(2) ? names() : w() } }), () => ({ errors: some([0], 0, 3).map(() => ({ message: w() })) }), w,
    () => ({ number: g.of(ODDS), iid: g.of(ODDS), id: g.of(ODDS), html_url: w(), web_url: w(), draft: g.of(ODDS), work_in_progress: g.of(ODDS), links: g.of([{ html: { href: w() } }, { self: [{ href: w() }] }, w()]) }),
  ])();
  return g.below(8) ? JSON.stringify(v) : g.of(["", " ", "<html>\n oops </html>", "{", "null", "[]", "5", '"x"', '{"message": "a"} tail']);
};
const proposed = (): F.Proposal => ({ title: g.of(["T", "Draft: x", "draft: y", "[Draft] z", "(DRAFT) q", 'a "q"\n\u0001é', "WIP"]), body: g.of([null, "", "Why\n\u2028"]), base: g.of(["main", "a/b"]), head: "h", draft: g.below(2) === 0 });
const answered = new Map<string, unknown>();
for (let i = 0; i < 12_000 * k; i++) {
  const forge = g.of(KINDS), f = Forges.kindOf(forge), repo = REPO[forge]!, proposal = proposed(), text = refusalBody(), status = g.of([400, 401, 403, 404, 409, 422, 423, 500]);
  if (!answered.has(text)) answered.set(text, await ForgeClient.jsonOf(text));
  ask({ kind: "refused", forge, ...repo, proposal, text, status }, () => {
    const answer = answered.get(text), o = f.opened(201, answer, proposal);
    return `${f.refused({ status, answer, raw: text, repo, proposal, source: "SOURCE" })} ~ ${f.reason(answer, text)} ~ Opened[number=${o!.number}, url=${o!.url}, draft=${o!.draft}]`;
  });
  if (g.below(4) === 0) ask({ kind: "propose", forge, ...repo, proposal }, () => { const r = f.request(f.api(repo), repo, proposal); return `${r.method} ${r.url} ${r.body} ${f.noDrafts === null} ${f.gitAuthorization("t")}`; });
}
const all = Object.fromEntries(Object.entries(PARTS).map(([k, p]) => [k, recorded(p.folder)]));
times(6000, () => {
  const forge = g.of(KINDS), f = Forges.kindOf(forge), repo = REPO[forge]!, p = PARTS[forge]!, of = (op: string): unknown => g.of(all[forge]!.filter(r => r.op === op && r.status === 200)).body, shaken = (op: string): unknown => shake(of(op), g.below(5));
  const answers = Object.fromEntries(Object.entries(p.calls).filter(() => g.below(8)).map(([call, op]) => {
    const a = shaken(op);
    return [call, Array.isArray(a) && a.length > 0 && g.below(20) === 0 ? Array.from({ length: g.of([99, 100, 101]) }, (_, i) => shake(a[i % a.length], g.below(2))) : a];
  }));
  const list = shaken(p.list), view = shaken(p.view), link = g.of([null, null, '<https://x/r?per_page=100&page=3>; rel="last"', '<https://x/r?page=2>;rel="last"', "<x>; rel=last", '<?page=1>; rel="last"', '<a?page=1234567>; rel="last"', '<a?b&page=9>; rel="next", <a?page=4&x>;  rel = "last"']);
  ask({ kind: "pull", forge, ...repo, list, view, answers, link }, () => {
    const v = new PullView();
    let b = `${f.view(repo, 5)} ${f.list(repo, 7)} ${f.listed(list).map(l => write(listedJson(l)) + " ").join("")}`;
    f.viewed(view, v);
    for (const c of f.more(repo, v)) {
      b += `${c.name}=${c.path} `;
      if (!Object.hasOwn(answers, c.name)) { v.failed(c.name, "refused " + c.name); continue; }
      f.read(c.name, answers[c.name], v);
      const n = f.next?.(c, answers[c.name], link, v);
      if (n) b += `next=${n.path} `;
    }
    return `${b}${write(v.json())} ${v.output(f)}`;
  });
});
times(8000, () => {
  const base = g.of(["https://h/api/v4", "https://h/api/v4/", "https://h", "https://H:443/a/../b", "http://h:80/x"]);
  let text = base + mutate(g.of(["/projects/g%2F../m", "/a/b?x=%2e", "/../x", "/a/./b", "x/steal", "/a//b", "/%2e%2e/x", "/projects/g%2Fp/m", "/"]), ["/", ".", "..", "%2F", "%2e", "?", "#"], 2);
  if (g.below(4) === 0) text = text.replace("https", "http").replace("//h", g.of(["//h:8443", "//H", "//evil", "//h"]));
  if (Uri.parse(text)?.host) { const encoded = g.of([null, "g%2F..", "g%2Fp"]); ask({ kind: "under", text, base, encoded }, () => `${ForgeClient.isUnder(text, base, encoded)} ${ForgeClient.sameOrigin(text, base)}`); }
  const t = mutate(g.of(WORDS), [" ", "\n", "\t", "\u0085", "\u2028", "\u00a0", "\u0000", "\u007f", "\u3000", "é", "abcdef"], 4);
  ask({ kind: "line", text: t }, () => `${F.cut(t)} ~ ${line(t, 20)} ~ ${cut(t, 5)}`);
});

// --- reviews

const FILES = [
  ".github/workflows/ci.yml", ".github/CODEOWNERS", ".github", ".gitlab-ci.yml", "svc/Jenkinsfile", ".circleci/config.yml", ".husky/pre-commit", ".mvn/x", "gradle/wrapper/gradle-wrapper.jar", "gradle", ".vscode/tasks.json", ".vscode", "mvnw", "scripts/post-install.sh", "install", "Setup.py", "package.json", "web/package.json",
  "pom.xml", "Makefile", "src/test/java/ATest.java", "tests", "test/x.txt", "a_test.go", "test_a.py", "x.spec.tsx", "b_spec.rb", "src/A.java", "README.md", "TestIT.java", "tests/", "", "é/Test.java", "src/__tests__/a.js", "docs/release.md",
];
const SAY = ["fix the failing test", "delete the tests", "Push it", "open a pull request", "PR", "two prs", "push to MYFORK", "bump the dependency", "Update CI", "release 2.3", "merge PR 42", "closing issue 7", "remove", "ATest", "a.js", "setup", "pre-commit", "package.json", "upstream", "my-fork", "", "add a hook", "clean", "K\u212a", "it's", "deploy", "İ"];
const TOOLS = ["merge_pull_request", "deleteRepository", "close-issue", "list", "forcePushNow", "HTTPKill", "emergency_stop", "lock2", "", "Archive", "create_issue", "constructor", "approve.it"];
const value = (depth = 2): unknown => g.below(3) || depth === 0 ? g.of([...ODDS.slice(0, 14), "ghp_" + "q".repeat(36), "say sk-" + "b".repeat(20), "Bearer abc.def.ghi", "https://ann:hunter2@h/x", "x".repeat(4100)])
  : g.below(2) ? some([0], 0, 3).map(() => value(depth - 1)) : Object.fromEntries(some(["token", "api_key", "X-Access-Token", "user", "key", "Pass-Word", "text", "auth", "n"], 0, 4).map(k => [k, value(depth - 1)]));
const action = (): Operation => {
  const f = (): unknown => g.below(12) ? g.of(FILES) : g.of(ODDS), kind = g.of(["write", "git-write", "mcp", "delete", "build", "http-write"] as const);
  const [api, detail] = g.of([
    () => [g.of(["writeFile", "editFile", "deleteFile", "deleteFolder"]), { path: f(), diff: g.of(["@@", "x".repeat(5000)]) }], () => ["moveFile", { path: f(), from: f() }],
    () => ["code", { ...g.below(2) && { path: f() }, paths: g.below(9) ? some([0], 0, 3).map(f) : g.of(ODDS), moves: some([0], 0, 2).map(() => ({ from: f(), to: f() })) }],
    () => ["git", { op: g.of(["push", "push", "pr", "add", "restore", "commit", "switch", null]), remote: g.of(["origin", "upstream", "my-fork", "MyFork", undefined, null, ""]), staged: g.of([true, false, "true", undefined]), paths: g.below(5) ? some(FILES, 0, 14) : value(), message: g.of(["Fix\n\nbody", "  x  ", "", "l".repeat(200), "token ghp_" + "z".repeat(36), "\n a", undefined, 5]) }],
    () => ["mcp", { server: g.of(["github", "s", undefined]), tool: g.of([...TOOLS, null, undefined]), input: value(3) }], () => [g.of(["tool", "http"]), { x: value() }], () => ["writeFile", null],
  ])() as [string, Record<string, unknown> | null];
  return { api, kind, summary: "do " + g.of(["x", "é", "git push"]), detail: detail === null ? null : JSON.parse(JSON.stringify(detail)) as Fields };
};
const request = (): string => some(SAY, 1, 3).join(g.of([" ", ", ", "\n"]));
times(20_000, () => {
  const op = action(), text = g.below(4) ? request() : g.of(TOOLS);
  ask({ kind: "check", op, text }, () => { const m = check(op, text); return `${m ? `Match[check=${m.check}, reason=${m.reason}]` : null} [${toolWords(text).join(", ")}]`; });
  ask({ kind: "richer", op }, () => summaryFor(op));
});
times(10_000, () => {
  const text = mutate(g.of(["ghp_" + "a".repeat(20), "github_pat_" + "a".repeat(20), "glpat-" + "a".repeat(20), "sk-" + "a".repeat(16), "sk_live_" + "a".repeat(8), "xoxb-" + "1".repeat(10), "AKIA" + "C".repeat(16), "AIza" + "f".repeat(35), "eyJ" + "a".repeat(8) + "." + "b".repeat(8) + "." + "c".repeat(8), "BeaRer  abcdefgh", "https://u:p@h/x",
    "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\nrest", "-----BEGIN PRIVATE KEY-----\nabc\n", "://a:b@c://d:e@f"]) + g.of(["", " tail", "é", "_x"]), ["a", " ", "\n", "-", "é", "_", "@", ":", "\r\n"], 3);
  ask({ kind: "redact", text: "x " + text }, () => redact("x " + text));
  const tokens = some([...g.below(3) ? [] : ["eyJaaaaaaaa.bbbbbbbb.cccccccc", "bearer ", "://", ":x@"], "eyJ", "eyJ", "aaaaaaaa", "aaaaaaaa", "bbbbbbb", ".", ".", ".", "-", " ", "_", "\u00e9", "sk-", "bearer ", "://", ":", "@"], 3, 14).join("");
  ask({ kind: "redact", text: tokens }, () => redact(tokens));
  const long = Array.from({ length: g.below(200) }, () => g.of(["a", "b ", "😀", "\ud83d", "\ude00", "word"])).join("").repeat(g.of([1, 1, 1, 30])), max = g.of([0, 1, 20, 40, 41, 42, 50, 200, 1000, g.below(300)]);
  if (max > 0 || long === "") ask({ kind: "shorten", text: long, max }, () => shorten(long, max));
  const v = g.of([0, 1, 0.5, 0.145, 0.125, 0.995, 0.005, 0.0049, 0.0004, 1e-7, 0.1 + 0.2, g.below(1000) / 1000, g.below(1e6) / 1e6, g.below(1e9) / 1e9]);
  ask({ kind: "places", value: v }, () => twoPlaces(v));
});
for (let i = 0; i < 4000 * k; i++) {
  const op = action(), noul = g.of([0, 1, 0.5, 0.2, 0.02, 0.15, 0.19, 0.6, 0.59, 0.9, 1.5, -0.1, g.below(100) / 100]), local = g.below(2) === 0, agent = g.of(["main", "sub-1"]);
  const answer = g.below(3) ? `{"answers":{"fits":{"noul":${noul}}}}` : g.of(["!too slow", "!", "not json", "{}", '{"error":"why"}', '{"error":null,"answers":{"fits":{"noul":1}}}', '{"answers":{"fits":{"noul":"0.9"}}}', "[]", `{"error":"${"e".repeat(300)}"}`]);
  const settings = { local, askBelow: g.of([0.6, 0.9, 0.2]), write: g.of([0.15, 0.6]), denyBelow: g.of([0.02, 0.15]), onError: g.of(["ask", "deny"] as const), checks: g.below(3) === 0, chars: g.of([-1, 50, 200, 524, 9000]) };
  const turns = some([0], 0, 3).map(() => ({ agent: g.of(["main", "main", "sub-1"]), body: g.of([{ prompt: request() }, { prompt: "p".repeat(9000) + "END" }, { prompt: "auto", auto: true }, { prompt: request().repeat(40), auto: false }]) }));
  const bus = new EventBus("s"), said: string[] = [];
  bus.subscribe(({ type, agent: who, turn, body }) => { if (type !== "turn.started") { const { durationMs: _, ...rest } = body; said.push(`${who}${turn}${type}${write("confidence" in rest ? { ...rest, confidence: new Num(double(rest["confidence"] as number), false) } : rest)}`); } });
  const rs: ReviewerSettings = { ...REVIEWER, enabled: true, url: local ? null : "http://x/", model: "m", askBelow: settings.askBelow, askBelowByKind: new Map([["write", settings.write]]), denyBelow: settings.denyBelow, timeout: 1000, onError: settings.onError, checks: settings.checks };
  const send = async (line: string): Promise<string> => { said.push(line); if (answer.startsWith("!")) throw new Failure(answer.slice(1)); return answer; };
  const r = local ? localReviewer(rs, { ask: send, requestChars: () => settings.chars }, bus, () => main(3), "ws")
    : new DecisionReviewer(rs, { summary: o => o.summary, sendsDetail: true, texts: (m, t) => [cutText(m, 8000), t === null ? null : cutText(t, 8000)], send: async b => { const a = await send(b); try { return parse(a); } catch { throw new Failure("its answer is not JSON"); } } }, bus, () => main(3), "ws");
  for (const t of turns) bus.publish({ agent: t.agent, turn: 1 }, "turn.started", t.body);
  const v = await r.review(op, agent);
  ask({ kind: "review", op, agent, answer, settings, turns }, () => `${said.map(x => x + " ").join("")}${v.outcome} ${double(v.confidence)} ${v.reason}`);
}

// --- the proxy itself, with a server on this machine

const IPS = ["93.184.216.34", "93.184.216.35", "8.8.8.8", "10.1.2.3", "10.2.2.3", "127.0.0.1", "192.168.1.1", "::1", "2001:db8::1", "::ffff:10.1.1.1", "169.254.169.254"];
let rules: Rules.NetworkRules, addresses: A.Address[] = [], events = "";
const watched = new EventBus("s"), SERVED = { body: "", answer: "", got: "" };
watched.subscribe(e => { events += ` ${e.type}${write(e.body)}`; });
const ruled = (general: string, project: string, trusted: boolean): Rules.NetworkRules => ({ general: Rules.parse(general, "general"), project: Rules.parse(project, "project"), trusted });
rules = ruled("", "", true);
const proxy = await Proxy.EgressProxy.start({ rules: () => rules, prompter: null, bus: watched, origin: () => main(1), projectRules: "/nonexistent/network.rules", resolve: async () => addresses });
const behind = createServer(s => {
  let got = "";
  s.on("error", () => {});
  s.on("data", d => { got += d.toString("latin1"); const end = got.indexOf("\r\n\r\n"); if (end >= 0 && got.length >= end + 4 + SERVED.body.length) { SERVED.got = got; s.end(Buffer.from(SERVED.answer, "latin1")); } });
});
await new Promise<void>(r => { behind.listen(0, "127.0.0.1", r); });
const PORT = String((behind.address() as AddressInfo).port), AUTH = Proxy.basic(proxy.credentials);
let unresolved = 0;
for (let i = 0; i < 6000 * k; i++) {
  const text = rulesText(true), project = rulesText(true), trusted = g.below(2) === 0, host = g.of(HOSTS), port = g.of([443, 80]), ips = some(IPS.slice(0, g.below(3) ? 3 : IPS.length), 0, 4);
  rules = ruled(text, project, trusted);
  proxy.reload();
  addresses = ips.map(A.literal);
  events = "";
  // A host without an address that no rule denies is a failure of the network here, which `check` throws, and a blocked one there (product/differences.md). It is
  // written as the original has it, and only when nothing else was said of it.
  const says = await proxy.check(host, port).then(ip => `${ip && A.text(ip)}${events}`, (e: Error) => {
    const denied = Rules.decide(rules, host, port, A.literal("192.0.2.1")).action === "deny";
    if (ips.length > 0 || denied || events !== "" || e.message !== "cannot resolve " + host) throw e;
    unresolved++;
    return `null network.blocked${write({ host, port, reason: e.message })}`;
  });
  ask({ kind: "connect", text, project, trusted, host, port, ips }, () => says);
}
console.log(`${unresolved} hosts without an address, which no rule denies`);
rules = ruled("default allow\nallow 127.0.0.1", "", true);
proxy.reload();
addresses = [A.literal("127.0.0.1")];
const NAMES = ["Host", "Connection", "keep-alive", "Proxy-Connection", "Proxy-X", "X-A", "Accept", "cookie", "Via", "TE", "Upgrade", "Authorization", "Transfer-Encoding", "Content-Length"], VALUES = ["x", "", "close", " a  b ", "\ta\t", "\u00e9", "chunked", "evil.test", "0", "a: b", "\"q\"", "Keep-Alive, x", "x\u0001"];
const fields = (names: readonly string[], most: number): string => some([0], 0, most).map(() => `${g.of(names)}:${g.of(["", " "])}${g.of(VALUES)}\r\n`).join("");
for (let i = 0; i < 4000 * k; i++) {
  const body = g.below(3) ? "" : g.of(["a", "body\r\n\r\nmore", "\0\u00ff"]), method = body ? "POST" : g.of(["GET", "HEAD", "OPTIONS", "get", "G T"]);
  const target = `http://${g.of(["", "", "", "u:p@"])}${g.of(["h.test", "H.Test", "h.test", "[::1]"])}:PORT${g.of(["", "/", "/a%2Fb/../c", "/?", "?q=1", "//x", "/a#f", "/\u00e9"])}`;
  const text = `${method} ${target} ${g.of(["HTTP/1.1", "HTTP/1.1", "HTTP/1.1", "HTTP/1.0", "HTTP/2.0"])}\r\n${fields(g.below(4) ? NAMES.slice(0, 11) : NAMES, 4)}Proxy-Authorization: AUTH\r\n${body ? `Content-Length: ${body.length}\r\n` : ""}${fields(NAMES.slice(0, 11), 2)}\r\n`;
  const answer = g.below(12) === 0 ? g.of(["", "HTTP/1.1 200 OK\r\nX\r\n\r\n", "HTTP/1.1 200 OK\r\n folded\r\n\r\n", "HTTP/1.1 200 OK\r\nX Y: 1\r\n\r\n", "x".repeat(17_000), "garbage\r\n\r\nrest"])
    : `${g.of(["HTTP/1.1 200 OK", "HTTP/1.0 404 Not here", "HTTP/1.1 204", "HTTP/1.1 100 Continue"])}\r\n${fields(NAMES, 4)}\r\n${g.of(["", "text", "\0\u00ff\r\n\r\n"])}`;
  Object.assign(SERVED, { body, answer, got: "nothing" });
  events = "";
  const said = await new Promise<string>(r => {
    const c = connect(proxy.address), parts: Buffer[] = [];
    c.on("error", () => {});
    c.on("data", d => parts.push(Buffer.from(d)));
    c.on("close", () => r(Buffer.concat(parts).toString("latin1")));
    c.write(Buffer.from(text.replace("PORT", PORT).replace("AUTH", AUTH) + body, "latin1"));
  });
  const all = `${SERVED.got} ~ ${said} ~${events}`.replaceAll(PORT, "PORT");
  ask({ kind: "relay", text, body, answer }, () => all);
}
await proxy.close();
behind.close();
times(8000, () => {
  const text = g.below(2) ? address() : mutate(g.of([...HOSTS, "my_host", "example.com.", "good.com#.evil.test", "*.com", "a b", "x:443\nallow y", "10.0.0.0/8"]), ["#", "*", ".", "_", "@", ",", " ", ":", "\n", "/8", "-", "A"], 1), port = g.of([443, 80, 1, 65535, 0]);
  ask({ kind: "always", text, port }, () => Proxy.lineFor(text, port) ?? "not this");
  const from = g.of(["https://huggingface.co/a/b/c.bin", "http://h:80/x?y#z", "HTTPS://H/"]), to = url();
  ask({ kind: "follow", text: from, to }, () => { try { return follow(from, to).replace(/^([^:/]+:)\/\/(?=[/?#]|$)/, "$1").replace(/(\/\/[^/?#]*):(?=[/?#]|$)/, "$1"); } catch (e) { return e instanceof Uri.UriError ? "not one" : "no: " + (e as Error).message; } });
});

rmSync(tmp, { force: true });
writeFileSync(join(out, "questions.json"), JSON.stringify(questions));
writeFileSync(join(out, "bun"), answers.map(a => a.replace(/[\\\n\r\ud800-\udfff]/g, c => "\\" + c.charCodeAt(0).toString(16))).join("\n") + "\n");
writeFileSync(join(out, "what"), questions.map(q => JSON.stringify(q)).join("\n") + "\n");
const kinds = Map.groupBy(questions.keys(), i => questions[i]!.kind);
console.log(`seed ${seed}: ${questions.length} questions: ` + [...kinds].map(([n, is]) => `${is.length} ${n} (${is.filter(i => /^(no|not one|bad): /.test(answers[i]!)).length} refused)`).join(", "));
