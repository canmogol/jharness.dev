"""A fake OpenAI-compatible server that fails (spec 171), so the TUI's retry line, /model and Esc can be checked.

Usage: failing_model_server.py PORT_FILE. It writes its port to PORT_FILE. The first part of the path picks how it answers:
/bad/ always HTTP 502, /wait/ HTTP 502 with retry-after 4, /slow/ no answer for 60 s, /good/ a short reply,
/words/ a reply of three lines over about 6 s, cut inside words.
"""
import http.server
import json
import socket
import sys
import time

# Spec 168: the fields every Chat Completions chunk has (contracts/models/openai-chat).
CHUNK = {"id": "chatcmpl-fake", "object": "chat.completion.chunk", "created": 1700000000, "model": "fake"}


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        n = int(self.headers.get("content-length", 0))
        self.rfile.read(n)
        kind = self.path.strip("/").split("/")[0]
        if not self.path.endswith("/chat/completions"):
            self.send_response(404)
            self.end_headers()
            return
        if kind == "slow":
            time.sleep(60)
        if kind in ("bad", "wait", "slow"):
            body = b"<html>502 Bad Gateway</html>"
            self.send_response(502)
            if kind == "wait":
                self.send_header("retry-after", "4")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        words, wait = ["From ", "the ", "good ", "model."], 0
        if kind == "words":
            text = "".join("Line %d alpha bravo charlie delta echo.\n" % i for i in (1, 2, 3)) + "The end."
            words, wait = [text[i:i + 7] for i in range(0, len(text), 7)], 0.3
        for word in words:
            time.sleep(wait)
            self.wfile.write(b"data: " + json.dumps(dict(CHUNK, choices=[{"index": 0, "delta": {"content": word}}])).encode() + b"\n\n")
            self.wfile.flush()
        done = dict(CHUNK, choices=[{"index": 0, "delta": {}, "finish_reason": "stop"}], usage={"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14})
        self.wfile.write(b"data: " + json.dumps(done).encode() + b"\n\n")
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()


# It would ask the network for the name of 127.0.0.1, which takes half a minute on some Macs.
socket.getfqdn = lambda host: host
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
s.daemon_threads = True
with open(sys.argv[1], "w", encoding="utf-8") as f:
    f.write(str(s.server_address[1]))
s.serve_forever()
