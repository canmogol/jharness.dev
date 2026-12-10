// An example plugin (spec 128). Copy the folder to ~/.jharness/plugins/ (yours) or a project's .jharness/plugins/.
// It runs in its own sandbox on the events plugin.json names, calls only the api methods it lists under "tools",
// and returns what to show. It can't send anything to the agent: an action with "send" only fills your input.

// The branch, from git status; "no git" outside a repository.
function branch() {
  try {
    const r = JSON.parse(api.git({op: "status"}));
    const m = /On branch (\S+)/.exec(r.output || "");
    return r.exitCode === 0 ? (m ? m[1] : "detached") : "no git";
  } catch (e) {
    return "no git";
  }
}

function show(state) {
  const n = state.changed.length;
  return {
    state,
    display: {
      line: state.branch + " · " + n + (n === 1 ? " file" : " files") + " changed",
      badge: n ? String(n) : "",
      rows: state.changed.slice(-20).map(p => ({text: p, tone: "accent"})),
    },
    actions: [
      {id: "review", label: "Review changes", send: "Review the files changed in this session and summarize what changed: " + state.changed.join(", ")},
      {id: "refresh", label: "Refresh"},
    ],
  };
}

// The events since the last run, oldest first, and the state the last run returned (null at first).
function onEvents(events, state) {
  const s = state || {changed: [], branch: ""};
  for (const e of events) {
    if (e.type === "file.changed" && !s.changed.includes(e.path)) s.changed.push(e.path);
  }
  if (events.some(e => e.type === "turn.completed") || !s.branch) s.branch = branch();
  return show(s);
}

// The user picked an action without "send".
function onAction(id, state) {
  const s = state || {changed: [], branch: ""};
  if (id === "refresh") s.branch = branch();
  return show(s);
}
