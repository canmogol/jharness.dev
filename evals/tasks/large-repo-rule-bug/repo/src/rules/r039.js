"use strict";
// 5% off items over 10 units for platinum customers with standard shipping.
module.exports = {
  id: "R039-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 10 && order.campaign === "c39",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
