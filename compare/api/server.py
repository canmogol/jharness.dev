# The server on 127.0.0.1 that both sides' requests reach, through each side's own proxy: server.py FILE writes its port there. Its answers have no date.
import http.server
import os
import sys

ANSWERS = {
    "/a": (200, "text/plain; charset=utf-8", "plain é\n".encode()),
    "/page": (200, "text/html", b"<title>T</title><h1>Hi</h1><p>one <b>two</b> <a href='/a'>three</a></p>"),
    "/big": (200, "text/plain", b"0123456789\n" * 40_000),
    "/bin": (200, "application/octet-stream", bytes(range(256))),
    "/none": (404, "application/json", b'{"error":"nothing"}'),
}


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def answer(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        path = self.path.split("?")[0]
        if path == "/moved":
            status, kind, text = 302, "text/plain", b"moved"
        elif path == "/echo":
            status, kind, text = 200, "text/plain", f"{self.command} {self.path} {self.headers.get('X-A')} ".encode() + body
        else:
            status, kind, text = ANSWERS.get(path, ANSWERS["/none"])
        self.send_response_only(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(text)))
        if status == 302:
            self.send_header("Location", "/a")
        self.send_header("Set-Cookie", "session=made-up")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(text)

    do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = answer

    def log_message(self, *args):
        pass


s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
s.daemon_threads = True
with open(sys.argv[1] + ".new", "w") as f:
    f.write(str(s.server_address[1]))
os.replace(sys.argv[1] + ".new", sys.argv[1])
s.serve_forever()
