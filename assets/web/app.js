// JHarness read-only session viewer (spec 048). Text is only ever set with textContent: event text can't become markup.
"use strict";

// Spec 176 (D-212): one list of event levels, as the terminal's /events. The host stamps each event's "level", the lowest
// choice that shows it (none: replies and what needs you; steps; details: api calls, permissions, processes; all); the page
// only compares it with this browser's choice. An unknown level counts as "all", as in the terminal.
function jharnessShows(choice, level) {
  const levels = ["none", "steps", "details", "all"];
  const c = levels.indexOf(choice);
  const l = levels.indexOf(level);
  return (l < 0 ? 3 : l) <= (c < 0 ? 1 : c);
}

// A repository's text on one line: controls, and the marks that turn the reading direction around, become "?".
function jharnessPlain(text) {
  return String(text).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "?");
}

// Spec 262: what JHarness asked git around a call, as the terminal's line says it.
function jharnessLookupsLine(l) {
  return l.what + ": " + l.checks + " check" + (l.checks === 1 ? "" : "s") + ", " + l.ms + " ms" + (l.failed ? ", " + l.failed + " failed" : "");
}

// Whether a program's end is a failure. Exit 1 with no output is an answer (nothing found: git's config queries, rg; spec 126), and what the user
// stopped didn't fail.
function jharnessProgramFailed(ev) {
  return ev.timedOut === true || (!ev.cancelled && ev.exitCode !== 0 && !(ev.exitCode === 1 && !String(ev.output || "").trim()));
}

// Spec 262: a lookup's command, without the settings that JHarness gives every git.
function jharnessLookupCommand(executable, args) {
  const all = Array.isArray(args) ? args.map(String) : [];
  let i = 0;
  while (i < all.length && all[i].startsWith("-")) i += all[i] === "-c" ? 2 : 1;
  return jharnessPlain([executable].concat(all.slice(i)).join(" "));
}

// Spec 176: this browser's Events choice: the stored one, else "details" for a browser that had spec 126's details on,
// else "steps", the terminal's default.
function jharnessEventsChoice(stored, oldDetails) {
  if (["none", "steps", "details", "all"].indexOf(stored) >= 0) return stored;
  return oldDetails === "on" ? "details" : "steps";
}

// Spec 196: an agent as the page names it everywhere, by the terminal's rule (Talking.nameOf): its custom agent's name,
// without control, format or space characters and cut to 20 with "…", then sub-N, "tester (sub-1)"; else its own name,
// "sub-1" or "main". A custom agent named default, main, all or sub-N has no name of its own there either.
function jharnessAgentLabel(a) {
  const own = String(a && a.name || "");
  const n = typeof (a && a.customAgent) === "string" ? a.customAgent.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\t\n\v\f\r ]+/gu, "") : "";
  if (!n || n === "default" || n === "main" || n === "all" || /^sub-\d+$/.test(n)) return own;
  const cut = n.length <= 20 ? n : n.slice(0, /[\uD800-\uDBFF]/.test(n.charAt(18)) ? 18 : 19) + "\u2026";
  return cut + " (" + own + ")";
}

// Spec 196: the message box's target select: main, then each open subagent but the one the terminal talks to, named as
// the Agent select names them. The values stay the agents' names, which is what the host takes.
function jharnessTargetChoices(agents, talking) {
  return [{ value: "main", label: "main" }].concat((Array.isArray(agents) ? agents : [])
    .filter(a => a && a.open && typeof a.name === "string" && a.name !== talking)
    .map(a => ({ value: a.name, label: jharnessAgentLabel(a) })));
}

// Spec 196: the message box's placeholder for the chosen target: "Message the main agent (Ctrl+Enter sends)", or the
// subagent by its label, "Message tester (sub-1) (⌘+Enter sends)".
function jharnessMessageHint(choices, to, keys) {
  const c = (Array.isArray(choices) ? choices : []).find(x => x && x.value === to);
  return "Message " + (!to || to === "main" ? "the main agent" : c ? c.label : to) + " (" + keys + " sends)";
}

// Spec 176: the Agent select's choices, as /follow's: main, each subagent (by its custom agent's name and sub-N when it
// runs as one), then all (value ""). Only subagents' names: plugins and dictation aren't agents there.
function jharnessAgentChoices(subagents) {
  const seen = new Set();
  const subs = (Array.isArray(subagents) ? subagents : []).filter(a => a && /^sub-\d+$/.test(a.name) && !seen.has(a.name) && seen.add(a.name))
    .map(a => ({ value: a.name, label: jharnessAgentLabel(a) }));
  return [{ value: "main", label: "main" }].concat(subs, [{ value: "", label: "all" }]);
}

// Spec 164: a check's result as the TUI writes it: "check maven test: failed (exit 1, 2.1 s) — the first failing line".
function jharnessCheckLine(ev) {
  const secs = ((Number(ev.durationMs) || 0) / 1000).toFixed(1) + " s";
  const what = ev.outcome === "passed" ? "passed (" + secs + ")"
    : ev.outcome === "failed" ? "failed (" + (ev.timedOut ? "timed out" : "exit " + ev.exitCode) + ", " + secs + ")"
    : "could not run";
  const summary = String(ev.summary || "");
  return "check " + ev.check + ": " + what + (summary ? " \u2014 " + (summary.length > 300 ? summary.slice(0, 300) + "\u2026" : summary) : "");
}

// A step's line, as the terminal writes it. The reply streamed as text when the js line before its code was missing, so the
// line says that it ran.
function jharnessCodeStep(ev) {
  const n = Number(ev.lines) || 0;
  return "step " + ev.step + ": running " + n + (n === 1 ? " line" : " lines")
    + (ev.fence === "missing" ? " (the js line before " + (n === 1 ? "it" : "them") + " was missing)" : "");
}

// Old results that were replaced by notes (spec 248), in the terminal's words.
function jharnessLetGoLine(ev) {
  const n = (x) => Number(x).toLocaleString("en-US");
  return "let go of " + ev.results + " old result" + (ev.results === 1 ? "" : "s") + ": about " + n(ev.tokensBefore) + " → " + n(ev.tokensAfter) + " tokens";
}

// /reviewer on and off (spec 257).
function jharnessReviewerLine(ev) {
  return ev.on ? "reviewer on" : "reviewer's scores off for this session; " + (ev.checks ? "the rule checks still ask" : "no rule checks run either");
}

// The reminder for code that didn't run; a turn has up to two in a row.
function jharnessNudgeLine(ev) {
  return "that code didn't run (" + ev.reason + "); asking " + (ev.attempt > 1 ? "again " : "") + "for it in a js block";
}

// Spec 264: that a reply was ended early, as the TUI writes it; null for any other.
function jharnessEndedLine(ev) {
  return ev.endedAt === "block" ? "the reply was ended at its second code block" : ev.endedAt === "result" ? "the reply was ended at a result that it made up" : null;
}

// Spec 204 (D-233): the one-time line for a request priced past a price tier, as the TUI writes it; null for any other.
function jharnessTierNotice(ev) {
  if (!ev || ev.type !== "model.completed" || !(Number(ev.priceTier) > 0)) return null;
  const above = String(Math.trunc(Number(ev.priceTierAbove) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return "this request passed the " + above + "-token price tier; it costs the tier's price";
}

// Spec 204: the tier line the first time in a session (state.noticed records it), else null.
function jharnessTierOnce(state, ev) {
  const line = jharnessTierNotice(ev);
  if (!line || state.noticed) return null;
  state.noticed = true;
  return line;
}

// Spec 166: one language server's diagnostics after a step, as the TUI writes it: "lsp go: 1 error, 0 warnings in 1 file (0.4 s)".
function jharnessLspLine(ev) {
  const head = "lsp " + ev.server + ": ";
  const n = (k, w) => k + " " + w + (k === 1 ? "" : "s");
  if (ev.outcome === "starting") return head + "still starting; diagnostics come with a later step";
  if (ev.outcome === "stopped") return head + "stopped while checking";
  const errors = Number(ev.errors) || 0;
  const warnings = Number(ev.warnings) || 0;
  const files = n(Number(ev.files) || 0, "file");
  return head + (errors + warnings === 0 ? "no errors or warnings in " + files : n(errors, "error") + ", " + n(warnings, "warning") + " in " + files)
    + (ev.late ? " (earlier edits)" : "") + " (" + ((Number(ev.waitedMs) || 0) / 1000).toFixed(1) + " s)";
}

// Spec 180: an api.code event's line, as the TUI writes it: "code rename (go): 2 files, 3 edits \u2014 rename foo to bar".
function jharnessCodeLine(type, ev) {
  const n = (k, w) => k + " " + w + (k === 1 ? "" : "s");
  const server = String(ev.server || "");
  if (type === "code.applied") {
    return "code " + ev.op + " (" + server + "): " + n(Number(ev.files) || 0, "file") + ", " + n(Number(ev.edits) || 0, "edit") + " \u2014 " + ev.title
      + (Number(ev.unchanged) ? "; the old name is still in " + n(Number(ev.unchanged), "other file") : "");
  }
  if (type === "code.command") {
    return "code command " + ev.command + " (" + server + "): " + (ev.outcome === "ok" ? "ok, " + n(Number(ev.applyEdits) || 0, "edit")
      : "failed" + (ev.error ? ": " + ev.error : "")) + " (" + ((Number(ev.durationMs) || 0) / 1000).toFixed(1) + " s)";
  }
  return "code refused " + (server || "a server") + "'s " + (ev.via === "applyEdit" ? "applyEdit" : "edit") + ": " + ev.reason;
}

// Spec 131: the Agents panel's cards. How long an agent ran, or has run so far: "0s", "45s", "2m", "1h 5m".
function jharnessElapsed(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m";
  return Math.floor(m / 60) + "h" + (m % 60 ? " " + (m % 60) + "m" : "");
}

// Whether an agent is still at work: its card gets Stop, a live clock and its current step.
function jharnessAgentLive(a) {
  return a.status === "running" || a.status === "waiting";
}

// Running and waiting agents first, then the rest; newest first in each (the host lists them oldest first).
function jharnessAgentOrder(agents) {
  const newest = agents.slice().reverse();
  return newest.filter(jharnessAgentLive).concat(newest.filter(a => !jharnessAgentLive(a)));
}

// Spec 263: the menu's filter. A subagent is active (running, or waiting for an answer), done, or failed: all that ended otherwise.
function jharnessAgentGroup(a) {
  return jharnessAgentLive(a) ? "active" : a.status === "done" ? "done" : "failed";
}

// Spec 263: the filter's buttons and what shows of the subagents. A button shows when it has any, and the chosen one also with
// none, so that the list doesn't jump back to all when the last one of a group ends. The buttons come with the 4th subagent, the
// search field, which looks in name, task and model, with the 10th. One that waits for an answer always shows. `none` says that
// nothing is in the chosen group, or was found.
function jharnessAgentFilter(agents, chosen, search) {
  const row = agents.length >= 4, find = agents.length >= 10, words = find ? String(search || "").trim().toLowerCase() : "";
  const groups = [["all", "All"], ["active", "Active"], ["done", "Done"], ["failed", "Failed"]];
  const choice = row && groups.some(g => g[0] === chosen) ? chosen : "all";
  const inGroup = agents.filter(a => choice === "all" || jharnessAgentGroup(a) === choice);
  const found = inGroup.filter(a => !words || [jharnessAgentLabel(a), a.task, a.model, a.modelId].some(t => String(t || "").toLowerCase().includes(words)));
  return {
    row, find,
    buttons: groups.map(([id, label]) => {
      const n = id === "all" ? agents.length : agents.filter(a => jharnessAgentGroup(a) === id).length;
      return { id, text: label + " " + n, on: id === choice, shown: n > 0 || id === choice };
    }),
    agents: agents.filter(a => found.includes(a) || a.status === "waiting"),
    none: found.length || !agents.length ? "" : inGroup.length ? "No subagent found" : "No " + choice + " subagents",
  };
}

// Spec 263: seconds as the terminal's rows write them: "4s", "1m 05s", "1h 01m".
function jharnessSeconds(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000)), two = n => String(n).padStart(2, "0");
  return s < 60 ? s + "s" : s < 3600 ? Math.floor(s / 60) + "m " + two(s % 60) + "s" : Math.floor(s / 3600) + "h " + two(Math.floor(s / 60) % 60) + "m";
}

// Spec 263: the row that says what the main agent waits for, in the terminal's words: `text`, which the page cuts to its width,
// `next`, what to do when main won't go on by itself, and the subagent that Show shows, when it is one. `later` is how many
// milliseconds went by since the host said it.
function jharnessWaitsRow(w, later) {
  if (!w || !Array.isArray(w.agents) || !w.agents.length) return null;
  const waits = w.how === "waits", one = w.agents.length === 1, a = w.agents[0], n = w.agents.length + " subagents";
  const time = x => jharnessSeconds((Number(x.ms) || 0) + (Number(later) || 0));
  const next = waits ? "" : w.how === "user" ? (one ? "its reply shows here" : "their replies show here") : "write to main to go on";
  if (!one) {
    const list = w.agents.map(x => x.label + " (" + time(x) + (x.held ? ", waits for you" : "") + ")").join(" · ");
    return { text: (waits ? "main waits for " + n : n + " are still working") + ": " + list, next, show: "" };
  }
  const text = waits ? ["main waits for " + a.label, time(a)].concat(a.held ? ["it waits for you"] : [a.steps ? "step " + a.steps : "", a.task])
    : [a.label + (a.held ? " waits for you" : " is still working"), time(a)];
  return { text: text.filter(Boolean).join(" · "), next, show: a.name };
}

// Spec 269: what subagents go by that have just ended, by the terminal's rule: a custom agent's name, or sub-N where it has none, or where another one that works
// or ended with it has the same.
function jharnessFinishedLabels(names, working, tagNames) {
  const all = [...new Set([...working, ...names])].map(n => tagNames.get(n));
  return names.map(n => { const own = tagNames.get(n); return own && all.filter(x => x === own).length === 1 ? own : n; });
}

// Spec 269: whose replies the main agent got and how each ended, in the terminal's words without its key and its command: parts of a line, `bad` for one that
// failed. `auto`: the turn started by itself, and not with the user's message.
function jharnessFinishedLine(all, auto) {
  const failures = { error: "failed", max_steps: "out of steps", no_action: "no result" }, failed = a => Object.hasOwn(failures, a.status), most = 4;
  const named = all.length > most ? all.filter(failed).concat(all.filter(a => !failed(a))).slice(0, most) : all;
  const parts = named.map(a => {
    const how = failed(a) ? failures[a.status] : a.status.replace(/_/g, " ");
    return { text: a.label + (how && " (" + how + (a.steps > 0 ? ", " + a.steps + " step" + (a.steps === 1 ? "" : "s") : "") + ")"), bad: failed(a) };
  });
  if (all.length > most) parts.push({ text: all.length - most + " more", bad: false });
  const replies = all.length === 1 ? "its reply" : "their replies";
  return parts.flatMap((p, i) => i === 0 ? [p] : [{ text: i === parts.length - 1 ? " and " : ", ", bad: false }, p])
    .concat({ text: " finished; the main agent " + (auto ? "goes on with " + replies : "reads " + replies + " with your message"), bad: false });
}

// Spec 263: what the header says of the main agent: it works, it is idle, or it waits for subagents and goes on by itself.
function jharnessMainState(busy, queued, w) {
  if (busy) return "working" + (queued ? ", " + queued + " queued" : "");
  const n = w && w.how === "waits" && Array.isArray(w.agents) ? w.agents.length : 0;
  return n ? "waiting for " + n + " subagent" + (n === 1 ? "" : "s") : "idle";
}

// Spec 140: the model a subagent runs, resolved at its start, named as the header names main's: the profile, and
// "profile (model-id)" when they differ. The card shows the label (cut to 24 characters), the tooltip the whole name.
// Logs from before spec 140 have no model id; their "session" (a replay's shared provider) names nothing.
function jharnessModelName(model, modelId) {
  const p = typeof model === "string" && model !== "session" ? model : "";
  const id = typeof modelId === "string" ? modelId : "";
  const name = p || id;
  const title = !p ? id : !id || p === id ? p : p + " (" + id + ")";
  return { label: name.length > 24 ? name.slice(0, 23) + "…" : name, title };
}

// What a card shows, as plain strings: the page sets them with textContent. The pill has an icon as well as a color.
function jharnessAgentCard(a) {
  const pills = {
    running: ["running", "●", "running"], waiting: ["waiting", "?", "waiting"], done: ["done", "✓", "done"],
    stopped: ["stopped", "■", "stopped"], interrupted: ["stopped", "■", "interrupted"],
    error: ["failed", "✕", "failed"], max_steps: ["failed", "✕", "out of steps"],
    no_action: ["failed", "✕", "no result"],
  };
  const p = pills[a.status] || ["stopped", "■", String(a.status || "").replace(/_/g, " ")];
  const live = jharnessAgentLive(a);
  const steps = Number(a.steps) || 0;
  const meta = [];
  if (a.customAgent && a.customAgent !== "default") meta.push(a.customAgent);
  meta.push(steps + " step" + (steps === 1 ? "" : "s"));
  // Spec 148: a finished agent stays open for follow-ups until closed; a closed one stays listed, marked closed.
  if (!live && a.open === false) meta.push("closed");
  return {
    name: String(a.name || ""),
    pill: { cls: p[0], icon: p[1], label: p[2] },
    meta,
    model: jharnessModelName(a.model, a.modelId),
    elapsed: jharnessElapsed(a.durationMs),
    live,
    task: String(a.task || ""),
    now: live && a.current ? (a.status === "waiting" ? "Asks: " : "Now: ") + a.current : "",
    reply: !live && a.reply ? a.reply : "",
    closable: !live && a.open === true && !a.talkedTo,
  };
}

// Spec 139: a todo list as the terminal shows it: a header with how many are done, then one row per item with its mark
// (done ✓, in progress ▸, pending ☐) and a class for the theme's role. Plain strings: the page sets them with textContent.
function jharnessTodoRows(items) {
  const marks = { done: ["✓", "done"], in_progress: ["▸", "doing"] };
  const rows = (Array.isArray(items) ? items : []).map(i => {
    const m = marks[i && i.status] || ["☐", "pending"];
    return { mark: m[0], cls: m[1], text: String(i && i.text != null ? i.text : "") };
  });
  return { header: "todos (" + rows.filter(r => r.cls === "done").length + "/" + rows.length + " done)", rows };
}

// Spec 174: the Todos panel's lists: main's, then each running or waiting subagent's, and any other with items (the host
// sends only non-empty lists), named as the terminal names them, "tester (sub-1)". Each has a title with its done count,
// "tester (sub-1) · 2/5", or "no todo items". `only` is the View's Agent filter: one agent's list, or every one for "".
function jharnessTodoGroups(agents, todos, only) {
  const lists = todos && typeof todos === "object" ? todos : {};
  const items = name => Object.prototype.hasOwnProperty.call(lists, name) && Array.isArray(lists[name]) ? lists[name] : [];
  const who = [{ name: "main", label: "main" }].concat((Array.isArray(agents) ? agents : [])
    .filter(a => a && typeof a.name === "string" && a.name !== "main" && (jharnessAgentLive(a) || items(a.name).length || a.name === only))
    .map(a => ({ name: a.name, label: jharnessAgentLabel(a) })));
  return who.filter(w => !only || w.name === only).map(w => {
    const t = jharnessTodoRows(items(w.name));
    const done = t.rows.filter(r => r.cls === "done").length;
    return { agent: w.name, label: w.label, title: w.label + " · " + (t.rows.length ? done + "/" + t.rows.length : "no todo items"), rows: t.rows };
  });
}

// Spec 142: the menu's Font, Size and Line spacing. Each choice names one of a few fixed values, set as the page's custom
// properties; a stored or picked name that isn't one of them gets the default, which is the page's look before the choice.
// Fonts are system stacks (nothing is downloaded); code keeps its own monospace stack and follows the size and spacing.
// Spec 174: and the text width, the most the conversation and the message box take: Narrow 760 px, Normal 980 px (as
// before), Wide 1280 px, Full the whole space beside the menu ("none"). Sizes in px, so a larger text gets fewer characters.
function jharnessTextStyle(font, size, spacing, width) {
  const fonts = {
    system: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    helvetica: '"Helvetica Neue", Helvetica, Arial, sans-serif',
    georgia: 'Georgia, "Times New Roman", serif',
    verdana: 'Verdana, Geneva, "DejaVu Sans", sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", monospace',
  };
  const sizes = { small: "13px", medium: "15px", large: "17px", larger: "19px", largest: "21px" };
  const spacings = { compact: ["1.3", "1.3"], normal: ["1.5", "1.45"], relaxed: ["1.75", "1.6"] };
  const widths = { narrow: "760px", normal: "980px", wide: "1280px", full: "none" };
  const pick = (table, key, fallback) => typeof key === "string" && Object.prototype.hasOwnProperty.call(table, key) ? key : fallback;
  const f = pick(fonts, font, "system");
  const z = pick(sizes, size, "medium");
  const l = pick(spacings, spacing, "normal");
  const w = pick(widths, width, "normal");
  return { font: f, size: z, spacing: l, width: w,
    vars: { "--font": fonts[f], "--size": sizes[z], "--lh": spacings[l][0], "--lh-code": spacings[l][1], "--text-width": widths[w] } };
}

// Spec 145: the dictation key. A key event's combination as text, modifiers first in a fixed order: "Ctrl+Shift+Space",
// "Alt+Space", "Cmd+D". The key comes from the event's code, so it doesn't change with the keyboard layout or with Option
// on a Mac. Null while only modifiers are down.
function jharnessKeyCombo(e) {
  const code = String(e && e.code || "");
  if (!code || /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/.test(code) || code === "Fn" || code === "CapsLock") return null;
  const names = { Escape: "Esc", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right" };
  const key = names[code] || code.replace(/^Key([A-Z])$/, "$1").replace(/^Digit([0-9])$/, "$1");
  const mods = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Cmd");
  return mods.concat([key]).join("+");
}

// Spec 145: why a combination can't be the dictation key, or "" when it can. Refused on every platform alike: a key without
// Ctrl, Alt or Cmd (typing), Esc (it cancels dictation), Enter with any modifier (Ctrl/Cmd+Enter send), the message box's
// moving and deleting keys, Ctrl or Cmd with any letter or digit (editing, the browser's own keys, and on macOS the Emacs
// line-editing keys Ctrl+A, E, K and the rest in every text field), and other combinations browsers and systems keep.
function jharnessKeyCheck(combo) {
  const parts = String(combo || "").split("+");
  const key = parts.pop();
  if (!key) return "Press a key with Ctrl, Alt or Cmd.";
  const ctrl = parts.includes("Ctrl"), alt = parts.includes("Alt"), cmd = parts.includes("Cmd");
  if (!ctrl && !alt && !cmd) return "Add Ctrl, Alt or Cmd: a key on its own (or with Shift) is typing.";
  if (key === "Esc") return "Esc cancels dictation.";
  if (/^(Enter|NumpadEnter|Up|Down|Left|Right|Home|End|PageUp|PageDown|Backspace|Delete|Tab|Insert)$/.test(key)) {
    return key === "Enter" || key === "NumpadEnter" ? "Ctrl+Enter and Cmd+Enter send the message." : key === "Tab" ? "Tab moves between controls, and the browser keeps Ctrl+Tab and Alt+Tab."
      : "That key edits or moves in the message box.";
  }
  if ((ctrl || cmd) && /^[ACVXZY]$/.test(key)) return "That combination edits the message box (select all, copy, paste, cut, undo, redo).";
  if (ctrl && !alt && !cmd && /^[A-Z]$/.test(key)) return "Ctrl with a letter edits text on macOS (Ctrl+A, E, K, …) or is the browser's own.";
  if ((ctrl || cmd) && !alt && /^([BDEFGHIJKLMNOPQRSTUW0-9]|Equal|Minus|Comma|Period|Slash|BracketLeft|BracketRight)$/.test(key)) {
    return "The browser keeps " + (cmd ? "Cmd" : "Ctrl") + "+" + key + " for itself.";
  }
  if (/^F(4|5|11|12)$/.test(key) && (alt || ctrl || cmd || key !== "F4")) return "The browser or the system keeps that key.";
  if (cmd && key === "Space" && parts.length === 1) return "Cmd+Space opens Spotlight.";
  if (ctrl && !alt && !cmd && parts.length === 1 && key === "Space") return "Ctrl+Space switches the input source on many systems.";
  if (alt && key === "Tab") return "Alt+Tab switches windows.";
  if (ctrl && alt && (key === "Delete" || key === "T")) return "The system keeps that combination.";
  return "";
}

// Spec 145: the default dictation key. Ctrl+Shift+Space, but Alt+Space on Linux, where Ctrl+Shift+Space often switches the
// input method.
function jharnessDefaultDictationKey(platform) {
  return /Linux/.test(String(platform || "")) && !/Android/.test(String(platform || "")) ? "Alt+Space" : "Ctrl+Shift+Space";
}

// Spec 145: the message box's text with the dictated text at the cursor (or over the selection), a space either side where
// the neighbouring text has none, and where the cursor goes after it.
function jharnessInsertDictated(value, start, end, text) {
  const v = String(value || "");
  const s = Math.max(0, Math.min(v.length, Number(start) || 0));
  const e = Math.max(s, Math.min(v.length, end == null ? s : Number(end) || 0));
  const before = v.slice(0, s), after = v.slice(e);
  const t = String(text || "").trim();
  if (!t) return { value: v, caret: e };
  const head = before + (before && !/\s$/.test(before) ? " " : "") + t;
  return { value: head + (after && !/^\s/.test(after) ? " " : "") + after, caret: head.length };
}

// Spec 145: the elapsed time on the microphone button and in the strip: "0:04", "1:30", "5:00".
function jharnessClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

// Spec 146: what the Settings panel's reset buttons clear. "prefs" is the panel's own settings (theme, font, size, line
// spacing, and since spec 174 the dictation key), the menu's open sections (spec 174) and the filter of its subagents
// (spec 263), and the line that says which link this is (spec 261): the localStorage keys to remove
// and the value each select goes back to (the theme's "" is "terminal's"; the rest are jharnessTextStyle's defaults; the
// dictation key's default is the platform's, and no section is open). "widths" is the menu's and the plugins pane's widths
// (spec 130). Nothing else is touched: the menu's filters, whether the menu is shown and whether the plugins pane is are
// used while working, not set once. A new stored setting in the panel adds its key and default here.
function jharnessResetKeys(what) {
  if (what === "widths") return { remove: ["jharness.menuWidth", "jharness.pluginsWidth"], values: {} };
  if (what !== "prefs") return { remove: [], values: {} };
  return { remove: ["jharness.theme", "jharness.font", "jharness.size", "jharness.spacing", "jharness.width", "jharness.dictationKey", "jharness.sections", "jharness.agents",
    "jharness.line.control", "jharness.line.watch"],
    values: { theme: "", font: "system", size: "medium", spacing: "normal", width: "normal" } };
}

// Spec 261: the line that says which link this is, the short label of it that stays in the header, and the key under which this
// browser remembers that the line was closed, for each link by itself.
function jharnessLinkLine(control) {
  const text = control ? "Control link: this page can message the agent and answer its questions. Share the watch link instead."
    : "Read-only: this page shows the session and can't change it.";
  return { key: "jharness.line." + (control ? "control" : "watch"), label: text.slice(0, text.indexOf(":")), text };
}

// Spec 174: the sections of the menu and the plugins pane not in their default state, as stored in jharness.sections: a
// JSON list of names ("view", "session", "agents", "todos", "commands", "processes", "plugin:NAME" and "todo:AGENT" when
// open; "-todo:main" when main's todo list, open by default, is closed). Anything else, a name over 80 characters or a
// repeat is dropped, and at most 64 are kept; nothing stored, or text that isn't such a list, means all at their defaults.
function jharnessSections(stored) {
  let list;
  try { list = JSON.parse(typeof stored === "string" ? stored : "[]"); } catch (e) { return []; }
  if (!Array.isArray(list)) return [];
  const known = /^(view|session|agents|todos|commands|processes|plugin:[^\u0000-\u001f\u007f]{1,73}|-?todo:[^\u0000-\u001f\u007f]{1,74})$/;
  const out = [];
  for (const n of list) {
    if (typeof n === "string" && n.length <= 80 && known.test(n) && !out.includes(n)) out.push(n);
    if (out.length === 64) break;
  }
  return out;
}

// Spec 137: the header's place: the workspace with its branch, "/src/shop (main)", then trusted and offline. The branch is
// cut to 32 characters, and controls and bidi marks become "?" (it is a cloned repository's text).
function jharnessWhere(w) {
  let b = typeof w.branch === "string" ? jharnessPlain(w.branch) : "";
  if (b.length > 32) b = b.slice(0, 31) + "…";
  return [(w.workspace || "") + (b ? " (" + b + ")" : ""), w.trusted ? "trusted" : "not trusted", w.offline ? "offline" : ""]
    .filter(Boolean).join(" · ");
}

// Spec 261: a path's forms from the whole to the shortest, for a narrow window: names go from its beginning, as the folder's own
// name says most, "…/portal/frontend"; of a very long name the end stays.
function jharnessPathForms(path) {
  const names = path.split("/").filter(Boolean), forms = [path];
  for (let i = 1; i < names.length; i++) forms.push("…/" + names.slice(i).join("/"));
  const name = Array.from(names.length ? names[names.length - 1] : "");
  for (const n of [40, 24, 12]) if (name.length > n) forms.push("…" + name.slice(-n).join(""));
  return forms;
}

// Spec 169: whether an event is new to this page. A stream that fell behind is cut by the server, and the browser's
// reconnect gets the whole backlog again; events already shown are skipped by their id.
function jharnessFresh(seen, ev) {
  if (!ev || typeof ev.id !== "string" || !ev.id) return true;
  if (seen.has(ev.id)) return false;
  seen.add(ev.id);
  return true;
}

// Spec 167 (D-203): the step line for one of /hook-from-rule's events, as text and its class ("", "ask" or "bad").
function jharnessHookStep(ev) {
  const cut = (s, n) => { s = String(s == null ? "" : s); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
  switch (ev.type) {
    case "hook.proposed":
      return ev.hookable && ev.name
        ? {text: "hook " + ev.name + " drafted for: " + cut(ev.rule, 200) + " (" + ev.cases + (ev.cases === 1 ? " case, " : " cases, ") + ev.path + ")", cls: ""}
        : {text: "no hook for: " + cut(ev.rule, 200) + (ev.reason ? " — " + cut(ev.reason, 200) : ""), cls: ev.hookable ? "bad" : "ask"};
    case "hook.tested":
      return {text: "hook " + ev.name + " tested: " + ev.passed + " of " + (ev.passed + ev.failed) + " cases passed" + (ev.error ? " — " + cut(ev.error, 200) : ""),
        cls: ev.failed === 0 && !ev.error ? "" : "bad"};
    case "hook.saved":
      return {text: "hook " + ev.name + " saved to " + ev.path + "; it loads at the next start", cls: ""};
    default:
      return {text: "hook not saved (" + ev.by + "): " + cut(ev.reason, 200), cls: ev.by === "user" || ev.by === "model" ? "ask" : "bad"};
  }
}

// Spec 130: a pane's width in pixels: the wanted width (a number or the stored text), or the fallback when there's none,
// kept between min and max; a window too narrow for both gets min.
function jharnessPaneWidth(wanted, fallback, min, max) {
  let w = typeof wanted === "number" ? wanted : parseFloat(wanted);
  if (!isFinite(w)) w = fallback;
  return Math.round(Math.max(min, Math.min(max, w)));
}

// Spec 263: how long each agent has run: the host's last word, and for one that runs the time since. Once the session is lost it
// stands still, as nobody knows any more; the next word lets it go on.
function jharnessClocks(now) {
  const times = new Map();
  let end = null;
  return {
    took(agents) { end = null; times.clear(); for (const a of agents) times.set(a.name, { ms: Number(a.durationMs) || 0, at: now() }); },
    lost() { if (end === null) end = now(); },
    ms(name, live) { const t = times.get(name); return t ? t.ms + (live ? (end === null ? now() : end) - t.at : 0) : 0; },
  };
}

// Spec 263: one poll's answer: `good` gets the state, and `lost` hears that none came, but not when the page itself ended the poll.
function jharnessState(answer, signal, good, lost) {
  return answer.then(r => (r.ok ? r.json() : null)).catch(() => null).then(st => { if (st) good(st); else if (!signal.aborted) lost(); });
}

// The control link's state polls (spec 128). A navigation may cut off a poll before pagehide (WebKit on macOS cancels its
// fetches when the navigation starts), so beforeunload ends the poll in flight and resumes a second later: a page that
// really goes never resumes, and one that stays (a cancelled navigation, a download) polls again. pagehide stops them;
// a page restored from the back-forward cache polls again.
function jharnessPolls(fetchState, controller, later) {
  let ctl = controller();
  let resume = null;
  const p = {
    refresh() { if (!ctl.signal.aborted) fetchState(ctl.signal); },
    leaving() {
      ctl.abort();
      if (resume) resume();
      resume = later(1000, () => { resume = null; ctl = controller(); p.refresh(); });
    },
    gone() {
      if (resume) { resume(); resume = null; }
      ctl.abort();
    },
    restored() { ctl = controller(); p.refresh(); },
  };
  return p;
}

// Spec 268: whether a file is program code, or a setting of JHarness's (spec 270). There the letters of every script stand in the order of the text, as right-to-left
// ones could reorder code. In all other files they read as they are written.
function jharnessCode(path) {
  return /(^|\/)\.jharness\/.*\.json$/i.test(path) || /\.([cm]?[jt]sx?|java|kts?|scala|groovy|gradle|clj[cs]?|pyi?|rb|php|p[lm]|lua|r|jl|go|rs|c|h|cc|cpp|cxx|hh|hpp|hxx|mm?|cs|fsx?|vb|swift|dart|zig|nim|d|exs?|[eh]rl|hs|mli?|elm|sh|bash|zsh|fish|ps1|bat|cmd|sql|graphql|proto|vue|svelte|astro|s?css|less|asm|s|wat|sol|tf|hcl|cmake|mk|vim|el|lisp|scm|rkt)$/i.test(path)
    || /(^|\/)(makefile|dockerfile|containerfile|jenkinsfile|rakefile|gemfile|justfile|vagrantfile|gradlew|mvnw|cmakelists\.txt)$/i.test(path);
}

// Each line of a diff with its class, by where it stands and not by how it looks, as kinds() in src/host/diffs.ts says it, and whether it is code.
function jharnessDiffLines(text) {
  let code = true;
  return jharnessDiffKinds(text).map(({ line, cls, file }) => {
    if (file && !line.endsWith(" /dev/null")) code = jharnessCode(line.slice(6));
    return { line, cls, code };
  });
}

function jharnessDiffKinds(text) {
  let old = 0, fresh = 0;
  return String(text).split("\n").map(line => {
    const head = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line), sign = line[0];
    if (head) { old = Number(head[1] === undefined ? 1 : head[1]); fresh = Number(head[2] === undefined ? 1 : head[2]); return { line, cls: "hunk" }; }
    const fold = /^\[… ([\d,]+) blank lines (added|removed|unchanged) …\]$/.exec(line), many = fold ? Number(fold[1].replace(/,/g, "")) : 1;
    const kind = fold ? fold[2] : sign === "+" ? "added" : sign === "-" ? "removed" : sign === " " ? "unchanged" : "";
    if (old <= 0 && fresh <= 0 && /^(---|\+\+\+) /.test(line)) return { line, cls: "", file: true };
    if (kind) {
      if (kind !== "added") old -= many;
      if (kind !== "removed") fresh -= many;
      return { line, cls: kind === "added" ? "add" : kind === "removed" ? "del" : "" };
    }
    if (/^\[\d+ more diff lines\]$/.test(line)) old = fresh = 0;
    else if (sign === "[") old = fresh = Infinity;
    return { line, cls: "" };
  });
}

// Spec 128: the plugins pane's data, kept from events. plugins maps a name to {line, badge, rows, actions, status, error};
// returns true when the pane must be drawn again. Only plugins.* events change it.
function jharnessPluginApply(plugins, ev) {
  const agent = String(ev.agent || "");
  const name = ev.plugin || (agent.startsWith("plugin-") ? agent.slice(7) : "");
  const fresh = () => ({ line: "", badge: "", rows: [], actions: [], calls: [], status: "on", asking: "", error: "", description: "" });
  switch (ev.type) {
    case "plugins.loaded":
      for (const p of ev.plugins || []) {
        if (!plugins[p.name]) plugins[p.name] = Object.assign(fresh(), { description: String(p.description || "") });
      }
      return true;
    case "plugins.unloaded":
      // Spec 175: /plugins reload stopped it; a restarted one comes back with plugins.reloaded and its init's display.
      if (!plugins[name]) return false;
      delete plugins[name];
      return true;
    case "plugins.reloaded":
      for (const p of ev.plugins || []) {
        if (!plugins[p.name]) plugins[p.name] = Object.assign(fresh(), { description: String(p.description || "") });
      }
      return true;
    case "plugins.display": {
      const p = plugins[name] || (plugins[name] = fresh());
      p.line = String(ev.line || "");
      p.badge = String(ev.badge || "");
      p.rows = Array.isArray(ev.rows) ? ev.rows : [];
      p.actions = Array.isArray(ev.actions) ? ev.actions : [];
      return true;
    }
    case "plugins.failed":
      if (!plugins[name]) return false;
      plugins[name].error = String(ev.error || ev.reason || "");
      return true;
    case "plugins.toggled":
      if (!plugins[name]) return false;
      plugins[name].status = ev.on ? "on" : ev.by === "host" ? "failed" : "off";
      if (ev.on) plugins[name].error = "";
      return true;
    case "api.call":
      // Its last 5 api calls.
      if (!plugins[name] || !agent.startsWith("plugin-")) return false;
      plugins[name].calls = plugins[name].calls.concat([{ api: String(ev.api || ""), summary: String(ev.summary || ""), status: String(ev.status || "") }]).slice(-5);
      return true;
    case "subagent.waiting":
      if (!plugins[name] || !agent.startsWith("plugin-")) return false;
      plugins[name].asking = String(ev.api || "") + ": " + String(ev.summary || "");
      return true;
    case "subagent.wait_ended":
      if (!plugins[name] || !agent.startsWith("plugin-")) return false;
      plugins[name].asking = "";
      return true;
    default:
      return false;
  }
}

// Spec 179 (D-215): whether the plugins pane exists: with a plugin, or on the control link while plugins may load, so
// Reload plugins can load the first one; never on the watch link with none, nor with plugins off (--no-plugins).
function jharnessPluginsShown(count, control, pluginsOn) {
  return count > 0 || (control && pluginsOn === true);
}

// Spec 128: a row's tone as its class; anything else is "normal". The page never takes markup or styles from a plugin.
function jharnessPluginTone(tone) {
  return ["normal", "dim", "accent", "ok", "warn", "error"].includes(tone) ? "tone-" + tone : "tone-normal";
}

// Spec 133: whether the view follows the newest content after a scroll. `moved` is how far the page went down since its last known
// place, which the page notes at each scroll of its own; `gap` is how far its end lies below the window's; `up` is what is known of
// the reader's way up: "no", "asked" for a sign that no move has followed yet, or "went" once the page was seen higher; and `pulled`
// says that the page was pulled beyond its end and is on its way back.
// - Less than a pixel is no move: the late event of a scroll of the page's own, or a step that counts with the next ones.
// - Down to the end follows again: after a sign downwards from 40 px on, as a line may have come meanwhile; after a way up at the
//   end only; and never between a sign upwards and its move, as lines that come above take the page down too.
// - Up stops. Only right at the end it changes nothing: that is where the browser puts a page that got shorter.
function jharnessFollowing(following, moved, gap, up, pulled) {
  if (Math.abs(moved) < 1) return following;
  if (moved > 0) return following || (up !== "asked" && gap <= (up === "went" ? 2 : 40));
  return following && (gap < 1 || pulled);
}

(function () {
  // The token the server put in this script's address: the one in the page's address, or, for a paired browser (spec 100),
  // the control token, as its address has none.
  const token = new URL(document.getElementById("js").src).searchParams.get("t") || "";
  // Spec 186 (D-222): the token leaves the address bar once the page has it, so it isn't in the history, a copied address
  // or over a shoulder. This tab keeps it in sessionStorage; a reload gets reopen.js, which opens the page with it again.
  // A paired browser's address has none, and its cookie still opens the page.
  (function dropTokenFromAddress() {
    const here = new URL(location.href);
    const fromAddress = here.searchParams.get("t");
    if (!fromAddress) return;
    try {
      sessionStorage.setItem("jharness.t:" + here.pathname, fromAddress);
    } catch (e) {
      // No storage (a private window that refuses it): a reload then needs the link again.
    }
    here.searchParams.delete("t");
    history.replaceState(history.state, "", here.pathname + here.search + here.hash);
  })();
  const log = document.getElementById("log");
  const where = document.getElementById("where");
  const statusLine = document.getElementById("statusLine");
  const status = document.getElementById("status");
  const agentSel = document.getElementById("agent");
  const showThinking = document.getElementById("thinking");
  const eventsSel = document.getElementById("events");
  const agents = new Map(); // subagent -> its custom agent, from subagent.started
  const tagNames = new Map(); // subagent -> the name its lines are tagged with, as in the terminal
  const working = new Set(); // the subagents whose turn isn't over
  let autoTurn = false; // whether the main agent's turn started by itself
  let turnBox = null;
  let turnNo = -1;
  const replies = new Map(); // agent -> element streaming its reply

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }

  function cut(s, n) {
    s = String(s == null ? "" : s);
    return s.length > n ? s.slice(0, n) + "…" : s;
  }

  // Spec 123 (release test F-10): "1 line", "2 lines".
  function count(n, noun) {
    return n + " " + noun + (n === 1 ? "" : "s");
  }

  function box(ev) {
    if (!turnBox || ev.turn !== turnNo) {
      turnNo = ev.turn;
      turnBox = el("section", "turn");
      turnBox.dataset.turn = ev.turn;
      log.appendChild(turnBox);
    }
    return turnBox;
  }

  // Spec 176: a node shows at the event's host-stamped level; an event line (raw) only at "all".
  function add(ev, node, level) {
    node.dataset.agent = ev.agent || "main";
    node.dataset.level = level || ev.level || "all";
    filterOne(node);
    box(ev).appendChild(node);
    if (!node.classList.contains("hidden")) arrived();
    return node;
  }

  function who(ev, node) {
    // Spec 176: a custom agent's subagent by that name, [jack], as the terminal tags it (spec 152).
    if (ev.agent && ev.agent !== "main") node.prepend(el("span", "who", "[" + (tagNames.get(ev.agent) || ev.agent) + "]"));
    return node;
  }

  function step(ev, text, cls, level) {
    return add(ev, who(ev, el("div", "step" + (cls ? " " + cls : ""), "▸ " + text)), level);
  }

  // Spec 262: the lookups of each agent's call that isn't over, as one line that opens to them.
  const lookups = new Map();
  function lookup(ev) {
    const key = ev.agent + " " + ev.lookup;
    let l = lookups.get(key);
    if (!l) {
      l = { what: ev.lookup, checks: 0, ms: 0, failed: 0, command: "", node: el("details", "lookups"), text: el("span") };
      const summary = el("summary", "step");
      summary.appendChild(l.text);
      l.node.appendChild(who(ev, summary));
      lookups.set(key, l);
    }
    if (ev.type === "process.started") { l.command = jharnessLookupCommand(ev.executable, ev.args); return; }
    const bad = jharnessProgramFailed(ev);
    l.checks++;
    l.ms += ev.durationMs;
    if (bad) l.failed++;
    l.text.textContent = jharnessLookupsLine(l);
    l.node.appendChild(el("div", "step" + (bad ? " bad" : ""), cut(l.command || ev.executable, 300) + " exited " + ev.exitCode + " in " + ev.durationMs + " ms"
      + (ev.timedOut ? " (timed out)" : "")));
    if (l.checks === 1) add(ev, l.node, "details");
  }

  // Spec 139: one row per item, its text wrapping under itself rather than under the mark.
  function todoRow(r, tag, text) {
    const row = el(tag, "todo " + r.cls);
    row.appendChild(el("span", "todo-mark", r.mark));
    row.appendChild(el("span", "todo-text", text));
    return row;
  }

  // Spec 139: todo.updated as the terminal shows it: a step header, "▸ todos (1/3 done)", then the list.
  function todoList(ev) {
    const t = jharnessTodoRows(ev.items);
    const node = el("div", "step todos");
    node.appendChild(who(ev, el("div", "todo-head", "▸ " + t.header)));
    const list = el("ul", "todo-rows");
    t.rows.forEach(r => list.appendChild(todoRow(r, "li", r.text)));
    node.appendChild(list);
    return add(ev, node);
  }

  // In a question code is marked as such.
  function diff(text, asked) {
    const pre = el("pre");
    for (const { line, cls, code } of jharnessDiffLines(text)) pre.appendChild(el("span", (cls + (asked && code ? " code" : "")).trim(), line + "\n"));
    return pre;
  }

  // A reply: the agent's tag, then a body that streamed chunks fill and model.completed replaces. The body shows the
  // text as Markdown (spec 052), redrawn at most once a frame while chunks arrive.
  function reply(ev) {
    let body = replies.get(ev.agent);
    if (!body) {
      const r = el("div", "reply");
      body = el("div", "md");
      body.raw = "";
      r.appendChild(body);
      add(ev, who(ev, r));
      replies.set(ev.agent, body);
    }
    return body;
  }

  function setReply(body, text) {
    body.raw = text;
    if (body.pending) return;
    body.pending = true;
    requestAnimationFrame(() => {
      body.pending = false;
      JHarnessMarkdown.render(body, body.raw);
    });
    arrived();
  }

  // Spec 176: the Agent select lists main, each subagent and all, as /follow does; a pick of an agent not seen yet stays.
  function noteAgent(ev) {
    const a = ev.agent;
    if (!a || !/^sub-\d+$/.test(a)) return;
    const custom = ev.type === "subagent.started" ? ev.customAgent : undefined;
    if (agents.has(a) && custom === undefined) return;
    agents.set(a, custom !== undefined ? custom : agents.get(a));
    // The terminal's tag for it (spec 152): its custom agent's name, cut to 20 characters.
    if (typeof custom === "string" && custom && custom !== "default" && custom !== "main" && custom !== "all" && !/^sub-\d+$/.test(custom)) {
      tagNames.set(a, custom.length > 20 ? custom.slice(0, 19) + "…" : custom);
    }
    const picked = agentSel.value;
    agentSel.replaceChildren(...jharnessAgentChoices([...agents].map(([name, customAgent]) => ({ name, customAgent }))).map(c => {
      const o = el("option", null, c.label);
      o.value = c.value;
      return o;
    }));
    agentSel.value = picked;
  }

  // Spec 141: "main" shows the main agent's own lines, plus a subagent's start line and what the user must act on (its
  // questions), as the terminal's main view does.
  function onMain(node) {
    node.dataset.onMain = "1";
    const was = node.classList.contains("hidden");
    filterOne(node);
    if (was && !node.classList.contains("hidden")) arrived();
    return node;
  }

  function filterOne(node) {
    const a = agentSel.value;
    const hide = (a && node.dataset.agent !== a && !(a === "main" && node.dataset.onMain)) || !jharnessShows(eventsSel.value, node.dataset.level)
      || (node.classList.contains("think") && !showThinking.checked);
    node.classList.toggle("hidden", hide);
  }

  function filterAll() {
    log.querySelectorAll("[data-agent]").forEach(filterOne);
  }
  agentSel.addEventListener("change", filterAll);
  showThinking.addEventListener("change", filterAll);

  // Spec 133: the view follows the conversation as the terminal does. While the reader is at the bottom, any change in the
  // page's height (a streamed reply's Markdown, a diff, thinking, the message box) keeps the newest content in view: one
  // ResizeObserver notices it after layout and scrolls before the frame is painted, instantly and at most once a frame.
  // Scrolling up (wheel, touch, keys, the scroll bar) stops following; "Jump to latest", End, or scrolling back to the
  // bottom resumes it.
  const pageEl = document.scrollingElement || document.documentElement;
  const jump = document.getElementById("jump");
  let following = true;
  let lastY = window.scrollY; // the page's last known place
  let up = "no"; // the reader's way up: "no", "asked" by a sign, or "went" once the page was seen higher
  let pulled = false; // whether the page was pulled beyond its end, as Safari allows, and hasn't come to rest there
  let tall = window.innerHeight; // the window's last known height
  const gap = () => pageEl.scrollHeight - window.innerHeight - window.scrollY;
  function showJump(on) { if (jump.classList.contains("hidden") === on) jump.classList.toggle("hidden", !on); }
  // Takes the page to its end while it follows. Its scroll event comes later, maybe after more has grown and after the reader did something, so the place is noted
  // here; also where the browser put a page that got shorter.
  function pin() {
    if (!following) return;
    if (gap() > 0) window.scrollTo({ top: pageEl.scrollHeight, behavior: "auto" });
    lastY = window.scrollY;
  }
  // New content out of view: the jump button offers it.
  function arrived() {
    if (!following) showJump(true);
  }
  function follow() { following = true; up = "no"; pulled = false; showJump(false); pin(); }
  window.addEventListener("scroll", () => {
    const moved = window.scrollY - lastY, left = gap();
    if (left <= -1) pulled = true; else if (left < 1) pulled = false;
    following = jharnessFollowing(following, moved, left, up, pulled);
    if (Math.abs(moved) >= 1) lastY = window.scrollY;
    // Higher than right at the end: nobody but the reader does that, with a sign or without.
    if (moved <= -1 && left >= 1 && !pulled) up = "went";
    if (following) { up = "no"; showJump(false); }
  }, { passive: true });
  // The elements from the target up to `last`, which counts too.
  function around(target, last) {
    const all = [];
    for (let e = target instanceof Element ? target : null; e; e = e === last ? null : e.parentElement) all.push(e);
    return all;
  }
  // Whether an element scrolls by itself, up and down or sideways, and whether it still does upwards or downwards, to the left or to the right. A text area does,
  // though Firefox computes its overflow as visible. At some sizes of the page an end is off by a part of a pixel.
  const scrolls = (e, sideways) => e !== document.body && e !== pageEl
    && (/^(auto|scroll)$/.test(getComputedStyle(e)[sideways ? "overflowX" : "overflowY"]) || e.tagName === "TEXTAREA");
  const scrollsOn = (e, upwards) => (upwards ? e.scrollTop >= 1 : e.scrollHeight - e.clientHeight - e.scrollTop > 1) && scrolls(e, false);
  const scrollsAside = (e, left) => (left ? e.scrollLeft >= 1 : e.scrollWidth - e.clientWidth - e.scrollLeft > 1) && scrolls(e, true);
  // Whether a scroll from the target can move the page: not where something around it keeps the scroll to itself, as the menu and Settings do, or still scrolls
  // that way by itself.
  function movesPage(target, upwards) {
    if (document.getElementById("settings").open) return false;
    return !around(target, document.body).some(e => scrollsOn(e, upwards) || (scrolls(e, false) && getComputedStyle(e).overscrollBehaviorY !== "auto"));
  }
  // The reader's sign: a wheel, a finger or a key. Upwards it stops following at once and for good, whether the page moves or not: a scroll of the page's own may
  // have undone the reader's before the page hears of it. Downwards at the end it follows again. A page too short to scroll keeps following.
  function sign(target, upwards) {
    if (upwards ? up !== "no" && !following : up === "no" && following) return;
    if (pageEl.scrollHeight <= window.innerHeight || !movesPage(target, upwards)) return;
    if (!upwards && gap() <= 2) { follow(); return; }
    up = upwards ? "asked" : "no";
    if (upwards) following = pulled = false;
  }
  // A wheel moves the page by `deltaY`, however far it goes sideways. Not with Ctrl, as two fingers on a trackpad that change the size of the page; nor with Shift,
  // which goes sideways in most browsers. Where the page does go up then, it tells by itself.
  window.addEventListener("wheel", e => { if (e.deltaY && !e.ctrlKey && !e.shiftKey) sign(e.target, e.deltaY < 0); }, { passive: true });
  // A press on the page's scroll bar, where the browser tells of it: what comes is the reader's move, if the sign before it never had one.
  window.addEventListener("pointerdown", e => { if (up === "asked" && e.target === pageEl && e.clientX >= pageEl.clientWidth) up = "went"; }, { passive: true });
  // From where the finger turned last: one that goes up again takes the page down, to its end maybe. A tap slips by some pixels.
  const SLIP = 8;
  let touchY = null;
  window.addEventListener("touchstart", e => { touchY = e.touches.length ? e.touches[0].clientY : null; }, { passive: true });
  window.addEventListener("touchmove", e => {
    if (touchY === null || !e.touches.length) return;
    const by = e.touches[0].clientY - touchY;
    if (Math.abs(by) > SLIP) { sign(e.target, by > 0); touchY += by; }
  }, { passive: true });
  window.addEventListener("keydown", e => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (document.getElementById("settings").open) return; // spec 146: keys in the Settings panel don't scroll the page
    const t = e.target;
    // Fields and lists take these keys themselves; a check box or a button leaves them to the page.
    if (t && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName) || (t.tagName === "INPUT" && !/^(checkbox|button|submit|reset|file)$/.test(t.type)))) return;
    if (e.key === "PageUp" || e.key === "ArrowUp" || e.key === "Home" || (e.key === " " && e.shiftKey)) sign(t, true);
    else if (e.key === "End") follow(); // the end of the page, wherever it has got to by then
    else if (e.key === "PageDown" || e.key === "ArrowDown" || e.key === " ") sign(t, false);
  });
  document.getElementById("jumpBtn").addEventListener("click", follow);
  // pin only scrolls, which changes no observed size, so it runs in the callback: before the frame is painted, and once a frame, as an observer of one element is
  // told once.
  if (window.ResizeObserver) new ResizeObserver(pin).observe(document.querySelector(".content"));
  // A window that got taller, as when a phone's keyboard closes, may bring the end back in sight. One that got wider makes the page shorter, which says nothing.
  window.addEventListener("resize", () => {
    const taller = window.innerHeight > tall;
    tall = window.innerHeight;
    if (taller && up !== "asked" && gap() < 1) follow(); else pin();
  });

  // Spec 115: the menu on the left opens and closes; a wide window remembers it, a narrow one opens it over the page.
  const menuBtn = document.getElementById("menuBtn");
  const narrow = window.matchMedia("(max-width: 860px)");
  const stored = key => { try { return window.localStorage.getItem(key); } catch (e) { return null; } };
  const store = (key, v) => { try { window.localStorage.setItem(key, v); } catch (e) { /* private windows may refuse */ } };
  // Spec 176: the Events choice, per browser (a browser with spec 126's details on starts at "details"); a change
  // re-filters the lines shown.
  eventsSel.value = jharnessEventsChoice(stored("jharness.events"), stored("jharness.details"));
  eventsSel.addEventListener("change", () => { store("jharness.events", eventsSel.value); filterAll(); });
  function menuOpen() {
    return narrow.matches ? document.body.classList.contains("menu-open") : !document.body.classList.contains("menu-closed");
  }
  function syncMenu() { menuBtn.ariaExpanded = String(menuOpen()); }
  if (stored("jharness.menu") === "closed") document.body.classList.add("menu-closed");
  menuBtn.addEventListener("click", () => {
    if (narrow.matches) {
      document.body.classList.toggle("menu-open");
    } else {
      document.body.classList.toggle("menu-closed");
      store("jharness.menu", document.body.classList.contains("menu-closed") ? "closed" : "open");
    }
    syncMenu();
  });
  narrow.addEventListener("change", () => { document.body.classList.remove("menu-open"); syncMenu(); });
  syncMenu();
  // Spec 174: each section of the menu, and each plugin's in the plugins pane, is a <details> that opens and closes on its
  // title (a real button for the keyboard and screen readers). All are closed until opened; the browser remembers the open
  // ones, and Settings' Reset to defaults closes them. Nothing opens one by itself: a title's count says what's inside.
  // A section open by default (main's todo list) is stored as "-NAME" while closed.
  const openSections = new Set(jharnessSections(stored("jharness.sections")));
  function section(d, name, openByDefault) {
    const key = openByDefault ? "-" + name : name;
    const atDefault = () => !openSections.has(key);
    const byDefault = !!openByDefault;
    if (byDefault) d.dataset.openDefault = "1";
    d.open = atDefault() ? byDefault : !byDefault;
    d.addEventListener("toggle", () => {
      if ((d.open === byDefault) === atDefault()) return;
      if (d.open === byDefault) openSections.delete(key); else openSections.add(key);
      store("jharness.sections", JSON.stringify([...openSections]));
    });
  }
  document.querySelectorAll("#menu > details[data-section]").forEach(d => section(d, d.dataset.section));
  function closeSections() {
    openSections.clear();
    document.querySelectorAll("#menu > details[data-section], #todos > details, #plugins details.plugin")
      .forEach(d => { d.open = d.dataset.openDefault === "1"; });
  }
  // Spec 130: a pane can be made wider or narrower by dragging its inner edge, or with the arrow keys on that edge; this
  // browser remembers the width, and a double-click on the edge goes back to the default. The edge is the pane's "right"
  // (a pane on the left, the menu) or "left" (a pane on the right, spec 128's). The width is a custom property set
  // through the CSSOM, which the CSP allows; the stylesheet hides the edge where the pane is closed or overlays the page.
  // Spec 146: each pane's reset by its storage key, for the Settings panel's "Reset widths".
  const widthResets = {};
  function resizable(pane, edge, key, opts) {
    const def = opts.width, min = opts.min || 160, stepPx = 16;
    const max = () => Math.max(min, Math.floor(window.innerWidth * 0.5));
    // ARIA through the element's properties, as for the menu button: the page sets no attributes by name.
    const handle = el("div", "resizer edge-" + edge);
    handle.tabIndex = 0;
    handle.role = "separator";
    handle.ariaOrientation = "vertical";
    handle.ariaControlsElements = [pane];
    handle.ariaLabel = opts.label;
    handle.title = opts.label + ": drag, or double-click for the default";
    pane.insertAdjacentElement(edge === "right" ? "afterend" : "beforebegin", handle);
    let wanted = stored(key);
    let shown = def;
    function apply() {
      shown = jharnessPaneWidth(wanted, def, min, max());
      pane.style.setProperty("--pane-width", shown + "px");
      handle.ariaValueNow = String(shown);
      handle.ariaValueMin = String(min);
      handle.ariaValueMax = String(max());
    }
    function set(w) {
      wanted = jharnessPaneWidth(w, def, min, max());
      store(key, String(wanted));
      apply();
    }
    let drag = null;
    handle.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.focus();
      handle.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, w: shown, id: e.pointerId };
      document.body.classList.add("resizing");
    });
    handle.addEventListener("pointermove", e => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      wanted = jharnessPaneWidth(drag.w + (edge === "right" ? dx : -dx), def, min, max());
      drag.moved = true;
      apply();
    });
    // A click that didn't move (half of a double-click, say) stores nothing.
    function end(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      document.body.classList.remove("resizing");
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      if (moved) store(key, String(wanted));
    }
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
    function reset() {
      wanted = null;
      try { window.localStorage.removeItem(key); } catch (e) { /* private windows may refuse */ }
      apply();
    }
    handle.addEventListener("dblclick", reset);
    widthResets[key] = reset;
    handle.addEventListener("keydown", e => {
      // The arrows move the edge; Home and End give the narrowest and the widest pane.
      const grow = edge === "right" ? 1 : -1;
      if (e.key === "ArrowRight") set(shown + grow * stepPx);
      else if (e.key === "ArrowLeft") set(shown - grow * stepPx);
      else if (e.key === "Home") set(min);
      else if (e.key === "End") set(max());
      else return;
      e.preventDefault();
    });
    window.addEventListener("resize", apply);
    apply();
    return handle;
  }
  resizable(document.getElementById("menu"), "right", "jharness.menuWidth", { width: 280, min: 160, label: "Menu width" });
  // Spec 128: the plugins pane on the right, built from events with textContent only. The watch link shows the rows;
  // the control link adds the actions and the off and on buttons. It shows when a plugin is loaded, and on the control link
  // while plugins may load (spec 179), with Reload plugins under a line that says none is loaded.
  const pluginPane = document.getElementById("plugins");
  const pluginList = document.getElementById("pluginList");
  const pluginsBtn = document.getElementById("pluginsBtn");
  const pluginData = {};
  let pluginActs = null;
  let pluginsOn = false;
  resizable(pluginPane, "left", "jharness.pluginsWidth", { width: 280, min: 160, label: "Plugins width" });
  const pluginsHidden = () => stored("jharness.pluginsHidden") === "1";
  function syncPlugins() {
    const any = jharnessPluginsShown(Object.keys(pluginData).length, pluginActs !== null, pluginsOn);
    pluginsBtn.classList.toggle("hidden", !any);
    pluginPane.classList.toggle("hidden", !any || pluginsHidden());
    pluginPane.previousElementSibling.classList.toggle("hidden", !any || pluginsHidden());
    pluginsBtn.ariaExpanded = String(any && !pluginsHidden());
  }
  pluginsBtn.addEventListener("click", () => { store("jharness.pluginsHidden", pluginsHidden() ? "0" : "1"); syncPlugins(); });
  function drawPlugins() {
    const sections = Object.keys(pluginData).sort().map(name => {
      const p = pluginData[name];
      // A collapsible section, as the menu's (spec 174: closed until opened, remembered); open ones stay open when it is
      // drawn again. The title shows the badge and the pill, "asking" when it waits for the user.
      const sec = el("details", "plugin" + (p.status === "on" ? "" : " off"));
      section(sec, "plugin:" + name);
      const head = el("summary", "", name);
      if (p.badge) head.appendChild(el("span", "badge", p.badge));
      const pill = p.asking ? "asking" : p.status;
      head.appendChild(el("span", "pill pill-" + pill, pill));
      sec.appendChild(head);
      if (p.line) sec.appendChild(el("div", "line", p.line));
      for (const r of p.rows || []) {
        const text = typeof r === "string" ? r : r && r.text;
        sec.appendChild(el("div", "prow " + jharnessPluginTone(r && r.tone), text));
      }
      if (p.error) sec.appendChild(el("div", "prow tone-error", p.error));
      if (p.asking) sec.appendChild(el("div", "prow tone-warn", "waiting for you: " + p.asking));
      for (const c of p.calls || []) {
        sec.appendChild(el("div", "pcall" + (c.status === "ok" ? "" : " tone-error"), c.api + (c.summary ? ": " + cut(c.summary, 120) : "") + (c.status === "ok" ? "" : " (" + c.status + ")")));
      }
      if (pluginActs) {
        const row = el("div", "row");
        if (p.status === "on") {
          for (const a of p.actions || []) {
            const b = el("button", "", a.label || a.id);
            b.type = "button";
            b.title = a.kind === "send" ? "Puts its text in the message box; nothing is sent" : "Runs the plugin's onAction";
            b.onclick = () => pluginActs.action(name, a);
            row.appendChild(b);
          }
        }
        const t = el("button", p.status === "on" ? "deny" : "", p.status === "on" ? "Turn off" : "Turn on");
        t.type = "button";
        t.onclick = () => pluginActs.toggle(name, p.status !== "on");
        row.appendChild(t);
        sec.appendChild(row);
      }
      return sec;
    });
    if (pluginActs && !sections.length) {
      // Spec 179: no plugin loaded yet; the pane exists only while plugins may load (syncPlugins).
      sections.push(el("div", "none", "No plugins loaded. Add one to .jharness/plugins/ or ~/.jharness/plugins/, then reload."));
    }
    if (pluginActs) {
      // Spec 175: reads both plugin folders again, as /plugins reload; only the user's click does it.
      const r = el("button", "reload", "Reload plugins");
      r.type = "button";
      r.title = "Read the plugin folders again: start new plugins, restart changed ones, stop removed ones (/plugins reload)";
      r.onclick = () => pluginActs.reload();
      sections.push(r);
    }
    pluginList.replaceChildren(...sections);
    syncPlugins();
  }
  syncPlugins();
  // Spec 121: the theme. "terminal's" follows the TUI's ui.theme (session.started, then ui.theme events); another choice is
  // this browser's and is remembered. A built-in theme's colors come from the stylesheet's body[data-theme] rules; a user's
  // theme comes as data, and only #rrggbb values are set, as custom properties through the CSSOM.
  const themeSel = document.getElementById("theme");
  const themeTerm = document.getElementById("themeTerm");
  const themes = Array.from(themeSel.options).map(o => o.value).filter(Boolean);
  const themeVars = { background: "--bg", text: "--fg", dim: "--dim", line: "--line", card: "--card", added: "--add",
    removed: "--del", heading: "--accent", warning: "--warn", code: "--code" };
  // Spec 127: the syntax roles; a log from before them has none, and highlighted code then keeps the default's colors.
  const tokenVars = { keyword: "--tok-keyword", string: "--tok-string", number: "--tok-number", comment: "--tok-comment", function: "--tok-function" };
  const hex = /^#[0-9a-fA-F]{6}$/;
  let terminalTheme = "default";
  let terminalColors = null;
  function dark(c) {
    const n = parseInt(c.slice(1), 16);
    return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 128;
  }
  function applyTheme() {
    const t = themeSel.value || terminalTheme;
    themeTerm.textContent = "terminal's (" + terminalTheme + ")";
    const style = document.body.style;
    for (const v of Object.values(themeVars).concat(Object.values(tokenVars))) style.removeProperty(v);
    style.removeProperty("color-scheme");
    if (themes.includes(t)) {
      if (t === "default") delete document.body.dataset.theme;
      else document.body.dataset.theme = t;
    } else if (terminalColors) {
      document.body.dataset.theme = "custom";
      for (const [role, v] of Object.entries(themeVars)) style.setProperty(v, terminalColors[role]);
      for (const [role, v] of Object.entries(tokenVars)) if (typeof terminalColors[role] === "string" && hex.test(terminalColors[role])) style.setProperty(v, terminalColors[role]);
      style.setProperty("color-scheme", dark(terminalColors.background) ? "dark" : "light");
    } else {
      delete document.body.dataset.theme;
    }
  }
  const savedTheme = stored("jharness.theme");
  if (savedTheme && themes.includes(savedTheme)) themeSel.value = savedTheme;
  themeSel.addEventListener("change", () => { store("jharness.theme", themeSel.value); applyTheme(); });
  // Spec 142: font, size and line spacing, this browser's like the theme; set on the root so rem sizes follow. Spec 174:
  // the text width too.
  const textSel = { font: document.getElementById("font"), size: document.getElementById("size"), spacing: document.getElementById("spacing"),
    width: document.getElementById("width") };
  function applyText() {
    const t = jharnessTextStyle(textSel.font.value, textSel.size.value, textSel.spacing.value, textSel.width.value);
    for (const [k, v] of Object.entries(t.vars)) document.documentElement.style.setProperty(k, v);
    return t;
  }
  const savedText = jharnessTextStyle(stored("jharness.font"), stored("jharness.size"), stored("jharness.spacing"), stored("jharness.width"));
  for (const [k, sel] of Object.entries(textSel)) {
    sel.value = savedText[k];
    sel.addEventListener("change", () => store("jharness." + k, applyText()[k]));
  }
  applyText();
  // Spec 146: the Settings panel, a modal <dialog> opened from the header's gear. showModal makes the rest of the page inert
  // and puts the panel in the top layer; Tab is kept inside it below (a browser may otherwise move on to its own toolbar).
  // Esc (the dialog's cancel), Close and a click on the backdrop close it, and focus goes back to the gear.
  const settings = document.getElementById("settings");
  const settingsBtn = document.getElementById("settingsBtn");
  const resetMsg = document.getElementById("resetMsg");
  function openSettings() {
    if (settings.open) return;
    resetMsg.textContent = "";
    settings.showModal();
    themeSel.focus();
  }
  settingsBtn.addEventListener("click", openSettings);
  document.getElementById("settingsClose").addEventListener("click", () => settings.close());
  settings.addEventListener("close", () => settingsBtn.focus());
  // The dialog box itself has no padding, so a click whose target is the dialog landed on the backdrop. Both ends of the
  // click must be there: a drag that starts inside and ends outside is no backdrop click.
  let downOnBackdrop = false;
  settings.addEventListener("pointerdown", e => { downOnBackdrop = e.target === settings; });
  settings.addEventListener("click", e => {
    if (e.target === settings && downOnBackdrop) settings.close();
    downOnBackdrop = false;
  });
  // Every Tab while it is open moves among the panel's controls, round from the last to the first (Shift+Tab the other
  // way): the same in each browser, whichever controls it lets Tab reach, and never out to the page or the toolbar.
  document.addEventListener("keydown", e => {
    if (!settings.open || e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
    const stops = Array.from(settings.querySelectorAll("button, select, input, textarea, [tabindex]"))
      .filter(x => !x.disabled && x.tabIndex >= 0 && x.getClientRects().length);
    if (!stops.length) return;
    e.preventDefault();
    const i = stops.indexOf(document.activeElement);
    const n = stops.length;
    (i < 0 ? stops[e.shiftKey ? n - 1 : 0] : stops[(i + (e.shiftKey ? n - 1 : 1)) % n]).focus();
  });
  // A wheel over Settings, the menu or the plugins leaves the page where it is, also at their own ends: in Firefox `overscroll-behavior` alone doesn't do that.
  // What scrolls in one of the wheel's ways inside them keeps it, such as a process's output, and so does one that goes almost sideways: a trackpad's way back to
  // the page before.
  for (const panel of [settings, document.getElementById("menu"), document.getElementById("plugins")]) {
    panel.addEventListener("wheel", e => {
      const { deltaX: x, deltaY: y } = e;
      if (!y || e.ctrlKey || e.shiftKey || Math.abs(x) > 2 * Math.abs(y)) return;
      if (!around(e.target, panel).some(p => scrollsOn(p, y < 0) || (x && scrollsAside(p, x < 0)))) e.preventDefault();
    }, { passive: false });
  }
  const onReset = []; // spec 174: what else Reset to defaults puts back (the dictation key's field, on the control link)
  function resetPrefs(what) {
    const r = jharnessResetKeys(what);
    for (const k of r.remove) {
      try { window.localStorage.removeItem(k); } catch (e) { /* private windows may refuse */ }
    }
    return r;
  }
  document.getElementById("resetPrefs").addEventListener("click", () => {
    const r = resetPrefs("prefs");
    themeSel.value = r.values.theme;
    for (const k of Object.keys(textSel)) textSel[k].value = r.values[k];
    applyTheme();
    applyText();
    closeSections();
    onReset.forEach(f => f());
    resetMsg.textContent = "Theme, font, size, line spacing, text width and the dictation key are back to their defaults, all subagents show, the line that says which link this is has come back, and the menu's sections are closed.";
  });
  document.getElementById("resetWidths").addEventListener("click", () => {
    for (const k of resetPrefs("widths").remove) if (widthResets[k]) widthResets[k]();
    resetMsg.textContent = "The menu and the plugins pane are back to their default widths.";
  });
  // A user's theme counts only with every color given as #rrggbb; anything else shows the default.
  function followTheme(name, colors) {
    terminalTheme = typeof name === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(name) ? name : "default";
    terminalColors = null;
    if (!themes.includes(terminalTheme) && colors && typeof colors === "object"
        && Object.keys(themeVars).every(r => typeof colors[r] === "string" && hex.test(colors[r]))) {
      terminalColors = colors;
    }
    applyTheme();
  }
  applyTheme();
  // The menu and the conversation start under the header, whose height follows the window's width.
  const header = document.querySelector("header");
  const headerHeight = () => document.documentElement.style.setProperty("--header", header.offsetHeight + "px");
  // Set in the next frame, not inside the observer's callback, so a size change it causes isn't a ResizeObserver loop.
  if (window.ResizeObserver) new ResizeObserver(() => requestAnimationFrame(headerHeight)).observe(header);
  headerHeight();
  // Spec 133: the jump button sits just above the message box (none on a watch link).
  const footer = document.getElementById("control");
  const footerHeight = () => document.documentElement.style.setProperty("--footer", footer.offsetHeight + "px");
  // In the next frame, as the header's (a size change inside the callback is a ResizeObserver loop).
  if (window.ResizeObserver) new ResizeObserver(() => requestAnimationFrame(footerHeight)).observe(footer);
  footerHeight();

  // Spec 115: the header's status. A watch link builds it from the events: the model (after /model too) and the turn.
  // A control link shows the terminal's status items instead (control/state), so it follows the session exactly.
  const watched = { model: "", turn: 0 };
  let placed = { workspace: "", branch: null, trusted: false, offline: false };
  let serverStatus = false;
  // Spec 204: the browser view shows the price tier line once, as the terminal does.
  const tierState = { noticed: false };
  // Spec 261: the header's place. In a narrow window the path is as long as fits in two lines; the branch, the trust and offline are never cut.
  const wherePath = document.getElementById("wherePath"), whereRest = document.getElementById("whereRest"), whereSpoken = document.getElementById("whereSpoken");
  function showPlace() {
    where.title = jharnessWhere(placed);
    fitPlace();
  }
  function fitPlace() {
    const path = placed.workspace || "", put = (e, text) => { if (e.textContent !== text) e.textContent = text; };
    // In one piece where there is room: letters stand a little differently in two.
    put(whereRest, narrow.matches ? where.title.slice(path.length) : "");
    for (const form of narrow.matches ? jharnessPathForms(path) : [where.title]) {
      put(wherePath, form);
      // By lines and not by boxes: names that are written from right to left have boxes of their own.
      if (new Set(Array.from(wherePath.getClientRects(), r => Math.round(r.bottom))).size <= 2) break;
    }
    // Screen readers get the whole path, never a cut one.
    const cut = narrow.matches && wherePath.textContent !== path;
    wherePath.ariaHidden = cut ? "true" : null;
    put(whereSpoken, cut ? path : "");
  }
  if (window.ResizeObserver) new ResizeObserver(() => requestAnimationFrame(fitPlace)).observe(document.querySelector(".head"));
  narrow.addEventListener("change", fitPlace);
  function watchStatus() {
    if (serverStatus) return;
    statusLine.textContent = [watched.model, watched.turn > 0 ? "turn " + watched.turn : ""].filter(Boolean).join(" · ");
  }

  function show(ev) {
    if (String(ev.agent || "").startsWith("plugin-") || String(ev.type).startsWith("plugins.")) {
      // Spec 128: a plugin's events feed its section in the pane; its steps stay out of the conversation.
      if (jharnessPluginApply(pluginData, ev)) drawPlugins();
      if (ev.type !== "model.delta" && ev.type !== "model.thinking_delta") add(ev, el("div", "raw", (ev.ts || "").slice(11, 19) + "  t" + ev.turn + "  " + (ev.agent || "") + "  " + ev.type), "all");
      // Spec 176: what the terminal prints of a plugin (its failures, limits and a turn-off) shows here too.
      if (ev.type === "plugins.failed") step(ev, "plugin " + ev.plugin + " failed (" + ev.entry + "): " + cut(ev.error, 200), "bad");
      else if (ev.type === "plugins.toggled" && ev.level === "none") step(ev, "plugin " + ev.plugin + " is off: " + cut(ev.reason, 200), "bad");
      else if (ev.type === "plugins.limited") step(ev, "plugin " + ev.plugin + " reached plugins." + ev.limit);
      return;
    }
    noteAgent(ev);
    if (ev.lookup && (ev.type === "process.started" || ev.type === "process.completed")) { lookup(ev); return; }
    // Its own call's end closes the line, and no other call's.
    if (ev.type === "api.call" && ev.lookup) lookups.delete(ev.agent + " " + ev.lookup);
    if (ev.type !== "model.delta" && ev.type !== "model.thinking_delta") {
      const raw = el("div", "raw", (ev.ts || "").slice(11, 19) + "  t" + ev.turn + "  " + (ev.agent || "") + "  " + ev.type);
      add(ev, raw, "all");
    }
    switch (ev.type) {
      case "session.started":
        document.getElementById("title").textContent = document.getElementById("title").title = "JHarness session " + (ev.session || "");
        placed = { workspace: ev.workspace, branch: ev.branch, trusted: ev.trusted, offline: ev.offline };
        showPlace();
        watched.model = ev.model || "";
        watchStatus();
        followTheme(ev.theme, ev.themeColors);
        // Spec 206: one dim line naming the model body log.
        if (ev.bodyLog) {
          step(ev, "model request and response bodies are logged to " + ev.bodyLog);
        }
        break;
      case "ui.theme":
        followTheme(ev.theme, ev.colors);
        step(ev, "theme: " + ev.theme);
        break;
      case "git.branch":
        placed.branch = ev.branch;
        showPlace();
        step(ev, "branch: " + (ev.branch || "none"));
        break;
      case "session.model_changed":
        watched.model = !ev.profile || ev.profile === ev.model ? ev.model : ev.profile + " (" + ev.model + ")";
        watchStatus();
        step(ev, "model: " + watched.model);
        break;
      case "instructions.loaded":
        // Spec 165: a subfolder's instruction files went into the agent's conversation.
        if (ev.folder && Array.isArray(ev.files) && ev.files.length) {
          step(ev, "instructions for " + ev.folder + ": " + ev.files.join(", "));
        }
        break;
      case "instructions.changed": {
        const names = l => (Array.isArray(l) && l.length ? l.join(", ") : "none");
        step(ev, "instructions: " + names(ev.before) + " \u2192 " + names(ev.listed));
        break;
      }
      case "session.resumed":
        step(ev, (ev.fork ? "forked from " : "resumed ") + ev.from + ": " + ev.turns + " turns, " + ev.messages + " messages");
        break;
      case "turn.started":
        if ((ev.agent || "main") === "main") { watched.turn = ev.turn; autoTurn = ev.auto === true; watchStatus(); }
        replies.delete(ev.agent);
        add(ev, el("div", "prompt", ev.prompt));
        break;
      case "prompt.attached":
        step(ev, "attached " + (ev.files || []).map(f => f.path).join(", "));
        break;
      case "model.delta": {
        const body = reply(ev);
        setReply(body, body.raw + (ev.text || ""));
        break;
      }
      case "model.completed": {
        setReply(reply(ev), ev.text || "");
        replies.delete(ev.agent);
        const tier = jharnessTierOnce(tierState, ev);
        if (tier) step(ev, tier);
        const ended = jharnessEndedLine(ev);
        if (ended) step(ev, ended, "", "steps");
        if (ev.thinking) {
          const d = el("details", "think");
          d.appendChild(el("summary", null, "thinking"));
          d.appendChild(el("div", "thinking", ev.thinking));
          add(ev, d);
        }
        break;
      }
      case "model.error":
        // Of a stop, the turn's own line says where it stood.
        if (ev.message !== "interrupted") step(ev, "model error: " + ev.message, "bad");
        break;
      case "model.retry":
        // Spec 171: names the profile and the server; the terminal words the cause.
        step(ev, (ev.profile || ev.provider) + (ev.server ? " at " + ev.server : "") + " failed (" + ev.reason + "); trying again in "
          + Math.ceil(ev.waitMs / 1000) + " s (attempt " + ev.attempt + " of " + ev.attempts + ")", "ask");
        break;
      case "loop.code":
        replies.delete(ev.agent);
        step(ev, jharnessCodeStep(ev));
        break;
      case "loop.result":
        step(ev, "step " + ev.step + ": " + ev.status + (ev.error ? " — " + cut(ev.error, 400) : ""), ev.status === "ok" ? "" : "bad");
        break;
      case "api.call":
        step(ev, ev.api + (ev.summary ? ": " + cut(ev.summary, 200) : "") + (ev.status && ev.status !== "ok" ? " (" + ev.status + ")" : ""), ev.status && ev.status !== "ok" ? "bad" : "");
        break;
      case "permission.asked":
        onMain(step(ev, "asked: " + cut(ev.summary, 300), "ask"));
        break;
      case "subagent.waiting":
        onMain(step(ev, "is waiting for you: " + cut(ev.summary, 300), "ask"));
        break;
      case "subagent.wait_ended":
        if (ev.outcome === "timeout") onMain(step(ev, "no one answered in time; that question was denied", "bad"));
        break;
      case "permission.decided":
        step(ev, (ev.allowed ? "allowed: " : "denied: ") + cut(ev.summary, 300) + (ev.reason ? " (" + ev.reason + ")" : ""), ev.allowed ? "" : "bad");
        break;
      case "file.changed":
        step(ev, "changed " + ev.path);
        if (ev.diff) add(ev, diff(ev.diff));
        break;
      // Spec 270: one of the project's is decided like a write, and shows like one.
      case "function.changed":
        if (!ev.path) break;
        step(ev, "changed " + ev.path);
        if (ev.diff) add(ev, diff(ev.diff));
        break;
      case "process.completed":
        step(ev, ev.executable + " exited " + ev.exitCode + " in " + ev.durationMs + " ms" + (ev.timedOut ? " (timed out)" : ""),
          jharnessProgramFailed(ev) ? "bad" : "");
        break;
      case "subagent.started": {
        working.add(ev.agent);
        // Spec 140: the watch link names the model it runs, from the event's resolved profile and model id.
        const m = jharnessModelName(ev.model, ev.modelId).title;
        onMain(step(ev, "started" + (ev.background ? " in the background" : "") + (m ? " on " + m : "") + ": " + cut(ev.task, 200) + " (Agent: " + ev.agent + " shows its steps)"));
        break;
      }
      case "subagent.continued":
        working.add(ev.agent);
        onMain(step(ev, "continued" + (ev.background ? " in the background" : "") + ": " + cut(ev.message, 200) + " (Agent: " + ev.agent + " shows its steps)"));
        break;
      case "subagent.closed":
        step(ev, "closed by " + (ev.by === "user" ? "the user" : ev.by === "agent" ? "the agent" : "JHarness") + (ev.reason ? " (" + cut(ev.reason, 100) + ")" : ""));
        break;
      case "subagent.delivered": {
        // Spec 269. Its level is given here, as logs from before it have another one; they don't say how each ended either.
        const names = Array.isArray(ev.agents) ? ev.agents : [], ended = Array.isArray(ev.ended) ? ev.ended : [];
        const all = jharnessFinishedLabels(names, working, tagNames).map((label, i) => {
          const a = ended.find(x => x.agent === names[i]) || {};
          return { label, status: String(a.status || ""), steps: Number(a.steps) || 0 };
        });
        const node = el("div", "step", "▸ ");
        node.append(...jharnessFinishedLine(all, autoTurn).map(p => el("span", p.bad ? "bad" : "", p.text)));
        add(ev, node, "none");
        break;
      }
      case "subagent.completed":
        working.delete(ev.agent);
        step(ev, ev.stopReason + " after " + count(ev.steps, "step") + (ev.stopReason === "done" && ev.error ? ": " + ev.error : ""), ev.stopReason === "done" ? "" : "bad");
        break;
      case "context.compacted":
        step(ev, "context compacted: " + ev.tokensBefore + " → " + ev.tokensAfter + " tokens");
        break;
      case "lsp.diagnostics":
        step(ev, jharnessLspLine(ev), ev.errors > 0 ? "bad" : "");
        break;
      case "code.applied":
        step(ev, jharnessCodeLine(ev.type, ev));
        break;
      case "code.command":
        step(ev, jharnessCodeLine(ev.type, ev), ev.outcome === "ok" ? "" : "bad");
        break;
      case "code.refused":
        step(ev, jharnessCodeLine(ev.type, ev), "bad");
        break;
      case "lsp.started":
        step(ev, "lsp " + ev.server + " started (" + ev.command + ") in " + ((Number(ev.durationMs) || 0) / 1000).toFixed(1) + " s");
        break;
      case "lsp.stopped":
        if (ev.reason !== "exit" && ev.reason !== "off") {
          step(ev, "lsp " + ev.server + " stopped: " + ev.message + (ev.restarting ? "; restarting it" : ev.disabled ? "; it is off for this session" : ""),
            ev.reason === "idle" ? "" : "bad");
        }
        break;
      case "hook.ran":
        if (ev.outcome !== "ok") step(ev, "hook " + ev.hook + ": " + ev.outcome + (ev.reason ? " — " + ev.reason : ""), ev.outcome === "block" ? "bad" : "ask");
        break;
      case "check.started":
        step(ev, "check " + ev.check + ": running");
        break;
      case "check.finished":
        step(ev, jharnessCheckLine(ev), ev.outcome === "passed" ? "" : "bad");
        break;
      case "checks.still_failing":
        onMain(step(ev, "checks still fail" + (ev.tries > 0 ? " after " + ev.tries + (ev.tries === 1 ? " try" : " tries") : "") + ": "
          + (ev.checks || []).join(", "), "bad"));
        break;
      case "checks.toggled":
        step(ev, "checks " + (ev.on ? "on" : "off for this session"));
        break;
      // Spec 167 (D-203): /hook-from-rule's steps.
      case "hook.proposed":
      case "hook.tested":
      case "hook.saved":
      case "hook.declined": {
        const h = jharnessHookStep(ev);
        step(ev, h.text, h.cls);
        break;
      }
      case "todo.updated":
        todoList(ev);
        break;
      case "turn.completed":
        replies.delete(ev.agent);
        // Spec 171: a stopped or failed turn says where it stood or what failed, and what is left.
        if (ev.notice) step(ev, "turn " + ev.turn + ": " + ev.notice, ev.stopReason === "interrupted" ? "ask" : "bad");
        else step(ev, "turn " + ev.turn + " " + ev.stopReason + " after " + count(ev.steps, "step") + (ev.error ? ": " + ev.error : ""), ev.stopReason === "done" ? "" : "bad");
        // Spec 264: a subagent's own line says it.
        if (ev.cutOff && ev.agent === "main") step(ev, ev.cutOff, "", "steps");
        break;
      case "result":
        step(ev, "result: " + ev.stopReason + ", exit " + ev.exitCode, ev.exitCode === 0 ? "" : "bad");
        break;
      // Spec 176: the lines the terminal prints that the page had none for, so both show the same events at each level.
      case "folder.deleted":
        step(ev, "deleted folder " + ev.path + "/ (" + count(ev.files, "file") + ")");
        break;
      case "plan.proposed": {
        const node = el("div", "step plan");
        node.appendChild(who(ev, el("div", null, "▸ Plan:")));
        node.appendChild(el("div", "plan-text", ev.plan));
        add(ev, node);
        break;
      }
      case "plan.mode":
        step(ev, "plan mode " + (ev.plan ? "on" : "off") + (ev.by === "plan" ? ": the plan was approved" : ""));
        break;
      case "permission.mode":
        if (ev.mode !== "plan" && ev.before !== "plan") step(ev, "mode " + ev.mode);
        break;
      case "git.credentials_needed":
        onMain(step(ev, ev.notice, "bad"));
        break;
      case "review.verdict":
        if (ev.outcome === "deny") step(ev, "reviewer refused " + ev.api + " (confidence " + Number(ev.confidence).toFixed(2) + ")", "bad");
        break;
      case "review.failed":
        step(ev, "reviewer failed on " + ev.api + ": " + ev.error + (ev.outcome === "deny" ? "; refused" : "; asking you"), "bad");
        break;
      case "review.check":
        step(ev, "rule check " + ev.check + " asks about " + ev.api, "ask");
        break;
      case "reviewer.toggled":
        onMain(step(ev, jharnessReviewerLine(ev)));
        break;
      case "review.skipped":
        step(ev, ev.api + ": " + ev.reason + ", reviewer's model skipped");
        break;
      case "context.let_go":
        step(ev, jharnessLetGoLine(ev));
        break;
      case "context.compact_failed":
        step(ev, "compaction failed: " + ev.error, "bad");
        break;
      case "secrets.short":
        step(ev, "secrets too short to hide in output (under " + ev.minLength + " characters): " + (ev.names || []).join(", ")
          + "; use longer ones", "bad");
        break;
      case "session.log_notice":
        step(ev, ev.notice, "bad");
        break;
      case "memory.stopped":
        step(ev, ev.what + " was ended: " + ev.reason, "bad");
        break;
      case "session.state_failed":
        step(ev, "cannot save the session for --resume: " + ev.error, "bad");
        break;
      case "session.crashed":
        step(ev, "JHarness crashed: " + cut(ev.exception, 300) + (ev.report ? " (report: " + ev.report + ")" : ""), "bad");
        break;
      case "loop.nudged":
        step(ev, jharnessNudgeLine(ev));
        break;
      case "process.started":
        if (ev.background) step(ev, "started " + ev.process + " in the background: " + ev.executable + " " + (Array.isArray(ev.args) ? ev.args.join(" ") : ""));
        break;
      case "question.wait_ended":
        if (ev.outcome === "stopped") step(ev, "that question was denied", "bad");
        break;
      default:
        break;
    }
  }

  // Spec 097: the control link adds a footer that sends messages, answers questions, stops a turn and switches the mode.
  // Every request carries the control token in a header; the page never builds markup from the answers either.
  const control = document.body.dataset.control === "1";
  const line = jharnessLinkLine(control), noteLine = document.getElementById("note"), linkKind = document.getElementById("linkKind");
  document.getElementById("noteText").textContent = document.getElementById("linkText").textContent = linkKind.title = line.text;
  document.getElementById("linkLabel").textContent = line.label;
  function showLine(closed) { noteLine.classList.toggle("hidden", closed); }
  const drawLine = () => showLine(stored(line.key) === "closed");
  drawLine();
  onReset.push(drawLine);
  // Another page of this browser closed it, or brought it back.
  window.addEventListener("storage", e => { if (e.key === line.key || e.key === null) drawLine(); });
  document.getElementById("noteClose").onclick = () => {
    store(line.key, "closed");
    showLine(true);
    // The focus goes on from here, but not into the message box, which would open a phone's keyboard.
    document.getElementById("noteEnd").focus({ preventScroll: true });
  };
  let refreshSoon = null;
  let streamLost = null;
  if (control) {
    const panel = document.getElementById("control");
    const questions = document.getElementById("questions");
    const message = document.getElementById("message");
    const sendBtn = document.getElementById("sendBtn");
    const stopBtn = document.getElementById("stopBtn");
    const modeSel = document.getElementById("mode");
    const busyEl = document.getElementById("busy");
    const ctlMsg = document.getElementById("ctlMsg");
    panel.classList.remove("hidden");
    document.querySelectorAll(".ctl").forEach(e => e.classList.remove("hidden"));
    document.body.classList.add("with-control");
    // Spec 115: the shortcut the page names is this computer's: ⌘+Enter on a Mac, Ctrl+Enter elsewhere (both work).
    const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || "") || (navigator.userAgentData && navigator.userAgentData.platform === "macOS");
    const keys = mac ? "⌘+Enter" : "Ctrl+Enter";
    let targets = jharnessTargetChoices([], null);
    const hint = () => { message.placeholder = jharnessMessageHint(targets, toSel.value, keys); };
    sendBtn.title = "Send (" + keys + ")";
    sendBtn.ariaLabel = "Send (" + keys + ")";
    stopBtn.title = "Stop the turn (Esc in the terminal)";
    let shown = "";
    // Spec 263: what main waits for, as the host said it last; its seconds go on between two polls.
    let waits = { of: null, at: 0 };
    const waitsRow = document.getElementById("waits"), waitsText = document.getElementById("waitsText"), waitsNext = document.getElementById("waitsNext");
    const waitsShow = document.getElementById("waitsShow");
    function drawWaits() {
      const r = jharnessWaitsRow(waits.of, Date.now() - waits.at);
      waitsRow.classList.toggle("hidden", !r);
      if (!r) return;
      if (waitsText.textContent !== r.text) waitsText.textContent = waitsText.title = r.text;
      waitsNext.textContent = r.next;
      waitsRow.classList.toggle("warn", r.next === "write to main to go on");
      waitsShow.classList.toggle("hidden", !r.show);
      waitsShow.onclick = () => showAgent(r.show);
    }

    const say = (text, bad) => { ctlMsg.textContent = text || ""; ctlMsg.className = "status" + (bad ? " bad" : ""); };

    function post(path, body, quiet) {
      return fetch("control/" + path, {
        method: "POST", cache: "no-store", credentials: "omit",
        headers: { "Content-Type": "application/json", "X-JHarness-Token": token },
        body: JSON.stringify(body || {})
      }).then(r => r.json().catch(() => ({ ok: false, message: "HTTP " + r.status })))
        .catch(() => ({ ok: false, message: "the session isn't reachable" }))
        .then(res => { if (!quiet || !res.ok) say(res.message, !res.ok); refresh(); return res; });
    }

    function question(q) {
      const card = el("div", "question");
      card.appendChild(el("div", "q-title", (q.agent || q.who ? (q.agent || q.who) + " asks: " : "") + "Allow " + q.api + ": " + q.summary + "?"));
      if (q.review) card.appendChild(el("div", "step ask", "Reviewer: " + q.review));
      if (q.text) {
        const pre = card.appendChild(el("pre"));
        for (const line of q.text.split("\n")) pre.appendChild(el("span", "", line + "\n"));
      }
      if (q.diff) card.appendChild(diff(q.diff, true));
      const row = el("div", "row");
      const labels = { y: q.choices.length === 2 ? "Yes" : "Once", a: "Always " + (q.always || "for this project"), n: "No" };
      for (const c of q.choices) {
        const b = el("button", c === "n" ? "deny" : "", labels[c]);
        b.type = "button";
        b.onclick = () => { b.disabled = true; if (q.agent) act("agent.answer", { name: q.agent, id: q.id, choice: c }); else post("answer", { id: q.id, choice: c }); };
        row.appendChild(b);
      }
      if (q.asking) row.appendChild(el("span", "status", "also asked in the terminal"));
      card.appendChild(row);
      return card;
    }

    // Spec 263: without an answer nobody knows what main does or how long the subagents run; the next good poll says it again.
    function lost() {
      waits.of = null;
      busyEl.textContent = "";
      clocks.lost();
      tick();
    }
    function render(st) {
      panels(st);
      const key = JSON.stringify(st.questions.map(q => q.id));
      if (key !== shown) {
        shown = key;
        questions.replaceChildren(...st.questions.map(question));
      }
      stopBtn.disabled = !st.busy;
      if (typeof st.status === "string") { serverStatus = true; statusLine.textContent = st.status; }
      if (st.branch !== undefined && st.branch !== placed.branch) {
        placed.branch = st.branch;
        if (placed.workspace) showPlace();
      }
      busyEl.textContent = jharnessMainState(st.busy, st.queued, st.waits);
      waits = { of: st.waits, at: Date.now() };
      drawWaits();
      const modes = st.modes.includes(st.mode) ? st.modes : st.modes.concat([st.mode]);
      if (modeSel.options.length !== modes.length || modeSel.value !== st.mode) {
        modeSel.replaceChildren(...modes.map(m => {
          const o = el("option", "", st.modes.includes(m) ? m : m + " (set in the terminal)");
          o.value = m;
          o.disabled = !st.modes.includes(m);
          return o;
        }));
        modeSel.value = st.mode;
      }
    }

    // Spec 098: the panels. Each list is rebuilt only when its data changed, so open sections and typing survive the polling.
    const modelSel = document.getElementById("model");
    const toSel = document.getElementById("to");
    const last = {};
    const changed = (k, v) => { const j = JSON.stringify(v); if (last[k] === j) return false; last[k] = j; return true; };
    const act = (action, fields) => post("act", Object.assign({ action }, fields));
    // Spec 128: a "send" action's text goes into the message box, for the user to edit and send, or not.
    pluginActs = {
      action: (plugin, a) => post("act", { action: "plugin.action", plugin, id: a.id }, a.kind === "send").then(r => {
        if (r.ok && a.kind === "send") { message.value = r.message; message.focus(); say("The action's text is in the message box; nothing was sent.", false); }
      }),
      toggle: (plugin, on) => act("plugin.toggle", { plugin, on }),
      reload: () => act("plugins.reload", {}),
    };
    drawPlugins();
    const button = (text, onclick, cls) => { const b = el("button", cls || "", text); b.type = "button"; b.onclick = onclick; return b; };
    // Each choice is a name, or a { value, label } (spec 196) whose label the option shows.
    function options(sel, values, current) {
      const keep = current === undefined ? sel.value : current;
      const items = values.map(v => typeof v === "string" ? { value: v, label: v } : v);
      sel.replaceChildren(...items.map(v => { const o = el("option", "", v.label); o.value = v.value; return o; }));
      if (items.some(v => v.value === keep)) sel.value = keep;
    }
    const opened = new Set();

    function showAgent(name) { agentSel.value = name; agentSel.dispatchEvent(new Event("change")); }
    // Spec 131: one card per subagent. Its elapsed time ticks between polls while it runs; "more" shows a long task whole.
    const clocks = jharnessClocks(Date.now);
    const cardTimes = new Map(); // name -> { span, live }
    const expanded = new Set();
    function agentCard(a) {
      const c = jharnessAgentCard(a);
      const card = el("div", "agent-card " + c.pill.cls);
      card.dataset.agent = c.name;
      const top = el("div", "card-top");
      top.appendChild(el("span", "card-name", c.name));
      const pill = el("span", "pill " + c.pill.cls);
      const icon = el("span", "pill-icon", c.pill.icon);
      icon.ariaHidden = "true";
      pill.append(icon, el("span", "", c.pill.label));
      top.appendChild(pill);
      card.appendChild(top);
      const meta = el("div", "card-meta");
      if (c.model.label) {
        const m = el("span", "card-model", c.model.label);
        m.title = "model: " + c.model.title;
        meta.append(m, " · ");
      }
      c.meta.forEach(m => meta.append(el("span", "", m), " · "));
      const time = el("span", "card-time", c.elapsed);
      time.title = c.live ? "running for" : "ran for";
      meta.appendChild(time);
      card.appendChild(meta);
      const task = el("div", "card-task" + (expanded.has(c.name) ? "" : " clamped"), c.task);
      card.appendChild(task);
      const more = button(expanded.has(c.name) ? "less" : "more", () => {
        if (expanded.has(c.name)) expanded.delete(c.name); else expanded.add(c.name);
        const open = expanded.has(c.name);
        task.classList.toggle("clamped", !open);
        more.textContent = open ? "less" : "more";
        more.ariaExpanded = String(open);
      }, "link card-more hidden");
      more.ariaExpanded = String(expanded.has(c.name));
      card.appendChild(more);
      for (const [cls, text] of [["card-now", c.now], ["card-reply", c.reply]]) {
        if (!text) continue;
        const line = el("div", "card-line " + cls, text);
        line.title = text;
        card.appendChild(line);
      }
      const row = el("div", "card-buttons");
      row.appendChild(button("Show", () => showAgent(a.name)));
      if (c.live) row.appendChild(button("Stop", () => act("agent.stop", { name: a.name }), "deny"));
      if (c.closable) {
        const close = button("Close", () => act("agent.close", { name: a.name }));
        close.title = "Free its memory; it can't take follow-ups after this";
        row.appendChild(close);
      }
      card.appendChild(row);
      cardTimes.set(c.name, { span: time, live: c.live });
      return card;
    }
    // Each poll brings the host's elapsed time; between polls a running agent's clock counts on.
    function tick() {
      cardTimes.forEach((k, name) => { const t = jharnessElapsed(clocks.ms(name, k.live)); if (k.span.textContent !== t) k.span.textContent = t; });
      drawWaits();
    }
    // Spec 263: the cards that the filter lets through; the choice is this browser's, the search only this page's.
    let listed = [], agentChoice = stored("jharness.agents");
    const agentFilter = document.getElementById("agentFilter"), agentSearch = document.getElementById("agentSearch");
    const filterButtons = ["all", "active", "done", "failed"].map(id => button("", () => { agentChoice = id; store("jharness.agents", id); drawAgents(); }));
    agentFilter.append(...filterButtons);
    agentSearch.addEventListener("input", () => drawAgents());
    onReset.push(() => { agentChoice = null; agentSearch.value = ""; drawAgents(); });
    function drawAgents() {
      const f = jharnessAgentFilter(listed, agentChoice, agentSearch.value);
      agentFilter.classList.toggle("hidden", !f.row);
      agentSearch.classList.toggle("hidden", !f.find);
      f.buttons.forEach((b, i) => {
        const at = filterButtons[i];
        at.textContent = b.text;
        at.ariaPressed = String(b.on);
        at.classList.toggle("hidden", !b.shown);
      });
      cardTimes.clear();
      const none = listed.length ? f.none : "No subagents yet.";
      document.getElementById("agents").replaceChildren(...(none ? [el("div", "dim", none)] : []), ...jharnessAgentOrder(f.agents).map(agentCard));
      // The cards were made with the times of the last change, which may be long ago.
      tick();
      fitTasks();
    }
    setInterval(tick, 1000);
    // "more" only where the task is longer than its two lines, or is open; measured again when the panel opens or resizes.
    function fitTasks() {
      document.querySelectorAll("#agents .agent-card").forEach(card => {
        const task = card.querySelector(".card-task");
        const more = card.querySelector(".card-more");
        more.classList.toggle("hidden", !expanded.has(card.dataset.agent) && task.scrollHeight <= task.clientHeight + 1);
      });
    }
    document.getElementById("pAgents").addEventListener("toggle", fitTasks);
    // Showing or hiding "more" changes the panel's height, which the observer watches: do it in the next frame, never inside
    // the callback (WebKit reports that as a ResizeObserver loop).
    let fitting = 0;
    if (window.ResizeObserver) new ResizeObserver(() => { if (!fitting) fitting = requestAnimationFrame(() => { fitting = 0; fitTasks(); }); })
      .observe(document.getElementById("agents"));

    function panels(st) {
      last.mode = st.mode;
      // Spec 179: plugins may load in this session, so the pane exists with none, for Reload plugins.
      if ((st.pluginsOn === true) !== pluginsOn) {
        pluginsOn = st.pluginsOn === true;
        drawPlugins();
      }
      if (changed("to", [st.agents.filter(a => a.open).map(jharnessAgentLabel), st.talking])) {
        targets = jharnessTargetChoices(st.agents, st.talking);
        options(toSel, targets);
        document.getElementById("toLabel").classList.toggle("hidden", targets.length < 2);
        hint();
      }
      if (changed("cmds", st.commands)) {
        options(document.getElementById("cmdName"), st.commands.map(c => c.name));
        [...document.getElementById("cmdName").options].forEach((o, i) => { o.textContent = "/c-" + st.commands[i].name + (st.commands[i].description ? " — " + st.commands[i].description : ""); });
        document.getElementById("cmdRow").classList.toggle("hidden", !st.commands.length);
        document.getElementById("cmdNone").classList.toggle("hidden", st.commands.length > 0);
        document.getElementById("nCmds").textContent = st.commands.length ? String(st.commands.length) : "";
      }
      if (changed("turns", st.turns)) {
        const sel = document.getElementById("rewindTo");
        sel.replaceChildren(...st.turns.slice().reverse().map(t => { const o = el("option", "", "Back to before turn " + t); o.value = String(t - 1); return o; }));
        document.getElementById("rewindRow").classList.toggle("hidden", !st.turns.length);
      }
      if (changed("models", [st.models, st.model])) {
        options(modelSel, st.models, st.model);
        document.getElementById("modelLabel").classList.toggle("hidden", st.models.length < 2);
      }
      clocks.took(st.agents);
      tick();
      if (changed("agents", st.agents.map(a => Object.assign({}, a, { durationMs: 0 })))) {
        const running = st.agents.filter(jharnessAgentLive).length;
        const waiting = st.agents.filter(a => a.status === "waiting").length;
        const nAgents = document.getElementById("nAgents");
        nAgents.textContent = st.agents.length ? st.agents.length + (running ? ", " + running + " running" : "") + (waiting ? ", " + waiting + " waiting" : "") : "";
        nAgents.classList.toggle("warn", waiting > 0); // spec 174: seen on the closed title
        listed = st.agents;
        drawAgents();
        options(document.getElementById("todoAgent"), ["main"].concat(st.agents.map(a => a.name)));
      }
      if (changed("customAgents", st.customAgents)) {
        options(document.getElementById("startAgent"), st.customAgents.map(c => c.name));
        document.getElementById("startRow").classList.toggle("hidden", !st.customAgents.length);
      }
      lastTodos = { agents: st.agents, todos: st.todos };
      drawTodos();
      if (changed("procs", st.processes)) {
        const alive = st.processes.filter(p => p.status === "running").length;
        document.getElementById("nProcs").textContent = st.processes.length ? st.processes.length + (alive ? ", " + alive + " running" : "") : "";
        document.getElementById("procsStop").disabled = !alive;
        const noProc = el("div", "dim", "No background processes.");
        document.getElementById("procs").replaceChildren(...(st.processes.length ? [] : [noProc]), ...st.processes.map(p => {
          const d = el("details", "proc");
          d.open = opened.has(p.id);
          d.ontoggle = () => { if (d.open) opened.add(p.id); else opened.delete(p.id); };
          const sum = el("summary", "", p.id + " · " + p.tool + " " + p.op + " · " + p.status + " · " + p.agent);
          d.appendChild(sum);
          const row = el("div", "row");
          if (p.url) {
            const a = el("a", "", p.url);
            a.href = p.url;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            row.appendChild(a);
          }
          if (p.status === "running") row.appendChild(button("Stop", () => act("process.stop", { id: p.id }), "deny"));
          d.appendChild(row);
          d.appendChild(el("pre", "", p.output || "(no output yet)"));
          return d;
        }));
      }
    }
    // Spec 174: the Todos panel: a collapsible list per agent (main's open by default, remembered as the sections are), each
    // row with icon buttons, following the View's Agent filter.
    let lastTodos = null;
    function iconButton(icon, name, onclick, cls) {
      const b = el("button", "icon-btn" + (cls ? " " + cls : ""));
      b.type = "button";
      b.ariaLabel = name;
      b.title = name;
      b.appendChild(document.getElementById(icon).content.firstElementChild.cloneNode(true));
      b.onclick = onclick;
      return b;
    }
    function drawTodos() {
      if (!lastTodos) return;
      const st = lastTodos;
      if (!changed("todos", [st.todos, st.agents.map(a => [a.name, a.customAgent, jharnessAgentLive(a)]), agentSel.value])) return;
      const n = Object.values(st.todos).reduce((sum, l) => sum + (Array.isArray(l) ? l.length : 0), 0);
      document.getElementById("nTodos").textContent = n ? String(n) : "";
      document.getElementById("todos").replaceChildren(...jharnessTodoGroups(st.agents, st.todos, agentSel.value).map(g => {
        const box = el("details", "todo-list");
        box.dataset.agent = g.agent;
        box.appendChild(el("summary", "who", g.title));
        section(box, "todo:" + g.agent, g.agent === "main");
        const agent = g.agent;
        g.rows.forEach((r, i) => {
          const row = todoRow(r, "div", (i + 1) + ". " + r.text);
          row.classList.add("item");
          const at = String(i + 1);
          if (r.cls !== "done") row.appendChild(iconButton("iconCheck", "Mark item " + at + " done", () => act("todo", { agent, change: "done", value: at })));
          row.appendChild(iconButton("iconTrash", "Remove item " + at, () => act("todo", { agent, change: "remove", value: at }), "deny"));
          box.appendChild(row);
        });
        return box;
      }));
    }
    agentSel.addEventListener("change", drawTodos);
    modelSel.onchange = () => act("model", { name: modelSel.value });
    toSel.onchange = hint;
    hint();
    const cmdOut = document.getElementById("cmdOut");
    document.getElementById("cmdBtn").onclick = () => {
      const args = document.getElementById("cmdArgs");
      post("act", { action: "command", name: document.getElementById("cmdName").value, args: args.value }, true).then(r => {
        if (!r.ok) return;
        args.value = "";
        // A command that prints shows its text here; one that prompts goes to the main agent, as the reply says.
        const prints = !/^(Sent \/c-|Queued: \/c-|\/c-\S+ did nothing)/.test(r.message);
        cmdOut.classList.toggle("hidden", !prints);
        cmdOut.textContent = prints ? r.message : "";
        if (!prints) say(r.message, false);
      });
    };
    document.getElementById("rewindBtn").onclick = () => {
      const sel = document.getElementById("rewindTo");
      if (sel.value && confirm(sel.options[sel.selectedIndex].textContent + "? The later turns' file changes are undone.")) act("rewind", { turn: Number(sel.value) });
    };
    const diffOut = document.getElementById("diffOut");
    document.getElementById("diffBtn").onclick = () => post("act", { action: "diff" }, true).then(r => {
      if (!r.ok) return;
      const open = diffOut.classList.toggle("hidden") === false;
      diffOut.textContent = open ? r.message : "";
    });
    document.getElementById("undoBtn").onclick = () => { if (confirm("Undo the last turn's file changes?")) act("undo", {}); };
    document.getElementById("compactBtn").onclick = () => { if (confirm("Compact the main agent's conversation into a summary?")) act("compact", {}); };
    document.getElementById("clearBtn").onclick = () => { if (confirm("Clear the main agent's conversation? Your files stay as they are.")) act("clear", {}); };
    document.getElementById("procsStop").onclick = () => act("process.stop", { id: "all" });
    document.getElementById("startBtn").onclick = () => {
      const task = document.getElementById("startTask");
      act("agent.start", { agent: document.getElementById("startAgent").value, task: task.value }).then(r => { if (r.ok) task.value = ""; });
    };
    document.getElementById("todoBtn").onclick = () => {
      const text = document.getElementById("todoText");
      act("todo", { agent: document.getElementById("todoAgent").value, change: "add", value: text.value }).then(r => { if (r.ok) text.value = ""; });
    };

    // Leaving or reloading the page ends the polls first (jharnessPolls): WebKit reports a poll a navigation cuts off as an
    // access-control error, though nothing was refused.
    const polls = jharnessPolls(signal => {
      void jharnessState(fetch("control/state", { cache: "no-store", credentials: "omit", headers: { "X-JHarness-Token": token }, signal }), signal, render, lost);
    }, () => new AbortController(), (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
    window.addEventListener("beforeunload", polls.leaving);
    window.addEventListener("pagehide", polls.gone);
    window.addEventListener("pageshow", e => { if (e.persisted) polls.restored(); });
    const refresh = polls.refresh;
    // Where only the stream broke, a poll tells the state at once.
    streamLost = () => { lost(); refresh(); };
    refreshSoon = () => { if (!refreshSoon.t) refreshSoon.t = setTimeout(() => { refreshSoon.t = null; refresh(); }, 150); };

    function send() {
      const text = message.value.trim();
      if (!text) return;
      sendBtn.disabled = true;
      const to = toSel.value || "main";
      (to === "main" ? post("send", { text }) : act("agent.talk", { name: to, text }))
        .then(res => { sendBtn.disabled = false; if (res.ok) message.value = ""; });
    }
    sendBtn.onclick = send;
    message.addEventListener("keydown", e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
    stopBtn.onclick = () => post("stop");

    // Spec 145 (D-180): dictation. The page records the microphone through an AudioWorklet (16 kHz mono 16-bit), posts a
    // chunk a second to this JHarness, which transcribes with its local whisper.cpp and answers with the live text: final
    // text, then a dimmed draft that may still change. Stopping inserts the whole text at the cursor; nothing is sent. Esc
    // cancels. The audio goes to this JHarness only.
    const linux = /Linux/.test(navigator.platform || "") && !/Android/.test(navigator.userAgent || "");
    const defaultKey = jharnessDefaultDictationKey(linux ? "Linux" : navigator.platform);
    const dictKey = () => {
      const k = stored("jharness.dictationKey");
      return k && !jharnessKeyCheck(k) ? k : defaultKey;
    };
    const micBtn = document.getElementById("micBtn");
    const micTime = document.getElementById("micTime");
    const strip = document.getElementById("dictation");
    const dictState = document.getElementById("dictState");
    const dictFinal = document.getElementById("dictFinal");
    const dictDraft = document.getElementById("dictDraft");
    const HOLD_MS = 400;
    const CHUNK_MS = 1000;
    const dict = { phase: "idle", id: null, seq: 0, pending: [], pendingLen: 0, queue: [], sending: null, samples: 0, max: 300,
      started: 0, tick: null, stream: null, ctx: null, node: null, pressAt: 0, flushTimer: null, gen: 0 };
    function micLabel() {
      const k = dictKey();
      const what = dict.phase === "recording" ? "Stop dictating" : "Dictate";
      micBtn.title = what + " (" + k + "; click, or hold to talk)";
      micBtn.ariaLabel = what + " (" + k + ")";
      micBtn.ariaPressed = String(dict.phase === "recording");
    }
    function showStrip(state, cls) {
      strip.classList.remove("hidden");
      strip.className = "dictation" + (cls ? " " + cls : "");
      dictState.textContent = state;
    }
    function showText(fin, draft) {
      dictFinal.textContent = fin || "";
      dictDraft.textContent = draft || "";
    }
    function hideStrip() {
      strip.className = "dictation hidden";
      dictState.textContent = "";
      showText("", "");
    }
    function failStrip(message) {
      showStrip(message, "bad");
      showText("", "");
    }
    function clockTick() {
      const secs = (Date.now() - dict.started) / 1000;
      micTime.textContent = jharnessClock(secs);
      if (dict.phase === "recording") dictState.textContent = "● " + jharnessClock(secs) + " · listening · Esc cancels";
    }
    function setPhase(p) {
      dict.phase = p;
      micBtn.classList.toggle("recording", p === "recording");
      micBtn.classList.toggle("busy", p === "starting" || p === "transcribing");
      micTime.classList.toggle("hidden", p !== "recording");
      if (dict.tick) { clearInterval(dict.tick); dict.tick = null; }
      if (p === "recording") { clockTick(); dict.tick = setInterval(clockTick, 250); }
      micLabel();
    }
    function dpost(body) {
      return fetch("control/dictation", {
        method: "POST", cache: "no-store", credentials: "omit",
        headers: { "Content-Type": "application/json", "X-JHarness-Token": token }, body: JSON.stringify(body)
      }).then(r => r.json().catch(() => ({ ok: false, message: "HTTP " + r.status })))
        .catch(() => ({ ok: false, message: "the session isn't reachable" }));
    }
    function release() {
      if (dict.flushTimer) { clearInterval(dict.flushTimer); dict.flushTimer = null; }
      if (dict.node) { try { dict.node.port.onmessage = null; dict.node.disconnect(); } catch (e) { /* gone already */ } dict.node = null; }
      if (dict.stream) { dict.stream.getTracks().forEach(t => t.stop()); dict.stream = null; }
      if (dict.ctx) { dict.ctx.close().catch(() => {}); dict.ctx = null; }
    }
    // The samples gathered since the last chunk become the next chunk; chunks go one at a time, in order.
    function flushChunk() {
      if (!dict.pendingLen) return;
      const all = new Int16Array(dict.pendingLen);
      let at = 0;
      for (const p of dict.pending) { all.set(p, at); at += p.length; }
      dict.pending = [];
      dict.pendingLen = 0;
      dict.queue.push(all);
      pump();
    }
    function pump() {
      if (dict.sending || !dict.queue.length || !dict.id) return;
      const chunk = dict.queue.shift();
      const gen = dict.gen;
      const seq = dict.seq++;
      dict.sending = fetch("control/dictation/chunk?id=" + encodeURIComponent(dict.id) + "&seq=" + seq, {
        method: "POST", cache: "no-store", credentials: "omit",
        headers: { "Content-Type": "application/octet-stream", "X-JHarness-Token": token }, body: chunk.buffer
      }).then(r => r.json().catch(() => ({ ok: false, message: "HTTP " + r.status })))
        .catch(() => ({ ok: false, message: "the session isn't reachable" }))
        .then(res => {
          dict.sending = null;
          if (gen !== dict.gen) return;
          if (!res.ok) { abandon(res.message || "dictation stopped"); return; }
          if (dict.phase === "recording" || dict.phase === "transcribing") showText(res.final, res.draft);
          pump();
          if (!dict.sending && dict.drained) { const d = dict.drained; dict.drained = null; d(); }
        });
    }
    function drained() {
      return new Promise(resolve => {
        if (!dict.sending && !dict.queue.length) resolve();
        else dict.drained = resolve;
      });
    }
    // Ends the recording here and on the host, showing why.
    function abandon(message) {
      const id = dict.id;
      dict.gen++;
      release();
      dict.id = null;
      dict.queue = [];
      dict.drained = null;
      setPhase("idle");
      failStrip(message);
      if (id) dpost({ op: "cancel", id });
    }
    async function startDictation() {
      if (dict.phase !== "idle") return;
      if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        failStrip("Dictation needs a secure page: open the control link through https (Tailscale Serve) or at http://127.0.0.1 on the computer running JHarness. This page is " + location.origin + ".");
        dpost({ op: "cancel", reason: "insecure" });
        return;
      }
      if (!window.AudioWorkletNode) {
        failStrip("This browser can't record for dictation (no AudioWorklet).");
        return;
      }
      const gen = ++dict.gen;
      // Made at the press, while the page has the user's gesture: browsers start audio only then.
      try { dict.ctx = new AudioContext(); } catch (e) { failStrip("This browser can't record for dictation: " + (e && e.message || e)); return; }
      setPhase("starting");
      showStrip("starting…", "");
      showText("", "");
      const res = await dpost({ op: "start" });
      if (gen !== dict.gen) { if (res.ok) dpost({ op: "cancel", id: res.id }); return; }
      if (!res.ok) { release(); setPhase("idle"); failStrip(res.message); return; }
      dict.id = res.id;
      dict.seq = 0;
      dict.samples = 0;
      dict.max = Number(res.maxSeconds) || 300;
      try {
        dict.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
        if (gen !== dict.gen) { release(); return; }
        await dict.ctx.audioWorklet.addModule("dictation-worklet.js?t=" + encodeURIComponent(token));
        if (gen !== dict.gen) { release(); return; }
        const src = dict.ctx.createMediaStreamSource(dict.stream);
        dict.node = new AudioWorkletNode(dict.ctx, "jharness-dictation", { numberOfInputs: 1, numberOfOutputs: 1 });
        // Through a muted gain to the output, so every browser keeps pulling the worklet; nothing is heard.
        const mute = dict.ctx.createGain();
        mute.gain.value = 0;
        dict.node.connect(mute).connect(dict.ctx.destination);
        dict.node.port.onmessage = e => {
          // While stopping too: the worklet's last samples come after the stop.
          if (gen !== dict.gen || (dict.phase !== "recording" && dict.phase !== "transcribing")) return;
          const part = new Int16Array(e.data);
          dict.pending.push(part);
          dict.pendingLen += part.length;
          dict.samples += part.length;
          if (dict.phase === "recording" && dict.samples >= (dict.max - 1) * 16000) stopDictation(); // a second short of the host's limit
        };
        src.connect(dict.node);
        // A browser without a sound device (a headless one) never starts the context: say so rather than wait.
        if (dict.ctx.state !== "running") {
          await Promise.race([dict.ctx.resume(), new Promise(r => setTimeout(r, 3000))]);
          if (dict.ctx && dict.ctx.state !== "running") {
            const err = new Error("the browser's audio didn't start (no sound device?)");
            err.name = "AudioStartError";
            throw err;
          }
        }
      } catch (e) {
        if (gen !== dict.gen) return;
        const id = dict.id;
        dict.gen++;
        release();
        dict.id = null;
        setPhase("idle");
        const name = e && e.name;
        const reason = name === "NotAllowedError" || name === "SecurityError" ? "no-permission" : "no-device";
        failStrip(reason === "no-permission" ? "The browser may not use the microphone: allow it for this page (in the address bar or the site settings) and try again."
          : name === "NotFoundError" || name === "OverconstrainedError" ? "No microphone was found." : "The microphone couldn't start: " + (e && e.message || e));
        dpost({ op: "cancel", id, reason });
        return;
      }
      dict.started = Date.now();
      setPhase("recording");
      showStrip("", "recording");
      clockTick();
      dict.flushTimer = setInterval(flushChunk, CHUNK_MS);
    }
    async function stopDictation() {
      if (dict.phase === "starting") { cancelDictation(); return; }
      if (dict.phase !== "recording") return;
      const gen = dict.gen;
      const id = dict.id;
      setPhase("transcribing");
      showStrip("transcribing… · Esc cancels", "");
      // The worklet's last samples, then the last chunk.
      if (dict.node) dict.node.port.postMessage("flush");
      await new Promise(r => setTimeout(r, 150));
      if (gen !== dict.gen) return;
      flushChunk();
      release();
      await drained();
      if (gen !== dict.gen) return;
      const res = await dpost({ op: "stop", id });
      if (gen !== dict.gen) return;
      dict.id = null;
      setPhase("idle");
      if (!res.ok) { failStrip(res.message); return; }
      const ins = jharnessInsertDictated(message.value, message.selectionStart, message.selectionEnd, res.final);
      message.value = ins.value;
      message.focus();
      message.setSelectionRange(ins.caret, ins.caret);
      hideStrip();
    }
    function cancelDictation() {
      if (dict.phase === "idle") return false;
      const id = dict.id;
      dict.gen++;
      release();
      dict.id = null;
      dict.queue = [];
      dict.pending = [];
      dict.pendingLen = 0;
      dict.drained = null;
      setPhase("idle");
      hideStrip();
      if (id) dpost({ op: "cancel", id });
      return true;
    }
    // Click toggles; press and hold talks (released after HOLD_MS, it stops). The key works the same way.
    function press() {
      dict.pressAt = Date.now();
      if (dict.phase === "idle") { dict.pressStarted = true; startDictation(); }
      else { dict.pressStarted = false; stopDictation(); }
    }
    function unpress() {
      // Still starting (the browser may be asking about the microphone): a release then is a tap.
      if (dict.pressStarted && dict.phase === "recording" && Date.now() - dict.pressAt >= HOLD_MS) stopDictation();
      dict.pressStarted = false;
    }
    micBtn.addEventListener("pointerdown", e => { if (e.button === 0) { e.preventDefault(); press(); } });
    micBtn.addEventListener("pointerup", e => { if (e.button === 0) unpress(); });
    micBtn.addEventListener("pointercancel", unpress);
    micBtn.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && !e.repeat) { e.preventDefault(); press(); } });
    micBtn.addEventListener("keyup", e => { if (e.key === "Enter" || e.key === " ") unpress(); });
    let heldCode = null;
    window.addEventListener("keydown", e => {
      // The key field takes the next key wherever focus is: Safari and WebKit on macOS don't focus a clicked button.
      if (dict.capturing) { if (dict.capture) dict.capture(e); return; }
      if (e.key === "Escape" && dict.phase !== "idle") { e.preventDefault(); e.stopPropagation(); cancelDictation(); return; }
      if (jharnessKeyCombo(e) !== dictKey()) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      heldCode = e.code;
      press();
    }, true);
    window.addEventListener("keyup", e => {
      if (heldCode && (e.code === heldCode || /^(Control|Alt|Shift|Meta)/.test(e.code))) { heldCode = null; unpress(); }
    }, true);
    window.addEventListener("pagehide", () => cancelDictation());
    micLabel();

    // Spec 145: the dictation key's field: shows the key, takes a new one by pressing it, refuses those it can't use, and
    // remembers it per browser. Self-contained: spec 174 put it in the Settings panel by passing the panel's section.
    function dictationKeyField(container) {
      const box = el("div", "field dict-key");
      const label = el("span", null, "Dictation key");
      const keycap = el("button", "keycap", dictKey());
      keycap.type = "button";
      keycap.id = "dictKey";
      keycap.ariaPressed = "false";
      keycap.title = "Click, then press the keys to use for dictation";
      const reset = el("button", "dict-key-reset", "Default");
      reset.type = "button";
      reset.title = "Back to " + defaultKey;
      const msg = el("p", "dict-key-msg", "Hold to talk, or tap to start and stop.");
      msg.id = "dictKeyMsg";
      msg.role = "status";
      box.append(label, keycap, reset, msg);
      const say = (text, bad) => { msg.textContent = text; msg.className = "dict-key-msg" + (bad ? " bad" : ""); };
      const end = () => { dict.capturing = false; keycap.ariaPressed = "false"; keycap.textContent = dictKey(); };
      keycap.addEventListener("click", () => {
        if (dict.capturing) { end(); return; }
        dict.capturing = true;
        keycap.focus();
        keycap.ariaPressed = "true";
        keycap.textContent = "Press the keys…";
        say("Press the combination; Esc keeps " + dictKey() + ".", false);
      });
      // Clicking elsewhere ends the capture (not blur: a clicked button on macOS never had focus).
      document.addEventListener("pointerdown", e => { if (dict.capturing && e.target !== keycap) end(); }, true);
      dict.capture = e => {
        e.preventDefault();
        e.stopPropagation();
        const combo = jharnessKeyCombo(e);
        if (!combo) return;
        if (combo === "Esc") { end(); say("Kept " + dictKey() + ".", false); return; }
        const why = jharnessKeyCheck(combo);
        if (why) { say(combo + " can't be used: " + why, true); return; }
        store("jharness.dictationKey", combo);
        end();
        micLabel();
        say("Dictation key: " + combo + ".", false);
      };
      reset.addEventListener("click", () => {
        try { window.localStorage.removeItem("jharness.dictationKey"); } catch (e) { /* private windows may refuse */ }
        end();
        micLabel();
        say("Dictation key: " + defaultKey + ".", false);
      });
      // Reset to defaults has removed the stored key already: show the default.
      onReset.push(() => { end(); micLabel(); say("Hold to talk, or tap to start and stop.", false); });
      container.appendChild(box);
    }
    const setDictation = document.getElementById("setDictation");
    setDictation.classList.remove("hidden");
    dictationKeyField(setDictation);
    modeSel.onchange = () => {
      if (modeSel.value === "auto" && !confirm("Turn on auto mode? Every change then runs without asking you.")) {
        modeSel.value = last.mode || "ask";
        return;
      }
      post("mode", { mode: modeSel.value });
    };
    refresh();
    setInterval(refresh, 2000);
  }

  const source = new EventSource("events?t=" + encodeURIComponent(token));
  const shownIds = new Set();
  let dropped = false;
  source.onopen = () => {
    status.textContent = status.title = dropped ? "live (reconnected; caught up from the backlog)" : "live";
    status.className = "status live";
  };
  source.onerror = () => { dropped = true; status.textContent = status.title = "disconnected (the session may have ended)"; status.className = "status"; if (streamLost) streamLost(); };
  source.onmessage = (m) => {
    let ev;
    try { ev = JSON.parse(m.data); } catch (e) { return; }
    if (!jharnessFresh(shownIds, ev)) return;
    show(ev);
    if (refreshSoon) refreshSoon();
  };
})();
