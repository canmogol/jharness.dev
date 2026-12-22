"use strict";
// 5% off items over 13 units for silver customers with standard shipping.
module.exports = {
  id: "R081-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 13 && order.campaign === "c81",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
