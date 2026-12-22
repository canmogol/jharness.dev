"use strict";

class Store {
  constructor() {
    this.items = [];
  }

  add(text) {
    this.items.push({ text, done: false });
    return this.items.length;
  }

  all() {
    return this.items.map((it, i) => ({ n: i + 1, ...it }));
  }
}

module.exports = { Store };
