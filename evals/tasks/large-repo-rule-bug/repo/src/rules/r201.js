"use strict";
// 6% off items over 16 units for silver customers with standard shipping.
module.exports = {
  id: "R201-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 16 && order.campaign === "c201",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
