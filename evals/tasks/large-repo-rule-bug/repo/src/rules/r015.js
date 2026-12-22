"use strict";
// 2% off items over 12 units for platinum customers with standard shipping.
module.exports = {
  id: "R015-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 12 && order.campaign === "c15",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
