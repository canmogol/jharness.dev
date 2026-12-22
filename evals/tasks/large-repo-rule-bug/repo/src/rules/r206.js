"use strict";
// 4% off items over 21 units for gold customers with pickup shipping.
module.exports = {
  id: "R206-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 21 && order.campaign === "c206",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
