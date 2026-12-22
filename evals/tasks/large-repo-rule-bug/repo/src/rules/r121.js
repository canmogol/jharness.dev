"use strict";
// 3% off items over 14 units for silver customers with express shipping.
module.exports = {
  id: "R121-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 14 && order.campaign === "c121",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
