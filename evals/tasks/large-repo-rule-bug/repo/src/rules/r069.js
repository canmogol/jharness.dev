"use strict";
// 7% off items over 14 units for silver customers with standard shipping.
module.exports = {
  id: "R069-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 14 && order.campaign === "c69",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
