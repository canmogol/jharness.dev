"""A fake OpenAI-compatible server that waits before it answers (spec 110), so the TUI's waiting line shows.

Usage: slow_model_server.py PORT_FILE DELAY_SECONDS. It writes its port to PORT_FILE and streams a short reply.
"""
import http.server, json, socket, sys, time
DELAY = float(sys.argv[2])
# Spec 168: the fields every Chat Completions chunk has (contracts/models/openai-chat).
CHUNK = {"id": "chatcmpl-fake", "object": "chat.completion.chunk", "created": 1700000000, "model": "fake"}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        self.send_response(404); self.end_headers()
    def do_POST(self):
        n = int(self.headers.get("content-length", 0)); self.rfile.read(n)
        if not self.path.endswith("/chat/completions"):
            self.send_response(404); self.end_headers(); return
        time.sleep(DELAY)
        self.send_response(200); self.send_header("content-type", "text/event-stream"); self.end_headers()
        for word in ["The ", "answer ", "is ", "here."]:
            self.wfile.write(b"data: " + json.dumps(dict(CHUNK, choices=[{"index": 0, "delta": {"content": word}}])).encode() + b"\n\n")
            self.wfile.flush(); time.sleep(0.1)
        self.wfile.write(b"data: " + json.dumps(dict(CHUNK, choices=[{"index": 0, "delta": {}, "finish_reason": "stop"}], usage={"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14})).encode() + b"\n\n")
        self.wfile.write(b"data: [DONE]\n\n"); self.wfile.flush()
# It would ask the network for the name of 127.0.0.1, which takes half a minute on some Macs.
socket.getfqdn = lambda host: host
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
open(sys.argv[1], "w").write(str(s.server_address[1]))
s.serve_forever()
