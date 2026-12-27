import { EventBus, main } from "../../src/events/bus.ts";
import { EgressProxy } from "../../src/net/egressproxy.ts";
import { stopProxy, useProxy } from "../../src/net/httpclient.ts";
import { empty, parse } from "../../src/net/networkrules.ts";

/**
 * Lets the HTTP client reach servers on this machine, and nothing else, through a real egress proxy: there is no way for it to go
 * around one, so a test that talks to a local server needs this first. Call what it returns when the test ends.
 */
export async function proxied(): Promise<() => Promise<void>> {
  const proxy = await EgressProxy.start({
    rules: () => ({ general: parse("default deny\nallow 127.0.0.1\nallow [::1]", "test"), project: empty("none"), trusted: true }),
    prompter: null, bus: new EventBus("s-proxied"), origin: () => main(1), projectRules: "/nonexistent/network.rules",
  });
  useProxy(proxy.address, proxy.credentials);
  return async () => { stopProxy(proxy.address); await proxy.close(); };
}
