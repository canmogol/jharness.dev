"use strict";
// 2% off items over 21 units for gold customers with pickup shipping.
module.exports = {
  id: "R050-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 21 && order.campaign === "c50",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
