"use strict";
// 2% off items over 17 units for silver customers with express shipping.
module.exports = {
  id: "R085-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 17 && order.campaign === "c85",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
