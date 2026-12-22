"use strict";
// 1% off items over 20 units for silver customers with express shipping.
module.exports = {
  id: "R049-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 20 && order.campaign === "c49",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
