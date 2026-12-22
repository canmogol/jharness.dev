"use strict";
// 5% off items over 20 units for platinum customers with pickup shipping.
module.exports = {
  id: "R179-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 20 && order.campaign === "c179",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
