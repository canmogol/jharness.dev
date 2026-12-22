package com.acme.service;

import com.acme.model.Item58;

/** Prices item 58. */
public final class Service58 {
    private Service58() {
    }

    public static long price(Item58 item, int qty) {
        return item.cents() * qty;
    }
}
