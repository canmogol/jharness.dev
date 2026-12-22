package com.acme.service;

import com.acme.model.Item56;

/** Prices item 56. */
public final class Service56 {
    private Service56() {
    }

    public static long price(Item56 item, int qty) {
        return item.cents() * qty;
    }
}
