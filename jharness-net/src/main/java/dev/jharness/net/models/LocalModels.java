package dev.jharness.net.models;

import java.util.List;
import java.util.Optional;

/** The models JHarness can download (spec 075, D-108): Laya only, for the local action reviewer. */
public final class LocalModels {

    /** Laya Q8_0 at a fixed Hugging Face revision; the checksum is the one ModelJars 0.1.81 qualifies (spec 074). */
    public static final LocalModel LAYA = new LocalModel("laya", "laya-q8_0.gguf",
            "https://huggingface.co/ggml-org/Laya-GGUF/resolve/845f314dd047fc2444a5289a4d50c1e1d59e27e1/Laya-Q8_0.gguf",
            "c06528c5746d3bb8baa72a27938be95abbfd0b226f8471e8a9e365ed0bb066d2", 449_397_600L, "Apache-2.0",
            "https://huggingface.co/ggml-org/Laya-GGUF",
            "Laya Q8_0, a ModernBERT decision model (421M parameters), for the local action reviewer");

    /**
     * The allow rules a download needs in the user's network rules file: Hugging Face, and its CDN, where
     * {@code resolve} URLs redirect (such as {@code us.aws.cdn.hf.co}).
     */
    public static final List<String> HOSTS = List.of("huggingface.co", "*.hf.co");

    private LocalModels() {}

    public static List<LocalModel> all() {
        return List.of(LAYA);
    }

    public static Optional<LocalModel> find(String name) {
        return all().stream().filter(m -> m.name().equals(name)).findFirst();
    }
}
