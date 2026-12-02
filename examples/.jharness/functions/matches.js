// Lines that match a regular expression, as [{path, line, text}]; paths narrows them: fn.matches("TODO", fn.files("*.java")).
function matches(pattern, paths) {
  const all = JSON.parse(api.grep({pattern: pattern, max: 5000})).matches;
  if (paths === undefined) {
    return all;
  }
  const keep = new Set(paths);
  return all.filter(m => keep.has(m.path));
}
