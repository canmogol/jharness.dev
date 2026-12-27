// The browser page's files (assets/web), which the program carries.
import app from "../../assets/web/app.js" with { type: "text" };
import css from "../../assets/web/app.css" with { type: "text" };
import dictation from "../../assets/web/dictation-worklet.js" with { type: "text" };
import highlight from "../../assets/web/highlight.js" with { type: "text" };
import index from "../../assets/web/index.html" with { type: "text" };
import markdown from "../../assets/web/markdown.js" with { type: "text" };
import reopenPage from "../../assets/web/reopen.html" with { type: "text" };
import reopen from "../../assets/web/reopen.js" with { type: "text" };

const JS = "text/javascript; charset=utf-8", HTML = "text/html; charset=utf-8";
export interface PageFile { readonly type: string; readonly text: string }
/**
 * Spec 186 (D-222): the script of the page that an address without a token gets, which reopens the page with the token this tab
 * kept (the page drops it from the address bar). It holds no token, so it needs none.
 */
export const REOPEN_JS = "/reopen.js";
export const REOPEN_PAGE: PageFile = { type: HTML, text: String(reopenPage) };
/** What each path serves; the page itself has __TOKEN__ and __CONTROL__ to fill in. */
export const FILES: ReadonlyMap<string, PageFile> = new Map([
  ["/", { type: HTML, text: String(index) }],
  ["/app.js", { type: JS, text: String(app) }],
  ["/markdown.js", { type: JS, text: String(markdown) }],
  ["/highlight.js", { type: JS, text: String(highlight) }],
  ["/app.css", { type: "text/css; charset=utf-8", text: String(css) }],
  ["/dictation-worklet.js", { type: JS, text: String(dictation) }],
  [REOPEN_JS, { type: JS, text: String(reopen) }],
]);
