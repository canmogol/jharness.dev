package com.acme.service;

import com.acme.model.Item27;

/** Prices item 27. */
public final class Service27 {
    private Service27() {
    }

    public static long price(Item27 item, int qty) {
        return item.cents() * qty;
    }
}
