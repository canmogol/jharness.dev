// Helpers for the release-notes skill. JHarness defines them before every block after api.skill("release-notes").

/** The commits after `ref` (or the last 30 without one), newest first, as [{hash, subject}]. */
function commitsSince(ref) {
  const q = ref ? {op: "log", oneline: true, rev: ref + "..HEAD", max: 500} : {op: "log", oneline: true, max: 30};
  return JSON.parse(api.git(q)).output.split("\n")
    .filter(l => l.trim())
    .map(l => ({hash: l.slice(0, l.indexOf(" ")), subject: l.slice(l.indexOf(" ") + 1)}));
}
