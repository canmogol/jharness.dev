package dev.jharness.net.forge;

/**
 * Spec 172: the pull request to open, as {@code api.git({op: "pr"})} asked for it; names are checked by
 * {@code GitOperations.pullRequest}.
 *
 * @param body the description, or null
 */
public record Proposal(String title, String body, String base, String head, boolean draft) {}
