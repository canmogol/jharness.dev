package com.acme.service;

import com.acme.model.Item51;

/** Prices item 51. */
public final class Service51 {
    private Service51() {
    }

    public static long price(Item51 item, int qty) {
        return item.cents() * qty;
    }
}
