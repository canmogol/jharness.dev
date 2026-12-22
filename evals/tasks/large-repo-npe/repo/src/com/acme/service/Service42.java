package com.acme.service;

import com.acme.model.Item42;

/** Prices item 42. */
public final class Service42 {
    private Service42() {
    }

    public static long price(Item42 item, int qty) {
        return item.cents() * qty;
    }
}
