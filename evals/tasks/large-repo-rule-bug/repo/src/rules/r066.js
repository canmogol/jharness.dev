"use strict";
// 4% off items over 11 units for gold customers with standard shipping.
module.exports = {
  id: "R066-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 11 && order.campaign === "c66",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
