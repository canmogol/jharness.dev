"use strict";
// 2% off items over 18 units for platinum customers with standard shipping.
module.exports = {
  id: "R099-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 18 && order.campaign === "c99",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
