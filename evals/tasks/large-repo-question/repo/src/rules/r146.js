"use strict";
// 7% off items over 13 units for gold customers with pickup shipping.
module.exports = {
  id: "R146-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 13 && order.campaign === "c146",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
