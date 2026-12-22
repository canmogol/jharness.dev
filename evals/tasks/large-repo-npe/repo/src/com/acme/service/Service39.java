package com.acme.service;

import com.acme.model.Item39;

/** Prices item 39. */
public final class Service39 {
    private Service39() {
    }

    public static long price(Item39 item, int qty) {
        return item.cents() * qty;
    }
}
