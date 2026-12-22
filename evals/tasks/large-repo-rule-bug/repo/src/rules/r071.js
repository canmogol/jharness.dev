"use strict";
// 2% off items over 16 units for platinum customers with pickup shipping.
module.exports = {
  id: "R071-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 16 && order.campaign === "c71",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
