"use strict";
// 3% off items over 13 units for platinum customers with pickup shipping.
module.exports = {
  id: "R107-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 13 && order.campaign === "c107",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
