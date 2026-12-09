# Plan 120 — Web companion: approvals from any paired device, and phone access on the LAN with TLS

Spec: `spec.md` · Status: Draft (design for review) · Created: 2026-12-09

## Approach

- **One claim per question.** `TerminalPrompter` gets `claim(id, by, answer)`: under the `held` lock it moves a question from waiting to answered once and records `by`. The terminal's read result goes through `claim` too, so whichever side claims first wins; the browser's answer no longer travels in a field the terminal read can overtake. `Session.answerSubagent` uses the same claim for held subagent questions. `Control.answer` returns the winner, and `SessionViewer` maps a lost claim to `409`.
- **One gate, two listeners.** `SessionViewer`'s checks move into a `RequestGate` that knows which listener a request came on and which credential it carries (watch token, control token, device cookie plus device token) and returns a `Role`. The loopback `HttpServer` stays as it is. `/remote on` adds an `HttpsServer` on the LAN address with the same handlers, its own `Host`/`Origin` list, and only device credentials.
- **Roles in the gate.** `Role.WATCH`, `CONTROL`, `DEVICE`. A table maps each `POST` path and `act` action (and the `always` answer, the `auto` mode) to the roles allowed; the gate refuses before `Control` is called.
- **Local CA.** New `jharness-web` classes: `Der` (a small DER writer: sequences, integers, OIDs, bit and octet strings, UTC and generalized time, context tags), `CertMaker` (CA and leaf `TBSCertificate`s with basic constraints, key usage, EKU, SAN and name constraints, signed with `SHA256withECDSA`) and `CertStore` (`~/.jharness/web/ca.p12`, `ca.crt`, `leaf.p12`; POSIX 0700/0600, refuse to load if group or others can read). Every certificate is parsed back by `CertificateFactory` before use.
- **Devices.** `DeviceRegistry`: pairing code (as D-133), devices with ID, address, SHA-256 of cookie and token, paired and last-seen times; revocation closes that device's event streams. In memory only.
- **Limits.** A per-address refusal counter (10 a minute, then 5 minutes of `429`); one pairing try a second; `HttpsServer` with a bounded executor, 16 connections, 8 streams; handshake and header timeouts through the server's idle and request-time properties, checked in T001.
- **TUI.** `/remote [on|off|pair|revoke ID|all|reset-ca]` in `BuiltinCommands`, printing above the prompt; work (binding, signing) runs off the reader thread. A `remote` status item. Notes for pairing, refusals, blocks and stops go through `screen.browserNote`.
- **Settings.** `web.lan.address`, `web.lan.port`, `web.lan.idleMinutes` in `WebSettings`, read from user settings only, as `web.hosts` is (D-133).

## Alternatives for TLS and pairing

| | A. Local CA, installed once, plus a QR pairing code (recommended) | B. Self-signed certificate, trust on first use | C. Tailscale only (D-133, no LAN listener) |
| --- | --- | --- | --- |
| TLS the browser trusts | Yes, after a one-time install | No: a warning each time, or a per-browser exception that expires | Yes (Tailscale's certificate) |
| Stops an active LAN attacker | Yes, once the fingerprint was compared at install | Only if the user reads the fingerprint in the warning page, which phone browsers hide | Yes (WireGuard) |
| Works without Tailscale | Yes | Yes | No |
| Setup per device | Install and trust a profile once; scan a code each session | Click through a warning each session | Install Tailscale once |
| New attack surface | A LAN listener and a CA key on disk (name-constrained) | A LAN listener; users trained to click through warnings | None |
| Native Image risk | JSSE server and our DER writer (T001) | Same | None |

Rejected as well:

| Option | Why not |
| --- | --- |
| Plain HTTP on the LAN with encryption in the page | Without a secure context the browser has no WebCrypto, and nothing protects the page's own script |
| A public certificate through ACME (DNS-01) | Needs a domain, DNS-provider credentials and outbound calls; out of proportion |
| A password or PIN login | Reusable and guessable; a one-time code with a scanned QR is both stronger and quicker |
| Passkeys (WebAuthn) | The relying party must be a domain, not an IP address; possible later with `HOSTNAME.local` only |
| Client certificates (mutual TLS) | The strongest, but installing a client certificate on a phone is harder than a CA, and browsers prompt for it |
| Confirming each pairing in the terminal (`y`/`n`) | It would take the main prompt (D-088); the code is the proof of presence, and `/remote revoke` undoes a pairing |
| `sun.security.x509` or `keytool` to make certificates | Internal API that native builds and JDK updates can break; `keytool` is a process (Article IV) |
| BouncyCastle | A large dependency with reflection metadata, for about 300 lines of DER |
| Binding to `0.0.0.0` | Every interface, including VPNs and public ones |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | A second listener inside the same process; no helper, no process | Yes |
| II Host owns side effects | Answers and actions go through the same `Control` and `Prompter` paths and their permissions | Yes |
| III Untrusted | No sandbox, limit, engine or context change | Yes |
| IV No shell | No process; certificates are made in Java, not with `keytool` or `openssl` | Yes |
| V Proxy | No outbound connection. But it is a new inbound listener on the LAN, and Article V names only the `serves` exception for inbound connections (D-126); the viewer's loopback socket is covered by D-083 and the architecture test, not the article | **Needs an amendment:** D-154 adds the listener to Article V before code is written |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Yes, it changes where approvals are answered and adds secrets (CA key, device secrets). Off by default; only the user starts it; a device can't answer `always` or choose `auto`; secrets never reach events, prompts or the guest | Yes, if open question 3 keeps the device limits |
| VIII Events | `web.lan`, `web.control` (device actions, `pair`, `revoke`, `blocked`) and `permission.decided.by` | Yes |
| IX Native first | No new dependency, but `HttpsServer`, JSSE server TLS 1.3, PKCS12 and SunEC key generation are not yet proven in our native binary | **Pending T001**; the spec stops if it fails |
| X Tested | `RemoteSecurityTest` on the JVM, `scripts/remote-native-check` on the native binary in CI, the architecture test, manual phone checks | Yes |
| XI Spec first | This spec; every task names its criteria | Yes |

## Design

| Piece | Where |
| --- | --- |
| Answer claim | `jharness-cli/.../TerminalPrompter.java`, `BrowserControl.java`; `jharness-agent/.../Session.java` (held subagent questions); `permission.decided` `by` |
| Gate and roles | `jharness-web/.../RequestGate.java` (new), `Role.java` (new), `SessionViewer.java` |
| LAN listener | `jharness-web/.../LanListener.java` (new): `HttpsServer`, `SSLContext`, limits, idle stop |
| Certificates | `jharness-web/.../Der.java`, `CertMaker.java`, `CertStore.java` (new) |
| Devices | `jharness-web/.../DeviceRegistry.java` (new), replacing the pairing fields in `SessionViewer` |
| TUI | `jharness-cli/.../BuiltinCommands.java`, `CommandRouter.java`, `StatusLine.java` (`remote` item), `BrowserControl.java` |
| Settings | `jharness-config/.../WebSettings.java` |
| Page | `jharness-web/.../app.js`: hides what the role can't do, shows `409` winners, shows the `remote` status |
| Architecture test | `jharness-testkit/.../ArchitectureTest.java`: `HttpsServer.create`, `SSLServerSocket` |

## Checks

- [ ] T001's native spike passes on Linux and macOS
- [ ] The web, CLI and security tests pass on the JVM
- [ ] The native remote check passes in CI on every target
- [ ] Manual phone checks (iOS Safari, Android Chrome) and `viewer-check.mjs`
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| JSSE server TLS or PKCS12 fails in the native binary | T001 first; if it can't be fixed with reachability metadata, the LAN listener is dropped and the spec falls back to C (Tailscale only) plus the answer claim |
| A phone ignores name constraints on a user CA | Then a stolen CA key could impersonate any site to that phone: T002 checks; open question 8 decides |
| iOS or Android stop trusting user CAs in the browser | Keep Tailscale (D-133) as the path for that device; the listener is opt-in |
| Our DER writer produces a certificate one browser rejects | Parse-back test, `openssl x509 -text` comparison in the spike only (not shipped), manual checks on each browser |
| A device's address changes and it is refused | It pairs again with `/remote pair`; open question 6 |
| `HttpsServer` has no per-connection header timeout | The executor's limits and `sun.net.httpserver.maxReqTime` / `idleInterval` checked in T001; else a small accept wrapper |
| The users see "install a certificate" as alarming | The TUI and docs say what it allows (only private addresses and `.local`) and how to remove it |
