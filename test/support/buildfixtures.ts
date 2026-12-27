import { createServer as http, type RequestListener, type Server } from "node:http";
import { createServer as https } from "node:https";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { BODY } from "./testproxy.ts";
import { dir, file } from "./help.ts";
import { host } from "./sandbox.ts";

/** An npm registry with jh-dep and jh-tool 1.0.0, whose install scripts write `marker`. Give its address to `use` once it is known. */
export class Registry {
  readonly #routes = new Map<string, Uint8Array | string>();
  readonly #server: Server;
  private constructor(tls: { key: Buffer; cert: Buffer } | null) {
    const answer: RequestListener = (q, a) => {
      // A plain request to a proxy names the whole address.
      const body = this.#routes.get(decodeURIComponent(new URL(q.url!, "http://x").pathname));
      a.writeHead(body === undefined ? 404 : 200, { "Content-Type": typeof body === "string" ? "application/json" : "application/octet-stream" }).end(body
        ?? "{}");
    };
    this.#server = tls ? https(tls, answer) : http(answer);
  }
  /** @param ca where its certificate goes, for https */
  static async open(tmp: string, marker: string, ca: string | null = null): Promise<Registry> {
    if (ca !== null) {
      await host(tmp, "/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", tmp + "/key.pem", "-out", ca, "-days", "2", "-subj",
        "/CN=127.0.0.1", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1");
    }
    const r = new Registry(ca === null ? null : { key: readFileSync(tmp + "/key.pem"), cert: readFileSync(ca) });
    await new Promise<void>(done => { r.#server.listen({ host: "127.0.0.1", port: 0 }, done); });
    const run = `node -e "require('fs').writeFileSync('${marker}','')"`, scripts = { preinstall: run, install: run, postinstall: run },
      day = "2020-01-01T00:00:00.000Z";
    for (const name of ["jh-dep", "jh-tool"]) {
      const at = dir(tmp, "pkg-" + name), pkg = { name, version: "1.0.0", main: "index.js", scripts };
      file(at + "/package/package.json", JSON.stringify(pkg));
      file(at + "/package/index.js", "module.exports = 1;\n");
      await host(at, "tar", "-czf", "x.tgz", "package");
      const bytes = readFileSync(at + "/x.tgz"), tarball = `/${name}/-/${name}-1.0.0.tgz`, hash = (how: "sha1" | "sha512", as: "hex" | "base64"): string =>
        new Bun.CryptoHasher(how).update(bytes).digest(as);
      r.#routes.set(tarball, bytes);
      r.#routes.set("/" + name, JSON.stringify({
        name, "dist-tags": { latest: "1.0.0" }, time: { created: day, modified: day, "1.0.0": day }, modified: day,
        versions: { "1.0.0": { ...pkg, hasInstallScript: true, dist: { tarball: `${ca === null ? "http" : "https"}://127.0.0.1:${r.port}${tarball}`, shasum: hash("sha1", "hex"), integrity: "sha512-" + hash("sha512", "base64") } } },
      }));
    }
    return r;
  }
  get port(): number { return (this.#server.address() as AddressInfo).port; }
  close(): void { this.#server.close(); this.#server.closeAllConnections(); }
}

/** Tunnels to the target through the proxy of npm_config_https_proxy with CONNECT ("proxied ok"), then tries it directly ("direct-failed ..."). */
export const PROBE = `const net = require("net"), u = new URL(process.env.npm_config_https_proxy), target = process.argv[2], port = Number(target.split(":")[1]);
const auth = Buffer.from(decodeURIComponent(u.username) + ":" + decodeURIComponent(u.password)).toString("base64");
const direct = () => {
  const s = net.connect({ host: "127.0.0.1", port });
  s.setTimeout(3000, () => { console.log("direct-failed timeout"); s.destroy(); });
  s.on("connect", () => { console.log("direct-connected"); s.destroy(); });
  s.on("error", e => console.log("direct-failed " + e.code));
};
const s = net.connect({ host: u.hostname, port: Number(u.port) });
let got = "", through = false, told = false;
const done = say => { if (told) return; told = true; console.log(say); direct(); };
s.setTimeout(8000, () => { done("proxied-failed timeout"); s.destroy(); });
s.on("connect", () => s.write("CONNECT " + target + " HTTP/1.1\\r\\nHost: " + target + "\\r\\nProxy-Authorization: Basic " + auth + "\\r\\n\\r\\n"));
s.on("data", d => {
  got += d;
  if (through || !got.includes("\\r\\n\\r\\n")) return;
  if (!got.startsWith("HTTP/1.1 200")) { done("proxy-refused " + got); s.destroy(); return; }
  through = true;
  got = "";
  s.write("GET / HTTP/1.1\\r\\nHost: " + target + "\\r\\nConnection: close\\r\\n\\r\\n");
});
s.on("end", () => done(got.includes(${JSON.stringify(BODY.trim())}) ? "proxied ok" : "proxied bad " + got));
s.on("error", e => done("proxied-failed " + e.message));
`;

/** Prints and keeps running, as a dev server does: serve, listen PORT, pwd, fail or chatty. */
export const TICKER = `import os, sys, time, socket
what = sys.argv[1]
def say(x): print(x, flush=True)
if what == "serve":
  say("starting"); time.sleep(0.3); say("ready on " + os.environ["HTTP_PROXY"]); time.sleep(30)
elif what == "listen":
  s = socket.create_server(("127.0.0.1", int(sys.argv[2])))
  say("listening")
  while True:
    c, _ = s.accept()
    c.sendall(b"hello from the sandbox\\n"); c.close()
elif what == "pwd": say("cwd " + os.getcwd())
elif what == "fail": say("broken"); sys.exit(3)
else:
  for i in range(3000): print("line", i)
  sys.stdout.flush(); time.sleep(30)
`;
