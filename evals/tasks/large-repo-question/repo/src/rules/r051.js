"use strict";
// 3% off items over 22 units for platinum customers with standard shipping.
module.exports = {
  id: "R051-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 22 && order.campaign === "c51",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
