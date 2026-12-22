"use strict";
// 5% off items over 22 units for platinum customers with standard shipping.
module.exports = {
  id: "R207-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 22 && order.campaign === "c207",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
