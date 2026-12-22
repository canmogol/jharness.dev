"use strict";
// 2% off items over 16 units for gold customers with standard shipping.
module.exports = {
  id: "R162-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 16 && order.campaign === "c162",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
