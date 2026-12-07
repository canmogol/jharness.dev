package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.Locale;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Spec 102, AC-03: a mode is an identifier, not the user's text, so its case changes never follow the system's
 * locale. With a Turkish locale, {@code "accept-edits".toUpperCase()} is {@code "ACCEPT-EDİTS"} (a dotted capital
 * I), which matched no mode, and {@code "ACCEPT_EDITS".toLowerCase()} is {@code "accept_edıts"}.
 */
class PermissionModeTest {

    private Locale before;

    @BeforeEach
    void turkish() {
        before = Locale.getDefault();
        Locale.setDefault(Locale.forLanguageTag("tr-TR"));
    }

    @AfterEach
    void restore() {
        Locale.setDefault(before);
    }

    @Test
    void everyModeReadsAndWritesInATurkishLocale() {
        for (PermissionMode m : PermissionMode.values()) {
            assertEquals(m, PermissionMode.of(m.wire()), m.name());
        }
        assertEquals("accept-edits", PermissionMode.ACCEPT_EDITS.wire());
        assertEquals(PermissionMode.ACCEPT_EDITS, PermissionMode.of("accept-edits"));
    }
}
