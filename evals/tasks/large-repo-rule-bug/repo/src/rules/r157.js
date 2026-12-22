"use strict";
// 4% off items over 11 units for silver customers with express shipping.
module.exports = {
  id: "R157-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 11 && order.campaign === "c157",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
