// Sends one request to https://HOST:PORT through a proxy that allows this machine, and prints what came. Run by http.test.ts with
// an environment of its own, as what a program trusts is read when it starts.
import { EventBus, main } from "../../src/events/bus.ts";
import { literal } from "../../src/net/address.ts";
import { EgressProxy } from "../../src/net/egressproxy.ts";
import * as Http from "../../src/net/httpclient.ts";
import { empty, parse } from "../../src/net/networkrules.ts";

const [url = ""] = process.argv.slice(2), bus = new EventBus("s-tls"), events: string[] = [];
bus.subscribe(e => events.push(e.type));
const proxy = await EgressProxy.start({
  rules: () => ({ general: parse("default allow\nallow 127.0.0.1", "g"), project: empty("p"), trusted: true }), prompter: null, bus, origin: () => main(1), projectRules: "/nonexistent/network.rules",
  resolve: async () => [literal("127.0.0.1")],
});
Http.useProxy(proxy.address, proxy.credentials);
try {
  const a = await Http.client().send({ method: "GET", url, headers: [] });
  console.log(JSON.stringify({ status: a.status, body: (await a.body.take(1000)).bytes.toString(), events }));
} catch (e) { console.log(JSON.stringify({ error: (e as Error).message, kind: (e as { kind?: string }).kind, events })); }
await proxy.close();
process.exit(0);
