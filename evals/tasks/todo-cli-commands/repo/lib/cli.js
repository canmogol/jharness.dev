"use strict";

// Runs one command against a store; returns the lines to print.
function run(args, store) {
  const [cmd, ...rest] = args;
  if (cmd === "add") {
    return ["added " + store.add(rest.join(" "))];
  }
  if (cmd === "list") {
    return store.all().map((it) => it.n + " " + it.text);
  }
  throw new Error("unknown command " + cmd);
}

module.exports = { run };
