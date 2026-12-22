"use strict";
// 5% off items over 19 units for gold customers with pickup shipping.
module.exports = {
  id: "R074-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 19 && order.campaign === "c74",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
