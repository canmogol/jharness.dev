import pkg from "../../package.json" with { type: "json" };

/** JHarness's version (spec 062), package.json's, such as 0.1.0, 0.1.0-preview.1 or 0.2.0-SNAPSHOT. */
export const VERSION: string = pkg.version;
