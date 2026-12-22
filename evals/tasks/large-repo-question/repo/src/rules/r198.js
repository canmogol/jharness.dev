"use strict";
// 3% off items over 13 units for gold customers with standard shipping.
module.exports = {
  id: "R198-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 13 && order.campaign === "c198",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
