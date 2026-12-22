package com.acme.service;

import com.acme.model.Item08;

/** Prices item 8. */
public final class Service08 {
    private Service08() {
    }

    public static long price(Item08 item, int qty) {
        return item.cents() * qty;
    }
}
