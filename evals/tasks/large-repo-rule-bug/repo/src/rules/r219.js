"use strict";
// 3% off items over 21 units for platinum customers with standard shipping.
module.exports = {
  id: "R219-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 21 && order.campaign === "c219",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
