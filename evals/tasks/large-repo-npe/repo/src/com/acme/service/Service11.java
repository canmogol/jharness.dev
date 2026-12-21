package com.acme.service;

import com.acme.model.Item11;

/** Prices item 11. */
public final class Service11 {
    private Service11() {
    }

    public static long price(Item11 item, int qty) {
        return item.cents() * qty;
    }
}
