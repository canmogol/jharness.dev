package com.acme.service;

import com.acme.model.Item05;

/** Prices item 5. */
public final class Service05 {
    private Service05() {
    }

    public static long price(Item05 item, int qty) {
        return item.cents() * qty;
    }
}
