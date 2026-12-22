"use strict";
// 3% off items over 14 units for gold customers with standard shipping.
module.exports = {
  id: "R030-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 14 && order.campaign === "c30",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
