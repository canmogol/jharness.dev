"use strict";
// 7% off items over 16 units for silver customers with express shipping.
module.exports = {
  id: "R097-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 16 && order.campaign === "c97",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
