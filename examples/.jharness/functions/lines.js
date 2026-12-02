// A text file's lines, as an array of strings: fn.lines("README.md").slice(0, 10).
function lines(path) {
  const text = api.readFile(path);
  return text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
}
