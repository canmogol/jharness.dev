"use strict";
// 1% off items over 17 units for gold customers with pickup shipping.
module.exports = {
  id: "R098-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 17 && order.campaign === "c98",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
