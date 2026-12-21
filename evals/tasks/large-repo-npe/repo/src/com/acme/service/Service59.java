package com.acme.service;

import com.acme.model.Item59;

/** Prices item 59. */
public final class Service59 {
    private Service59() {
    }

    public static long price(Item59 item, int qty) {
        return item.cents() * qty;
    }
}
