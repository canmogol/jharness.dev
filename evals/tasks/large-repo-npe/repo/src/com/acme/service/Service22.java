package com.acme.service;

import com.acme.model.Item22;

/** Prices item 22. */
public final class Service22 {
    private Service22() {
    }

    public static long price(Item22 item, int qty) {
        return item.cents() * qty;
    }
}
