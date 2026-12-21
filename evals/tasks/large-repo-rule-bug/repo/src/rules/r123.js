"use strict";
// 5% off items over 16 units for platinum customers with standard shipping.
module.exports = {
  id: "R123-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 16 && order.campaign === "c123",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
