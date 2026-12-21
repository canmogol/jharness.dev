"use strict";
// 7% off items over 12 units for silver customers with pickup shipping.
module.exports = {
  id: "R041-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 12 && order.campaign === "c41",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
