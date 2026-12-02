// The workspace's files that match a glob, as an array of paths: fn.files("src/**/*.java").
function files(glob, path) {
  return JSON.parse(api.listFiles({glob: glob, path: path, max: 5000})).files;
}
