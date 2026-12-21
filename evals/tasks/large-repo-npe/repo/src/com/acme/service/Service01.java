package com.acme.service;

import com.acme.model.Item01;

/** Prices item 1. */
public final class Service01 {
    private Service01() {
    }

    public static long price(Item01 item, int qty) {
        return item.cents() * qty;
    }
}
