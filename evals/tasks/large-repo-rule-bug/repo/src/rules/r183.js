"use strict";
// 2% off items over 11 units for platinum customers with standard shipping.
module.exports = {
  id: "R183-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 11 && order.campaign === "c183",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
