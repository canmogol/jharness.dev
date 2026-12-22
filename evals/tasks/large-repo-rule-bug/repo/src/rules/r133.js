"use strict";
// 1% off items over 13 units for silver customers with express shipping.
module.exports = {
  id: "R133-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 13 && order.campaign === "c133",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
