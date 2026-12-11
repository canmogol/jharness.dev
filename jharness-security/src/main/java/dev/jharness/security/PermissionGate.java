package dev.jharness.security;

/**
 * Every {@code api} call passes this gate before it runs (constitution Article II). Implementations
 * may block while asking the user; the watchdog does not count that time (D-003).
 */
@FunctionalInterface
public interface PermissionGate {

    Decision decide(Operation op);

    /**
     * A refusal that needs no question (a narrowed agent's tools, a plugin's manifest, plan mode for a plugin), or null.
     * Asked before any work an {@code api} method does ahead of {@link #decide}, such as loading submitted code to check it;
     * it asks no one and counts nothing.
     */
    default Decision precheck(Operation op) {
        return null;
    }

    /** A gate that decides with {@code outer} and prechecks with {@code inner}, for wrappers that only add to a decision. */
    static PermissionGate around(PermissionGate inner, PermissionGate outer) {
        return new PermissionGate() {
            @Override
            public Decision decide(Operation op) {
                return outer.decide(op);
            }

            @Override
            public Decision precheck(Operation op) {
                return inner.precheck(op);
            }
        };
    }

    /** Allows everything; for tests only. */
    static PermissionGate allowAll() {
        return op -> Decision.allow("test gate");
    }
}
