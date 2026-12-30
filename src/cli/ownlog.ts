// What a command that opens no session has of its own where it needs one: a log for its events, and an egress proxy for its downloads.
import { EventBus, main, newSessionId } from "../events/bus.ts";
import { SessionLog } from "../events/sessionlog.ts";
import { EgressProxy, type Options } from "../net/egressproxy.ts";
import { client, stopProxy, useProxy, type HttpClient } from "../net/httpclient.ts";

/** Runs `work` with a log among the sessions of `folder`. */
export async function logged<T>(home: string, folder: string, work: (bus: EventBus) => T | Promise<T>): Promise<T> {
  const id = newSessionId(), bus = new EventBus(id), log = SessionLog.open(home, folder, id);
  try {
    bus.subscribe(log.accept);
    bus.publish(main(0), "session.started", { workspace: folder });
    return await work(bus);
  } finally { log.close(); }
}
/** Runs `work` with a client whose requests go through a proxy with these rules, which asks nobody. */
export async function throughProxy<T>(o: Pick<Options, "rules" | "projectRules" | "bus">, work: (client: HttpClient) => Promise<T>): Promise<T> {
  const proxy = await EgressProxy.start({ ...o, prompter: null, origin: () => main(0) });
  try {
    useProxy(proxy.address, proxy.credentials);
    return await work(client());
  } finally {
    stopProxy(proxy.address);
    await proxy.close();
  }
}
