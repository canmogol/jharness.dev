"use strict";
// 3% off items over 19 units for silver customers with standard shipping.
module.exports = {
  id: "R009-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 19 && order.campaign === "c9",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
