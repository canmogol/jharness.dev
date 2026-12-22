"use strict";
// 7% off items over 10 units for silver customers with express shipping.
module.exports = {
  id: "R013-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 10 && order.campaign === "c13",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
