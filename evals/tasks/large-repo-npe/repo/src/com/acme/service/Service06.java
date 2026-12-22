package com.acme.service;

import com.acme.model.Item06;

/** Prices item 6. */
public final class Service06 {
    private Service06() {
    }

    public static long price(Item06 item, int qty) {
        return item.cents() * qty;
    }
}
