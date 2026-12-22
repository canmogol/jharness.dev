"use strict";
// 1% off items over 19 units for gold customers with standard shipping.
module.exports = {
  id: "R126-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 19 && order.campaign === "c126",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
