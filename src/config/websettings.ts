// The web section (spec 100, D-133): how /view is reached from other devices through Tailscale Serve.
import { fail, section } from "./check.ts";
import { isText, isWhole, type Node, write } from "./jsonread.ts";

export interface WebSettings {
  /** The viewer's port on 127.0.0.1; 0 for any free port. A fixed one keeps a `tailscale serve` mapping valid across runs. */
  readonly port: number;
  /** The path the session is served at, such as /my-website, or null for one made from the workspace folder's name. */
  readonly path: string | null;
  /** The host names the viewer answers besides 127.0.0.1, set by the user only. With any, it is reached from other devices. */
  readonly hosts: readonly string[];
}
const HOST = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/, PATH = /^(\/[A-Za-z0-9._~-]+){1,8}$/, MAX_HOSTS = 8;
export const DEFAULTS: WebSettings = { port: 0, path: null, hosts: [] };

/** The path the session is served at: the set one, or the folder's name with every character a path can't carry as '-'. */
export function pathFor(w: WebSettings, folderName: string): string {
  return w.path ?? "/" + (folderName.toLowerCase().replace(/[^a-z0-9._~-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60) || "jharness");
}

export function parse(n: Node | undefined, source: string): WebSettings {
  let { port, path } = DEFAULTS;
  const hosts: string[] = [];
  for (const [key, v] of section(n, source, "web") ?? []) {
    const where = `${source}: web.${key}`;
    switch (key) {
      case "port":
        if (!isWhole(v) || v !== 0n && (v < 1024 || v > 65535)) fail(`${where}=${write(v)}: expected 0 (any free port) or 1024 to 65535`);
        port = Number(v);
        break;
      case "path": path = isText(v) && PATH.test(v) ? v : fail(`${where}=${write(v)}: expected a path such as "/my-website" (letters, digits, . _ ~ -; no trailing /)`); break;
      case "hosts":
        if (!Array.isArray(v) || v.length > MAX_HOSTS) fail(`${where}: expected a list of at most ${MAX_HOSTS} host names`);
        for (const h of v) {
          const name = isText(h) ? h.toLowerCase() : "";
          if (!HOST.test(name) || name.length > 253 || name.endsWith(".localhost")) fail(`${where}: ${write(h)} is not a host name such as "mac-mini.tail1a2b3.ts.net"`);
          if (!hosts.includes(name)) hosts.push(name);
        }
        break;
      default: fail(where + " is not a known setting (known: port, path, hosts)");
    }
  }
  return { port, path, hosts };
}
