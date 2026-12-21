"use strict";
// 2% off items over 10 units for gold customers with standard shipping.
module.exports = {
  id: "R078-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 10 && order.campaign === "c78",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
