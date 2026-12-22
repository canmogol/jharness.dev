"use strict";
// The shipping service.
const port = Number(process.env["SHIP_" + "PORT"] || 8082);

module.exports = { port };
