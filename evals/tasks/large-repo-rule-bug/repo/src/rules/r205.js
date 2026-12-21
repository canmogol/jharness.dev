"use strict";
// 3% off items over 20 units for silver customers with express shipping.
module.exports = {
  id: "R205-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 20 && order.campaign === "c205",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
