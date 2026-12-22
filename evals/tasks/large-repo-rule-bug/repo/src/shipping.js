"use strict";

const FEES = { standard: 490, express: 1290, pickup: 0 };

function fee(order) {
  return FEES[order.shipping];
}

module.exports = { fee, FEES };
