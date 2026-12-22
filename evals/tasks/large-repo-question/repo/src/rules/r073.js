"use strict";
// 4% off items over 18 units for silver customers with express shipping.
module.exports = {
  id: "R073-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 18 && order.campaign === "c73",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
