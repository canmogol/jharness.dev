package com.acme.service;

import com.acme.model.Item54;

/** Prices item 54. */
public final class Service54 {
    private Service54() {
    }

    public static long price(Item54 item, int qty) {
        return item.cents() * qty;
    }
}
