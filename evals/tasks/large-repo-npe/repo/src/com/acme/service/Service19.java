package com.acme.service;

import com.acme.model.Item19;

/** Prices item 19. */
public final class Service19 {
    private Service19() {
    }

    public static long price(Item19 item, int qty) {
        return item.cents() * qty;
    }
}
