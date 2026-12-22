"use strict";
// 2% off items over 20 units for gold customers with pickup shipping.
module.exports = {
  id: "R218-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 20 && order.campaign === "c218",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
