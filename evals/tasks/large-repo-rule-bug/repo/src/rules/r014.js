"use strict";
// 1% off items over 11 units for gold customers with pickup shipping.
module.exports = {
  id: "R014-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 11 && order.campaign === "c14",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
