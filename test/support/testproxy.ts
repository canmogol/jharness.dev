import { createServer, type AddressInfo } from "node:net";
import type { EventBus } from "../../src/events/bus.ts";
import { parse as parseAddress } from "../../src/net/address.ts";
import { EgressProxy } from "../../src/net/egressproxy.ts";
import { empty, parse, type RulesFile } from "../../src/net/networkrules.ts";
import { selfBridgeCommand } from "../../src/process/bridge.ts";
import type { ChildSandbox } from "../../src/process/childsandbox.ts";
import { ProxyRoute } from "../../src/process/policy.ts";
import { LINUX, main } from "./sandbox.ts";

export const BODY = "hello from the stub\n";

/** The egress proxy on 127.0.0.1 and on a Unix socket, its rules allowing only the port of a stub server, and a sandbox that leads to it. */
export class TestProxy {
  private constructor(
    private readonly proxy: EgressProxy, private readonly stub: ReturnType<typeof createServer>, readonly sandbox: ChildSandbox,
      private readonly hosts: string[],
  ) {}

  /** @param folder where its socket goes, not under the session's temp folder */
  static async open(s: ChildSandbox, folder: string, bus: EventBus): Promise<TestProxy> {
    const stub = createServer(c => c.once("data",
      () => c.end(`HTTP/1.1 200 OK\r\nContent-Length: ${BODY.length}\r\nConnection: close\r\n\r\n${BODY}`)).on("error", () => {}));
    await new Promise<void>(done => stub.listen(0, "127.0.0.1", done));
    const port = (stub.address() as AddressInfo).port, socket = folder + "/proxy.sock";
    const hosts = [`127.0.0.1:${port}`], here = parseAddress("127.0.0.1")!;
    const general = (): RulesFile => parse(["default deny", ...hosts.map(h => "allow " + h)].join("\n"), "test");
    const proxy = await EgressProxy.start({
      resolve: async () => [here], rules: () => ({ general: general(), project: empty("none"), trusted: true }), prompter: null, bus, origin: () => main,
      projectRules: "/nonexistent/network.rules",
    });
    await proxy.serveUnix(socket);
    const { user, password } = proxy.credentials;
    return new TestProxy(proxy, stub, s.withProxy(new ProxyRoute(proxy.address.port, socket, user, password), LINUX ? selfBridgeCommand() : []), hosts);
  }
  /** Lets another server on this machine through too, as HOST:PORT; every name leads here. */
  allow(host: string): void { this.hosts.push(host); this.proxy.reload(); }
  get port(): number { return this.proxy.address.port; }
  get stubPort(): number { return (this.stub.address() as AddressInfo).port; }
  get password(): string { return this.proxy.credentials.password; }
  get url(): string { return `http://jharness:${this.password}@127.0.0.1:${this.port}`; }
  get target(): string { return `http://127.0.0.1:${this.stubPort}/`; }
  async close(): Promise<void> { this.stub.close(); await this.proxy.close(); }
}
