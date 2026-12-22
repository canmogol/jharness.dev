"use strict";
// 3% off items over 18 units for gold customers with pickup shipping.
module.exports = {
  id: "R086-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 18 && order.campaign === "c86",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
