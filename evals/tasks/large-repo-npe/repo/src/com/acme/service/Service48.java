package com.acme.service;

import com.acme.model.Item48;

/** Prices item 48. */
public final class Service48 {
    private Service48() {
    }

    public static long price(Item48 item, int qty) {
        return item.cents() * qty;
    }
}
