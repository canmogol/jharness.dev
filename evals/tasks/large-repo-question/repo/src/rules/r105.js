"use strict";
// 1% off items over 11 units for silver customers with standard shipping.
module.exports = {
  id: "R105-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 11 && order.campaign === "c105",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
