// api.http and api.fetch (spec 016): GET and HEAD need only the network rules; other methods ask. The request that is checked is the one that is sent.
import { detailOf, kindOf, summaryOf } from "../../net/httpoperations.ts";
import { ApiError, json, type Answer, type Call } from "./call.ts";

export async function http(c: Call, request: string | null): Promise<Answer> {
  const { http } = c.s;
  if (!http) throw new ApiError("http is not available in this session");
  const r = http.check(await c.args(request));
  return c.run(kindOf(r), summaryOf(r), detailOf(r), async () => json(await c.outside(() => http.http(r, c.signal))));
}
/** api.fetch: a GET whose page comes back as Markdown-like text. */
export async function page(c: Call, request: string | null): Promise<Answer> {
  const { http } = c.s;
  if (!http) throw new ApiError("fetch is not available in this session");
  const r = http.checkFetch(await c.args(request));
  return c.run(kindOf(r), "fetch " + r.url, detailOf(r), async () => json(await c.outside(() => http.fetchPage(r, c.signal))));
}
