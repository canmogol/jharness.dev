package dev.jharness.security;

import java.util.Locale;

/** D-041; spec 069 renamed {@code bypass} to {@code auto}. */
public enum PermissionMode {
    ASK,
    ACCEPT_EDITS,
    PLAN,
    AUTO;

    /** From the settings value: {@code ask}, {@code accept-edits}, {@code plan} or {@code auto} (was {@code bypass}; spec 069). */
    public static PermissionMode of(String setting) {
        return valueOf(setting.toUpperCase(Locale.ROOT).replace('-', '_'));
    }

    /** The settings value: {@code ask}, {@code accept-edits}, {@code plan} or {@code auto}. */
    public String wire() {
        return name().toLowerCase(Locale.ROOT).replace('_', '-');
    }

    /** How much runs without asking (spec 069): plan 0, ask 1, accept-edits 2, auto 3. */
    public int looseness() {
        return switch (this) {
            case PLAN -> 0;
            case ASK -> 1;
            case ACCEPT_EDITS -> 2;
            case AUTO -> 3;
        };
    }

    /** The stricter of two modes (spec 069): a subagent's mode never loosens the session's. */
    public static PermissionMode stricter(PermissionMode a, PermissionMode b) {
        if (a == null) {
            return b;
        }
        if (b == null) {
            return a;
        }
        return a.looseness() <= b.looseness() ? a : b;
    }
}
