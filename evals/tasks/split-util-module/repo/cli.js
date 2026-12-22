"use strict";
const { parsePrice } = require("./lib/util");
const { productLine } = require("./app");

function main(argv) {
  return productLine(argv[0], parsePrice(argv[1]));
}

if (require.main === module) console.log(main(process.argv.slice(2)));
module.exports = { main };
