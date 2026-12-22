"use strict";
// 4% off items over 15 units for gold customers with pickup shipping.
module.exports = {
  id: "R122-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 15 && order.campaign === "c122",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
