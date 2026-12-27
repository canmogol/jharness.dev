/** The environment JHarness was started with: the one place that reads it, so every variable it depends on is found here. */
export const all = (): Readonly<Record<string, string | undefined>> => process.env;
export const get = (name: string): string | undefined => process.env[name];
