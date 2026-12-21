"use strict";
// 5% off items over 12 units for gold customers with pickup shipping.
module.exports = {
  id: "R158-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 12 && order.campaign === "c158",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
