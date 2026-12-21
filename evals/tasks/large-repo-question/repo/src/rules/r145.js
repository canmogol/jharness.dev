"use strict";
// 6% off items over 12 units for silver customers with express shipping.
module.exports = {
  id: "R145-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 12 && order.campaign === "c145",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
