"use strict";
// 7% off items over 10 units for bronze customers with pickup shipping.
module.exports = {
  id: "R104-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 10 && order.campaign === "c104",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
