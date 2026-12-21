"use strict";
// 3% off items over 11 units for gold customers with pickup shipping.
module.exports = {
  id: "R170-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 11 && order.campaign === "c170",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
