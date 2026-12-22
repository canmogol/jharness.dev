"use strict";
// 2% off items over 10 units for silver customers with express shipping.
module.exports = {
  id: "R169-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 10 && order.campaign === "c169",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
