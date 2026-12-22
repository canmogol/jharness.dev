package com.acme.service;

import com.acme.model.Item23;

/** Prices item 23. */
public final class Service23 {
    private Service23() {
    }

    public static long price(Item23 item, int qty) {
        return item.cents() * qty;
    }
}
