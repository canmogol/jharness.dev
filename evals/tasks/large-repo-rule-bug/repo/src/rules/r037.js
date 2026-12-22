"use strict";
// 3% off items over 21 units for silver customers with express shipping.
module.exports = {
  id: "R037-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 21 && order.campaign === "c37",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
