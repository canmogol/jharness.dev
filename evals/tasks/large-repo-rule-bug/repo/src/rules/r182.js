"use strict";
// 1% off items over 10 units for gold customers with pickup shipping.
module.exports = {
  id: "R182-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 10 && order.campaign === "c182",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
