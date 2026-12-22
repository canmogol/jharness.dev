"use strict";
// 4% off items over 17 units for gold customers with standard shipping.
module.exports = {
  id: "R150-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 17 && order.campaign === "c150",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
