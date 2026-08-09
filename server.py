# PaperReader local server: serves the app and proxies requests to Ollama.
# Stdlib only — no pip install needed.
import http.server
import json
import os
import urllib.request
import urllib.error

PORT = 8917
OLLAMA = "http://127.0.0.1:11434"
ROOT = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    MIME = {
        ".js": "text/javascript", ".mjs": "text/javascript",
        ".css": "text/css", ".html": "text/html; charset=utf-8",
        ".json": "application/json", ".pdf": "application/pdf",
        ".bcmap": "application/octet-stream", ".pfb": "application/octet-stream",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def guess_type(self, path):
        ext = os.path.splitext(path)[1].lower()
        return self.MIME.get(ext) or super().guess_type(path)

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        if self.path == "/ollama/tags":
            self.proxy("GET", "/api/tags", None)
            return
        super().do_GET()

    def do_POST(self):
        if self.path in ("/ollama/chat", "/ollama/show"):
            length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(length)
            target = "/api/chat" if self.path == "/ollama/chat" else "/api/show"
            self.proxy("POST", target, body)
            return
        self.send_error(404)

    def _write_chunk(self, data):
        self.wfile.write(("%X\r\n" % len(data)).encode())
        self.wfile.write(data)
        self.wfile.write(b"\r\n")

    def proxy(self, method, path, body):
        try:
            req = urllib.request.Request(
                OLLAMA + path, data=body, method=method,
                headers={"Content-Type": "application/json"})
            resp = urllib.request.urlopen(req, timeout=600)
        except Exception as e:
            msg = json.dumps({"error": str(e)}).encode()
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        try:
            with resp:
                while True:
                    line = resp.readline()
                    if not line:
                        break
                    self._write_chunk(line)
                    self.wfile.flush()
        except (ConnectionAbortedError, BrokenPipeError):
            return
        self._write_chunk(b"")  # ends with 0\r\n
        self.wfile.write(b"\r\n")


if __name__ == "__main__":
    try:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        # already running (or port taken) - just let the launcher open the browser
        raise SystemExit(0)
    print("PaperReader running at http://localhost:%d  (Ctrl+C to stop)" % PORT)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
