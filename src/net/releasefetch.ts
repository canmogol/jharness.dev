// Fetches a release of JHarness (spec 218), through the egress proxy that the caller started with `rulesFor`. Which servers may be asked is held twice: here for
// each address before it is asked, a redirect's too, and by the proxy for each connection.
import { createHash } from "node:crypto";
import { read as readUri } from "../config/uri.ts";
import { writeAll } from "../events/sessionlog.ts";
import { fetched, WAITS, type Limits } from "./download.ts";
import { HttpException, type HttpClient } from "./httpclient.ts";
import { empty, rule, type NetworkRules, type RulesFile } from "./networkrules.ts";
import { Refused, release, signerOf, SIGNATURE_BYTES, type Release, type ReleaseFile, type ReleaseKey } from "./release.ts";

/** Where releases are. */
export interface Source {
  /** The address that `latest/download/FILE` and `download/vVERSION/FILE` follow. */
  readonly base: string;
  /** The only servers that are asked, as `scheme://host`, with the port when it isn't the scheme's own. */
  readonly servers: readonly string[];
}
/** The second is where GitHub's redirects lead to. */
export const GITHUB: Source = { base: "https://github.com/canmogol/jharness.dev/releases", servers: ["https://github.com", "https://release-assets.githubusercontent.com"] };
/** Many times what a manifest has, and little to hold in memory before its signature is checked. */
const MAX_MANIFEST = 64 * 1024;

const portOf = (scheme: string, port: number): number => port >= 0 ? port : scheme === "https" ? 443 : 80;
function serverOf(url: string): { name: string; host: string; port: number } {
  const u = readUri(url), scheme = (u.scheme ?? "").toLowerCase(), host = (u.host ?? "").toLowerCase(), port = portOf(scheme, u.port);
  return { name: `${scheme}://${host}${port === portOf(scheme, -1) ? "" : ":" + port}`, host, port };
}
/**
 * What the proxy lets through for an update: the source's servers, and nothing else. The user's deny lines hold; their allow lines and their default don't
 * count, as they were written for other work and would only widen where a redirect may lead.
 */
export const rulesFor = ({ servers }: Source, users: RulesFile): NetworkRules => ({
  general: { path: users.path, defaultAction: "deny", rules: users.rules.filter(r => r.action === "deny") }, project: empty(users.path), trusted: false,
  automatic: servers.map(s => { const { host, port } = serverOf(s); return rule("allow", `${host}:${port}`, "jharness update"); }),
});
const allowed = ({ servers }: Source) => (url: string): void => {
  const { name } = serverOf(url);
  if (!servers.includes(name)) throw new Refused(`refused a redirect to ${name}: a release comes from ${servers.join(" and ")} alone`);
};
const limits = (source: Source, most: number, whole: boolean, signal?: AbortSignal): Limits => ({ most, whole, waits: WAITS, signal, allowed: allowed(source) });
const folder = ({ base }: Source, version: string | null): string => base + (version === null ? "/latest/download/" : `/download/v${version}/`);

/** The newest release's manifest, or that of the version `wanted`, once its signature is checked, and the key that signed it. */
export async function manifest(client: HttpClient, source: Source, keys: readonly ReleaseKey[], wanted: string | null,
  signal?: AbortSignal): Promise<{ readonly release: Release; readonly key: ReleaseKey }> {
  const small = async (file: string, most: number, missing: string): Promise<Buffer> => {
    const parts: Buffer[] = [];
    try { await fetched(client, folder(source, wanted) + file, limits(source, most, false, signal), b => parts.push(b)); }
    catch (e) { throw e instanceof HttpException && e.status === 404 ? new Refused(missing) : e; }
    return Buffer.concat(parts);
  };
  const unsigned = "isn't signed: it has no release.json", which = wanted === null ? "the newest release " : `there is no release ${wanted}, or it `;
  const text = await small("release.json", MAX_MANIFEST, `${which}${unsigned} (0.0.7 and earlier have none)`),
    signature = await small("release.json.sig", SIGNATURE_BYTES, `the release ${unsigned}.sig`), key = signerOf(text, signature, keys);
  return { release: release(text, wanted), key };
}
/** Downloads an archive of a release into an open file, and holds its size and its checksum to what the release says. */
export async function archive(client: HttpClient, source: Source, version: string, name: string, { sha256, bytes }: ReleaseFile, fd: number,
  progress: (bytes: number) => void, signal?: AbortSignal): Promise<void> {
  const hash = createHash("sha256");
  await fetched(client, folder(source, version) + name, limits(source, bytes, true, signal), (b, soFar) => { hash.update(b); writeAll(fd, b); progress(soFar); });
  const got = hash.digest("hex");
  if (got !== sha256) throw new Refused(`the checksum of ${name} is wrong: SHA-256 ${got}, expected ${sha256}`);
}
