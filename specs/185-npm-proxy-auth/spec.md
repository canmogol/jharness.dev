# Spec 185 — Ubuntu's npm through the proxy, and every refusal logged

Status: Draft · Phase: After v0.1 · Created: 2026-12-15

## Summary

Release test round 3 found (F-01, high) that on Ubuntu 24.04, x86-64 and arm64, with Ubuntu's own npm 9.2.0 and Node 18, every npm download a session runs (`api` npm `install` and `add`) fails with `407 Proxy Authentication Required`, and the session log has no `network.*` event for it. npm 11 on macOS, Maven and Go work through the same proxy. Debian's packaging of npm 9 replaces npm's bundled proxy agents with `https-proxy-agent` and `http-proxy-agent` 7, which read the credentials from fields npm 9 doesn't set, so npm sends `CONNECT` and plain requests with no `Proxy-Authorization` whatever its settings say. This spec makes the Linux sandbox's bridge add the run's own credentials to a request that comes without them, and logs every request the proxy refuses or fails.

## Roadmap items

- Ubuntu's own npm 9 downloads through the proxy: on Linux the sandbox's bridge adds a run's own credentials to a request that has none; every 407 and other proxy refusal is logged as `network.refused`, an unreachable allowed host as `network.failed` (D-221, spec 185)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | On Ubuntu with the distribution's npm, the agent's `npm install` and `npm add` download through the proxy and its rules | Release test 3, F-01 |
| — | When the proxy turns a request away, for any reason, the session log says so and why | Release test 3, F-01 |

## Cause

| Step | What happens |
| --- | --- |
| JHarness | npm gets `npm_config_proxy` and `npm_config_https_proxy` = `http://jharness:TOKEN@127.0.0.1:PORT` (D-049) |
| npm 9.2.0 (`make-fetch-happen` 11) | Parses the URL and passes the agent an options object: `host`, `port`, `protocol`, `auth: "jharness:TOKEN"` |
| Bundled agents 5 (nodejs.org's npm) | Read `auth` and send `Proxy-Authorization`: works |
| Debian's agents 7 (Ubuntu's npm, `node-https-proxy-agent` 7.0.1, `node-http-proxy-agent` 7.0.0) | Take that object as the proxy URL and read `username` and `password`, which aren't there: no header, so a 407 |
| Proxy | Answered 407 before its rules and published nothing |

Seen on the wire with a logging proxy: Ubuntu's npm sends `CONNECT registry.npmjs.org:443 HTTP/1.1`, `Host: registry.npmjs.org:443`, `Proxy-Connection: close` and nothing else; npm 9.2.0 from the registry sends the same with `Proxy-Authorization`. No npm setting, environment variable or URL form changes it.

## Design

| Part | Choice |
| --- | --- |
| Bridge | `ProxyBridge` (Linux, inside the run's private network namespace) takes `--auth FILE`. For each connection it reads the first request head, up to 16 KiB, and when no line is `Proxy-Authorization` (any case) adds the run's after the request line. A head with its own passes unchanged, so wrong credentials are still refused; a longer or unfinished head passes as it is; the rest of the connection is copied untouched |
| Credentials file | `ChildSandbox.wrap` writes the caller's `user:password` to `proxy-auth` in the caller's own folder (`ProxyRoute.callerDir`, beside its Maven settings), owner-only and written whole, and passes the path. Only that caller's runs see the folder (spec 128's review); the value never goes in argv |
| `network.refused` | Every request the proxy turns away before its rules: `status` (407, 400, 411, 431), `reason`, `request` (method and `host:port` or `scheme://host:port`, never a header, user part, path or query) and `caller` when it isn't main. At most 20 a minute per status and reason, then one line per status and reason with the count (`suppressed`) at the next minute or at the end. The reason is in the key so the credential-less 407 that the JDK's HttpClient and Maven get before sending credentials (a normal challenge) can't crowd out a wrong password or a refused head |
| Strict heads | A header line with no colon or no name, whitespace or a non-token character before a header's colon, a folded line, or two `Proxy-Authorization` headers: a 400 (RFC 9112). The bridge adds nothing to a head with a line whose trimmed name is `Proxy-Authorization`, a folded line or a line without a colon, nor when the header would take it past 16 KiB |
| `network.failed` | An allowed host that can't be reached or fails before its answer starts (the 502 of spec 163): `host`, `port`, `reason`. A client's own failure (a body shorter than its Content-Length or stalled, a client gone before the tunnel opens or while the answer is written) is not logged as the host's; a short body gets a 400 and a `network.refused` |
| macOS | Unchanged: no bridge, and a host-side listener that added credentials would let any local process use the proxy. A tool that sends none gets the 407, now logged |
| Other tools | pnpm, Yarn (classic and Berry), uv, pip and Cargo send their proxy URL's credentials (CI's build tool cases passed through the proxy before the bridge added any); they need nothing new |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | On Linux, a sandboxed tool whose requests carry no proxy credentials (curl with a proxy URL without them; the plain request and the `CONNECT` tunnel) reaches an allowed host through the proxy and the rules; this fails before the fix. |
| AC-02 | Ubuntu 24.04's npm 9.2.0 passes `BuildToolsTest`'s npm cases through the proxy on Linux: run, add and remove from an http registry, and install and add from an https registry reached by `CONNECT`; without the bridge's credentials both fail with `E407`. CI runs it on Linux; `scripts/npm9-proxy-check.sh` runs it by hand. |
| AC-03 | Wrong credentials still get a 407 on every OS; the credentials never appear in argv, output or events; each caller's run gets only its own credentials file, owner-only. |
| AC-04 | Each 407, 400, 411 and over-long head the proxy answers is logged as `network.refused` with its status and reason and no header, user part, path or query, at most 20 a minute per status and reason and then a count; an allowed host that can't be reached is logged as `network.failed`, and a client's own failure isn't. Heads that hide credentials (whitespace before a colon, folded lines, two credential headers) get a 400 and never get the bridge's. Both are host event types in the event contract and `jharness log`. |
| AC-05 | The user guide (network, build tools, troubleshooting), the threat model's T-54, `docs/manual-checks.md`, D-221, Q232 and the roadmap say so. |

## Out of scope

- Proxy credentials on macOS for tools that don't send them.
- Accepting requests without credentials anywhere.
- Changing which npm JHarness supports or recommends.

## Dependencies and assumptions

- No new dependency; the bridge is in the JHarness binary already (D-049).
- Debian's npm is a Linux package; the macOS check covers the logged 407 and the unchanged tools.
