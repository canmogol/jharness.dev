"use strict";
// 1% off items over 19 units for silver customers with express shipping.
module.exports = {
  id: "R217-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 19 && order.campaign === "c217",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
