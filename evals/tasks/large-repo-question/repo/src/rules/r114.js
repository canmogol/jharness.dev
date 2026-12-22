"use strict";
// 3% off items over 20 units for gold customers with standard shipping.
module.exports = {
  id: "R114-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 20 && order.campaign === "c114",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
