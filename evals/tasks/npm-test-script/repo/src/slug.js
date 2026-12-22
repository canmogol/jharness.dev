"use strict";

// URL slugs: lowercase words joined by dashes.
function slug(title) {
  return title.toLowerCase().split(" ").join("-");
}

module.exports = { slug };
