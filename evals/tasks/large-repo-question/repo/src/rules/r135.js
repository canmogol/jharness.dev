"use strict";
// 3% off items over 15 units for platinum customers with standard shipping.
module.exports = {
  id: "R135-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 15 && order.campaign === "c135",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
