"use strict";
// 1% off items over 14 units for platinum customers with standard shipping.
module.exports = {
  id: "R147-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 14 && order.campaign === "c147",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
