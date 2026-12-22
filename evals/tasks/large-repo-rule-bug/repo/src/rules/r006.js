"use strict";
// 7% off items over 16 units for gold customers with standard shipping.
module.exports = {
  id: "R006-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 16 && order.campaign === "c6",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
