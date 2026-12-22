"use strict";
// 4% off items over 22 units for silver customers with standard shipping.
module.exports = {
  id: "R129-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 22 && order.campaign === "c129",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
