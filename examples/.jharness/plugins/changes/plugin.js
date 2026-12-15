// An example plugin (spec 128): copy the folder to ~/.jharness/plugins/ or a project's .jharness/plugins/.
// Each function returns a result; every field is optional:
//   state   - any JSON, given back on the next run
//   display - {line, badge, rows}: the row under the input, and the browser pane's section
//   emit    - events of type plugin.changes.*, stamped by the host
//   actions - picked by the user; "send" only fills the user's input, nothing reaches the agent

// One api call, listed under "tools": it goes through the permission gate like the agent's.
function branch() {
  try {
    const r = JSON.parse(api.git({op: "status"}));
    if (r.exitCode !== 0) return "no git";
    // Porcelain status: "## main...origin/main [ahead 1]", "## No commits yet on main", "## HEAD (no branch)".
    const m = /^## (?:No commits yet on )?(\S+?)(?:\.\.\.|\s|$)/m.exec(r.output);
    return !m || m[1] === "HEAD" ? "detached" : m[1];
  } catch (e) {
    return "no git"; // refused, or plan mode
  }
}

function show(s) {
  const n = s.changed.length;
  return {state: s,
    display: {line: s.branch + " · " + n + (n === 1 ? " file" : " files") + " changed", badge: n ? String(n) : "",
      rows: s.changed.slice(-20).map(p => ({text: p, tone: "accent"}))},
    actions: [{id: "review", label: "Review changes", send: "Review the changed files: " + s.changed.join(", ")},
      {id: "refresh", label: "Refresh"}]};
}

// init(ctx): at start and when turned back on; ctx has name and scope.
function init(ctx) { return show({changed: [], branch: branch()}); }

// onEvents(events, state): the events plugin.json names, since the last run, oldest first.
function onEvents(events, s) {
  for (const e of events) if (e.type === "file.changed" && !s.changed.includes(e.path)) s.changed.push(e.path);
  return Object.assign(show(s), {emit: [{type: "plugin.changes.count", files: s.changed.length}]});
}

// onAction(id, state): the user picked an action without "send".
function onAction(id, s) {
  if (id === "refresh") s.branch = branch();
  return show(s);
}
