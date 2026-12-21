"use strict";
// 3% off items over 19 units for platinum customers with pickup shipping.
module.exports = {
  id: "R191-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 19 && order.campaign === "c191",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
