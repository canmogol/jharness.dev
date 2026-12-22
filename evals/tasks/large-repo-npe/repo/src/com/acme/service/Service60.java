package com.acme.service;

import com.acme.model.Item60;

/** Prices item 60. */
public final class Service60 {
    private Service60() {
    }

    public static long price(Item60 item, int qty) {
        return item.cents() * qty;
    }
}
