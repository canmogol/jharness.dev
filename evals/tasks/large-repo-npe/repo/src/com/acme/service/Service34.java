package com.acme.service;

import com.acme.model.Item34;

/** Prices item 34. */
public final class Service34 {
    private Service34() {
    }

    public static long price(Item34 item, int qty) {
        return item.cents() * qty;
    }
}
