"use strict";
// 5% off items over 15 units for silver customers with express shipping.
module.exports = {
  id: "R109-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 15 && order.campaign === "c109",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
