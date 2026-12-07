# Spec 100 — Remote access to the browser view through Tailscale

Status: Done · Phase: After v0.1 · Created: 2026-12-06

## Summary

The browser view listened on `127.0.0.1` only, so another device needed an SSH port forward. Now Tailscale Serve brings the devices on the user's tailnet to it over HTTPS. JHarness still listens on loopback and starts no process for this. The user names the machine's tailnet host in their settings, gives each project a fixed port, and runs the `tailscale serve` command `/view` prints once. `/view` adds remote links and a one-time pairing code, shown as a QR code, which gives a phone a cookie for the control page. It's the third step toward a web UI equal to the TUI.

## Roadmap items

- Remote access to the browser view through Tailscale Serve, with a QR pairing code (D-133)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I open my session from my phone at an address such as `https://mac-mini.tail1a2b3.ts.net/my-website/`, by scanning a code, without a long token to type | User, 2026-12-06 ("Use Tailscale for Spec C"; "generating a QR code or a short URL"; "two jharnesses … /my-website/") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Settings gain `web.port` (0, or 1024 to 65535), `web.path` (such as `/my-website`; by default `/` and the workspace folder's name) and `web.hosts` (host names). Bad values stop start-up. A project's `web.hosts` is ignored and reported; an untrusted project sets none of them. A fixed port that is taken is reported by `/view`, and the session goes on. |
| AC-02 | With `web.hosts`, the viewer also answers those names, with or without `:443`, case-insensitively, and accepts their `https://` origin on control requests. Other names, other ports and `http://` origins are refused as before. It still binds to `127.0.0.1` only. |
| AC-03 | `/view` prints Remote watch and Remote control links (`https://HOST/PATH/?t=…`), a pairing link `https://HOST/PATH/pair?c=XXXX-XXXX` with the same as a QR code, and `tailscale serve --bg --set-path PATH http://127.0.0.1:PORT`. A random port is called out. A code is 8 characters from 32 (40 bits). It works once, for 10 minutes; 5 wrong tries void it; a new `/view` replaces it. |
| AC-04 | The right code answers 303 to `./` with a cookie named for the viewer's port, `HttpOnly`, `SameSite=Strict`, for 24 hours, with `Path=PATH/` and `Secure` on a remote host. The cookie opens the page and the event stream as the control token does, and the page carries the control token for its requests. It never authorises a control request without the header token. A read-only viewer has no pairing (404). |
| AC-05 | The terminal notes each pairing try (`▸ from the browser: a browser paired through HOST`, a wrong code, a voided code), and each is logged as `web.control` `pair`. |
| AC-06 | The QR code is byte mode, level M, versions 1 to 10, drawn in half blocks with a quiet zone, black on white when the terminal has colour. An independent reader decodes it. |
| AC-07 | D-133 (amends D-083), Q144, the roadmap and the user guide (a Remote access section and the `web` settings row) say so. |

## Out of scope

- Tailscale Funnel or any public address; Cloudflare.
- Starting or configuring Tailscale from JHarness: the user runs the printed command.
