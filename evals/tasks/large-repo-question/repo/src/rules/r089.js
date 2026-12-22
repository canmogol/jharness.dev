"use strict";
// 6% off items over 21 units for silver customers with pickup shipping.
module.exports = {
  id: "R089-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 21 && order.campaign === "c89",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
