package dev.jharness.cli;

/** Spec 111: why dictation can't go on, as a short reason for the event and a message for the user. */
final class DictationException extends Exception {

    private static final long serialVersionUID = 1L;

    /** For {@code dictation.failed}: {@code no-device}, {@code no-permission}, {@code no-whisper}, {@code no-model}, ... */
    final String reason;

    DictationException(String reason, String message) {
        super(message);
        this.reason = reason;
    }
}
