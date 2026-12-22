package com.acme.service;

import com.acme.model.Item21;

/** Prices item 21. */
public final class Service21 {
    private Service21() {
    }

    public static long price(Item21 item, int qty) {
        return item.cents() * qty;
    }
}
