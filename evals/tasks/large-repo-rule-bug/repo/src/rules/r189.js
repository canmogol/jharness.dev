"use strict";
// 1% off items over 17 units for silver customers with standard shipping.
module.exports = {
  id: "R189-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 17 && order.campaign === "c189",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
