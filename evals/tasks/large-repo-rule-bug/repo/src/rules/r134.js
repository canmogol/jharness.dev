"use strict";
// 2% off items over 14 units for gold customers with pickup shipping.
module.exports = {
  id: "R134-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 14 && order.campaign === "c134",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
