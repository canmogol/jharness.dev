#!/usr/bin/env python3
"""Spike stand-in for the JHarness egress proxy: an HTTP CONNECT / absolute-form proxy on a Unix
socket, Basic credentials required, a host allow list, one log line per request.
Usage: standin-proxy.py <socket | tcp:ADDR:PORT> <log> <user:password> <allowed-suffix>..."""
import base64, os, socket, sys, threading

sock_path, log_path, creds = sys.argv[1], sys.argv[2], sys.argv[3]
allowed = sys.argv[4:]
want = "Basic " + base64.b64encode(creds.encode()).decode()
log = open(log_path, "a", buffering=1)

def ok(host):
    return any(host == a or host.endswith("." + a) for a in allowed)

def pipe(a, b):
    try:
        while True:
            d = a.recv(65536)
            if not d:
                break
            b.sendall(d)
    except OSError:
        pass
    finally:
        try: b.shutdown(socket.SHUT_WR)
        except OSError: pass

def handle(c):
    f = c.makefile("rb")
    line = f.readline().decode("latin1").strip()
    headers = {}
    while True:
        h = f.readline().decode("latin1")
        if h in ("\r\n", "\n", ""):
            break
        k, _, v = h.partition(":")
        headers[k.strip().lower()] = v.strip()
    parts = line.split()
    if len(parts) < 3:
        c.close(); return
    method, target = parts[0], parts[1]
    if headers.get("proxy-authorization") != want:
        log.write(f"DENY-AUTH {line}\n")
        c.sendall(b"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\nContent-Length: 0\r\n\r\n"); c.close(); return
    if method == "CONNECT":
        host, _, port = target.rpartition(":")
        if not ok(host):
            log.write(f"DENY {line}\n"); c.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"); c.close(); return
        log.write(f"ALLOW {line}\n")
        u = socket.create_connection((host, int(port)), timeout=30); u.settimeout(None)
        c.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        threading.Thread(target=pipe, args=(u, c), daemon=True).start()
        pipe(c, u)
    else:
        from urllib.parse import urlsplit
        p = urlsplit(target)
        if not p.hostname or not ok(p.hostname):
            log.write(f"DENY {line}\n"); c.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"); c.close(); return
        log.write(f"ALLOW {line}\n")
        u = socket.create_connection((p.hostname, p.port or 80), timeout=30)
        path = p.path or "/"
        if p.query: path += "?" + p.query
        req = f"{method} {path} HTTP/1.0\r\n" + "".join(f"{k}: {v}\r\n" for k, v in headers.items() if not k.startswith("proxy-") and k != "connection") + "Connection: close\r\n\r\n"
        u.sendall(req.encode("latin1"))
        rest = f.peek(0) if hasattr(f, "peek") else b""
        threading.Thread(target=pipe, args=(c, u), daemon=True).start()
        pipe(u, c)
    c.close()

if sock_path.startswith("tcp:"):
    # tcp:<address>:<port>, as the real proxy listens on 127.0.0.1 (macOS tests)
    _, addr, port = sock_path.split(":")
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind((addr, int(port))); s.listen(64)
else:
    if os.path.exists(sock_path):
        os.unlink(sock_path)
    s = socket.socket(socket.AF_UNIX); s.bind(sock_path); os.chmod(sock_path, 0o600); s.listen(64)
while True:
    c, _ = s.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
