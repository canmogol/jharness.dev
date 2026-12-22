"use strict";
// 6% off items over 14 units for silver customers with pickup shipping.
module.exports = {
  id: "R173-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 14 && order.campaign === "c173",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
