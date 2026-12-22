"use strict";
// 3% off items over 16 units for silver customers with pickup shipping.
module.exports = {
  id: "R149-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 16 && order.campaign === "c149",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
