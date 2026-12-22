"use strict";
// 5% off items over 22 units for silver customers with express shipping.
module.exports = {
  id: "R025-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 22 && order.campaign === "c25",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
