# Spec 120 — Web companion: approvals from any paired device, and phone access on the LAN with TLS

Status: Draft (design for review, no code yet) · Phase: After v0.1 · Created: 2026-12-09

## Summary

Specs 097–100 already let the control link on this computer send messages and answer questions (D-130 to D-132), and let a phone reach the view through Tailscale Serve with a pairing code (D-133). Two parts of the roadmap item are still missing:

| Gap | Today | After |
| --- | --- | --- |
| One answer per question | The terminal and the browser race under one lock, but the terminal's answer can win after the browser was told "Answered." | Every answer, from any side, claims the question once; the loser is told who won and with what |
| Phone or tablet on the LAN | Only through Tailscale or an SSH forward; the viewer binds to `127.0.0.1` only | An opt-in HTTPS listener on one private LAN address, with a local certificate authority the device trusts once, and pairing by a one-time QR code |
| What a remote device may do | A paired browser gets the full control link | A paired device answers, messages, stops and switches between safe modes, but never widens permissions (`always`, `auto`) or rewrites history |
| Seeing and ending remote access | Pairing tries are noted | The status line shows the listener and paired devices; `/remote` lists, pairs and revokes; every step is an event |

D-154 (Proposed) records the recommendation. Nothing here is accepted until the user answers the open questions below.

## Roadmap items

- Web companion UI for a running session: prompts and approval answers from the browser; phone and tablet access with real authentication and TLS (D-053)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I approve or refuse the agent's changes from my phone while I'm away from the keyboard, and the terminal moves on | Roadmap item; D-053 |
| — | I open my running session on a tablet on my home network without Tailscale, over HTTPS my tablet trusts | Roadmap item; D-053 ("phone and tablet access with real authentication and TLS") |
| — | I see at a glance whether my session is reachable from the network and by which devices, and I cut one off at once | Threat model below |

## How it works

1. `/remote on` in the TUI starts an HTTPS listener on one private address of this machine (never `0.0.0.0`), and prints its address, the certificate fingerprint and a QR code with a one-time pairing link. It returns at once; the prompt stays live.
2. First time on a device: the user installs JHarness's local CA certificate (`https://ADDR:PORT/ca.crt`, or the file `~/.jharness/web/ca.crt`), compares its SHA-256 fingerprint with the one `/remote` printed, and trusts it. Later sessions need no install.
3. The device scans the QR code. The code works once, for 10 minutes. The right code gives that device its own cookie and its own control token.
4. The device sees the session live and answers approvals and questions. The first answer from any side wins; the other sides are told.
5. `/remote off`, quitting, 60 idle minutes or `/remote revoke` end access. Each step is an event.

## Acceptance criteria

### Answering once

| ID | Criterion |
| --- | --- |
| AC-01 | Every waiting question (an approval, a command file, a plan, a subagent's held question) is answered through one claim under the prompter's lock. The first claim wins, whatever its source (terminal, control link, paired device); later claims change nothing. |
| AC-02 | A losing browser or device gets `409` with who answered and how (`Already answered in the terminal: yes`); a losing terminal read prints `Answered on device-1: no` and takes no input as an answer. Fixes the race where the terminal's answer won after the browser was told "Answered." (regression test first). |
| AC-03 | `permission.decided` gains `by`: `terminal`, `browser` (the local control link), `device:ID` (a paired device), or the existing rule, reviewer and unattended sources. |
| AC-04 | No answer path takes the main prompt: a browser or device answer to the question the terminal asks now ends that read (spec 097); held questions stay held (D-088, D-132). |

### The LAN listener

| ID | Criterion |
| --- | --- |
| AC-05 | Off by default. Only `/remote on` in the TUI starts it, for this session; no setting, project file, `api` call or browser request can. `jharness view` and `-p` have no listener. |
| AC-06 | It binds to one address: `web.lan.address` (user settings only), or by default the private address of the interface with the default route. It refuses wildcard, loopback, public and multicast addresses; private means 10/8, 172.16/12, 192.168/16, 100.64/10, `fc00::/7`. Port `web.lan.port` (user settings only; 0 for a free port). |
| AC-07 | TLS 1.3 only, through the JDK's `HttpsServer` and JSSE; no plain-HTTP listener on the LAN, no redirect. |
| AC-08 | It stops on `/remote off`, at quit, and after `web.lan.idleMinutes` (default 60) with no paired device request and no live pairing code; stopping closes every device's event stream. |
| AC-09 | While it runs, a `remote` status item shows `LAN · N devices`, and the browser's header shows it too. |

### TLS and the local CA

| ID | Criterion |
| --- | --- |
| AC-10 | On first `/remote on`, JHarness makes an ECDSA P-256 CA key and certificate (10 years, `cA`, `pathLen 0`, critical name constraints to the private ranges of AC-06 and `.local`), stored in `~/.jharness/web/` (folder 0700, files 0600). The CA key never leaves that file: not in events, prompts, the guest or the page. |
| AC-11 | Each start signs a leaf certificate (P-256, 397 days, `serverAuth`, SAN of the bound address and `HOSTNAME.local`) when the address changed or fewer than 30 days remain. |
| AC-12 | The certificates are built with our own small DER writer over the public JCA API (`KeyPairGenerator`, `Signature`), and parsed back with `CertificateFactory` in a test; no `sun.security.*`, no `keytool` process, no new dependency. |
| AC-13 | `/remote` prints the CA's SHA-256 fingerprint in groups of 4; `/remote reset-ca` makes a new CA (the old one is then untrusted by every device). `GET /ca.crt` serves the CA certificate, public part only, without a token. |

### Pairing and devices

| ID | Criterion |
| --- | --- |
| AC-14 | A pairing code is 8 characters from 32 (40 bits), works once, for 10 minutes; 5 wrong tries void it; `/remote pair` replaces it (as D-133). Pairing tries, right or wrong, are limited to 1 a second across the listener. |
| AC-15 | The right code gives the device an ID, `device-N` (never taken from anything the device sends), and two 256-bit secrets: a cookie `__Host-jh-PORT` (`Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`, 24 hours) that opens the page and the stream, and a device control token the page sends in `X-JHarness-Token`. Only SHA-256 hashes are kept, in memory; at most 8 devices. |
| AC-16 | A device's cookie and token work only from the address it paired from; from another, the request is refused and the TUI notes it. |
| AC-17 | `/remote` lists devices (ID, address, paired, last seen); `/remote revoke ID|all` ends them at once, streams included. Quitting ends them all. |
| AC-18 | Ten refused requests from one address in a minute (bad token, cookie, Host or Origin) block that address for 5 minutes with `429`; the TUI notes it once. |

### What each link may do

| ID | Criterion |
| --- | --- |
| AC-19 | Three roles: watch (read-only, D-083), control (the local control link, D-130 to D-132, unchanged) and device. A device may send messages, answer `y` or `n`, answer plans and command files, stop turns and agents, switch between `ask`, `accept-edits` and `plan`, talk to subagents and use the panels that only read. |
| AC-20 | A device may not answer `always`, choose `auto`, rewind, undo, clear, compact, change the model, run `/c-` commands or pair or revoke devices; each is refused with `403` and a reason, before any session code runs. |
| AC-21 | The roles are checked in the request gate, from the credential used, never from anything the page sends. |

### Checks on every request

| ID | Criterion |
| --- | --- |
| AC-22 | On the LAN listener, `Host` must be exactly `ADDR:PORT` or `HOSTNAME.local:PORT`, and an `Origin`, when sent, its `https://` form; a `POST` must have that `Origin`, JSON, at most 64 KiB, and the device token. No CORS headers are ever sent. The CSP and other headers of D-083 stay. |
| AC-23 | The loopback listener and its checks don't change; the LAN listener never accepts the watch or control token of the loopback links. |
| AC-24 | Connection limits: 16 open connections, 8 event streams, a 10-second limit for the TLS handshake and request headers. |

### Events and tests

| ID | Criterion |
| --- | --- |
| AC-25 | Events: `web.lan` (`started` with address, port and fingerprint, `stopped` with why), `web.control` with `device` for every device action, `pair` (`paired`, `refused`, `voided`), `revoke`, and `blocked`. No code, token, cookie or key in any event. |
| AC-26 | A security suite covers AC-01, AC-02, AC-05 to AC-08, AC-10, AC-14 to AC-24 on the JVM, and a TLS handshake, pairing, a refused `always` and a refused foreign `Origin` against the native binary on Linux and macOS. The architecture test also matches `HttpsServer.create` and `SSLServerSocket`, allowed only in the viewer. |
| AC-27 | Manual checks (D-086): iOS Safari, Android Chrome and a desktop browser on another machine install the CA, pair by QR code and answer a question; a name-constrained CA is checked to be enforced on each. Results in `docs/manual-checks.md`. |
| AC-28 | D-154 accepted; Article V names the listener; the roadmap row, tech stack, README and Q165 say so. |

## Threat model

| Threat | Defence |
| --- | --- |
| Someone on the LAN reads the traffic | TLS 1.3; no plain-HTTP port |
| Someone on the LAN impersonates the listener (ARP or DNS spoofing) | The device trusts only JHarness's CA, checked once by fingerprint; the leaf names only the bound address and `HOSTNAME.local` |
| Someone on the LAN guesses a pairing code | 40 bits, one use, 10 minutes, 5 wrong tries void it, 1 try a second; the listener is off unless the user turned it on |
| Someone scans the port | Off by default; bound to one address; every path needs a credential except `/ca.crt` and `/pair`; no version banner; blocking after 10 refusals |
| A stolen device cookie or token | Both are needed for control; bound to the device's address; 24 hours; `/remote revoke`; a device can't widen permissions or turn on `auto` |
| A stolen phone that is already paired | As above; the TUI shows every device and its last request |
| A malicious page in another tab | `SameSite=Strict`, exact `Origin`, header token, JSON body, no CORS, `frame-ancestors 'none'` |
| DNS rebinding | Exact `Host` list; the certificate doesn't name the attacker's domain, so the browser refuses before any request |
| Event text that tries to inject script | Unchanged: CSP, no `innerHTML`, text-only DOM (D-083) |
| The CA key is stolen | 0600 under `~/.jharness/web/`, which the file policy keeps from the agent and mounts (D-115); name constraints keep it to private addresses and `.local`; `/remote reset-ca` |
| A malicious project or agent turns remote access on | `web.lan.*` only in user settings; no `api` method or browser request starts it; only `/remote` typed in the TUI |
| Denial of service from the LAN | Connection, stream and header-time limits; the terminal keeps working |

## Out of scope

- Access from outside the LAN without Tailscale; public addresses; port forwarding on routers; Tailscale Funnel.
- A public certificate (ACME) for the user's own domain.
- Passkeys (WebAuthn needs a domain name as its relying party, not an IP address) and client certificates.
- Remembering paired devices across sessions (open question 4).
- Windows.

## Dependencies and assumptions

- The JDK's `com.sun.net.httpserver.HttpsServer`, JSSE TLS 1.3, `KeyStore` PKCS12 and SunEC work in the native binary on Linux and macOS; the spike task T001 checks it first, and the spec stops there if they don't.
- iOS and Android let a user trust an installed CA for the browser (iOS: profile, then Certificate Trust Settings; Android: user CA, which Chrome trusts). T002 checks it, and whether each enforces name constraints.
- Specs 097–100 and 115: control link, panels, Tailscale pairing, menu.

## Open questions

1. **LAN listener at all?** Tailscale (D-133) already gives a phone real HTTPS and authentication without a listener beyond loopback. Is LAN access without Tailscale worth a new listener, a CA and this spec's attack surface? Recommendation: yes, as you chose, but off by default and per session.
2. **Local CA or self-signed?** Recommended: a local CA installed once per device. Alternative: a self-signed certificate the browser warns about each time (see the plan's alternatives).
3. **Device role.** Is the list in AC-19 and AC-20 right? In particular: no `always`, no `auto`, no rewind, undo or clear from a phone. And should devices paired through Tailscale (D-133) get the device role too? That tightens D-133, which today gives them the full control link.
4. **Remember devices?** Recommended: pairings last for the session only (nothing on disk but the CA). Alternative: remember a device's hash on this machine for 7 days, so a phone doesn't scan a code each session.
5. **Bind policy.** Private addresses only, never wildcard or public (AC-06). Do you ever need a public or wildcard bind?
6. **Address binding of a device (AC-16).** It stops a stolen cookie from another machine, but a phone that changes address (Wi-Fi to another access point) must pair again. Keep it?
7. **Idle stop.** 60 minutes without a device request (AC-08)?
8. **Name constraints.** If a phone ignores the CA's name constraints (T002), should JHarness still offer the CA on it, with a warning, or refuse that path and point to Tailscale?
