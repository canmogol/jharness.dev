"use strict";
// 4% off items over 15 units for silver customers with standard shipping.
module.exports = {
  id: "R213-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 15 && order.campaign === "c213",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
