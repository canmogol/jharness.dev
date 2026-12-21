"use strict";
// 7% off items over 11 units for silver customers with pickup shipping.
module.exports = {
  id: "R209-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 11 && order.campaign === "c209",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
