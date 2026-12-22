"use strict";
// 5% off items over 21 units for silver customers with express shipping.
module.exports = {
  id: "R193-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 21 && order.campaign === "c193",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
