"use strict";
// 6% off items over 19 units for silver customers with express shipping.
module.exports = {
  id: "R061-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 19 && order.campaign === "c61",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
