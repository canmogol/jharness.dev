package com.acme.service;

import com.acme.model.Item45;

/** Prices item 45. */
public final class Service45 {
    private Service45() {
    }

    public static long price(Item45 item, int qty) {
        return item.cents() * qty;
    }
}
