"use strict";
// Text and price helpers used across the app.

function slugify(s) {
  return s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function titleCase(s) {
  return s.split(" ").map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w)).join(" ");
}

function formatPrice(cents) {
  return (cents / 100).toFixed(2) + " EUR";
}

function parsePrice(text) {
  const m = /^(\d+)(?:\.(\d{2}))? EUR$/.exec(text.trim());
  if (!m) throw new Error("not a price: " + text);
  return Number(m[1]) * 100 + Number(m[2] || 0);
}

module.exports = { slugify, titleCase, formatPrice, parsePrice };
