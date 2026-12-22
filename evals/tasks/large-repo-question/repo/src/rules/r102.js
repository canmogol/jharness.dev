"use strict";
// 5% off items over 21 units for gold customers with standard shipping.
module.exports = {
  id: "R102-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 21 && order.campaign === "c102",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
