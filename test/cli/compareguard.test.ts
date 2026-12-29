// The comparison with the original's program (compare/tui) starts nothing for a case that could reach a server: the original takes its keys from the user's own
// home when it isn't told otherwise, and once used them.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { abroad, alike, made, refusal, Runs, type Case, type Rest } from "../../compare/tui/program.ts";
import { cleanUp, file, Gen, temp } from "../support/help.ts";

afterEach(cleanUp);
const good = made(new Gen(1)), model = (o: object): Case => ({ ...good, settings: { ...good.settings, models: { m: { provider: "anthropic", model: "m",
  baseUrl: "http://127.0.0.1:1", apiKeyEnv: "JHC_NO_SUCH_KEY", ...o } } } });
const bad: Record<string, Case> = {
  "the usual server": abroad(good),
  "another host": model({ baseUrl: "https://api.example.invalid" }),
  "a host that starts like the right one": model({ baseUrl: "http://127.0.0.1.example.invalid" }),
  "a longer port": model({ baseUrl: "http://127.0.0.1:11434/v1" }),
  "a name before the host": model({ baseUrl: "http://127.0.0.1:1@example.invalid/" }),
  "a real key's name": model({ apiKeyEnv: "ANTHROPIC_API_KEY" }),
  "another setting": { ...good, settings: { ...good.settings, mcp: { servers: { s: { url: "http://127.0.0.1:1" } } } } },
  "a proxy": { ...good, env: { HTTPS_PROXY: "http://127.0.0.1:1" } },
  "another argument": { ...good, args: ["--home"] },
  "an address in a reply": { ...good, replies: [{ reply: "```js\napi.fetch('https://example.invalid/x')\n```" }] },
  "an address that is typed": { ...good, steps: [{ type: "see http://example.invalid" }] },
  "a repository": { ...good, steps: [{ type: "clone git@example.invalid:a/b" }] },
};
describe("compare/tui", () => {
  test("its own cases may run", () => { const g = new Gen(7); for (let i = 0; i < 500; i++) expect(refusal(made(g))).toBeNull(); });
  test("a case that names anything else is refused on both sides, before anything starts", async () => {
    const at = temp(), ran = join(at, "ran"), program = file(join(at, "program"), `#!/bin/sh\necho ran > '${ran}'\n`),
      runs = new Runs("jhc-guard-" + process.pid);
    chmodSync(program, 0o700);
    for (const [what, c] of Object.entries(bad)) {
      expect(refusal(c), what).not.toBeNull();
      for (const name of ["o", "p"] as const) await expect(runs.run(c, "guard" + process.pid, { name, program }), `${what}, ${name}`).rejects.toThrow(
        "this case may not run");
    }
    expect(existsSync(ran)).toBe(false);
    expect(readdirSync("/tmp").filter(f => f.startsWith(`jhc-guard${process.pid}`)), "not even its folder was made").toEqual([]);
  });
  test("a screen that lost its text is not alike, however it was resized", () => {
    const c: Case = { ...good, rows: 6, steps: [{ size: [40, 6] }], settings: { ui: {} } }, rest = (...l: string[]): Rest => ({ lines: l.join("\n"),
      plain: l.join("\n"), cursor: "0,0" });
    const whole = rest("a", "b", "c", "─────", "> ", "status"), alikes = (o: Rest): boolean => alike(c, 1, whole, o) && alike(c, 1, o, whole);
    expect(alikes(rest("b", "c", "─────", "", "> ", "status")), "one row went off the top for an empty one").toBe(true);
    const apart = rest("a", "", "", "", "> ", "status");
    expect(alike(c, 1, apart, rest("", "", "", "> ", "", "status")), "with empty rows under it").toBe(true);
    expect(alike(c, 1, apart, rest("", "", "", "", "> ", "status")), "nothing moved").toBe(false);
    expect(alikes(rest("", "", "", "", "", ""))).toBe(false);
    expect(alikes(rest("", "", "", "", "", "status")), "only the last row").toBe(false);
    expect(alikes(rest("", "", "", "", "> ", "status"))).toBe(false);
    expect(alikes(rest("a", "b", "", "─────", "> ", "status")), "a row in the middle").toBe(false);
    expect(alike(c, 1, rest(""), rest("")), "both of them").toBe(false);
  });
});
