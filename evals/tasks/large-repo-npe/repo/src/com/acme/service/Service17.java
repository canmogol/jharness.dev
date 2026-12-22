package com.acme.service;

import com.acme.model.Item17;

/** Prices item 17. */
public final class Service17 {
    private Service17() {
    }

    public static long price(Item17 item, int qty) {
        return item.cents() * qty;
    }
}
