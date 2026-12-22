"use strict";
// 6% off items over 17 units for silver customers with standard shipping.
module.exports = {
  id: "R033-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 17 && order.campaign === "c33",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
