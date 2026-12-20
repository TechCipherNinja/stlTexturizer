"""Relief Carve server: serves the web app, runs AI depth, stores the custom bit library.

Everything else (relief building, STL/PNG export, toolpaths, G-code) runs in the browser.
Standard library only, plus numpy/Pillow/onnxruntime for the depth model.
"""
import json
import os
import sys
import tempfile
import threading
import time
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from depth import DepthModel  # noqa: E402

WEB_DIR = os.environ.get("WEB_DIR", os.path.join(os.path.dirname(__file__), "..", "web"))
DATA_DIR = os.environ.get("DATA_DIR", "/data")
MODEL_PATH = os.environ.get("MODEL_PATH", "/models/depth-anything-v2-small.onnx")
PORT = int(os.environ.get("PORT", "8080"))
MAX_UPLOAD = 40 * 1024 * 1024
TOOLS_FILE = os.path.join(DATA_DIR, "tools.json")
SETTINGS_FILE = os.path.join(DATA_DIR, "settings.json")
VERSION = os.environ.get("APP_VERSION", "dev")

model = DepthModel(MODEL_PATH)
file_lock = threading.Lock()


def read_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)


class Handler(SimpleHTTPRequestHandler):
    server_version = "ReliefCarve"
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".svg": "image/svg+xml",
        ".wasm": "application/wasm",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB_DIR, **kwargs)

    def log_message(self, fmt, *args):
        if "/api/" in (self.path or ""):
            sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    def end_headers(self):
        if self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store")
        elif self.path.endswith((".js", ".css", ".html")) or self.path == "/":
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    # ------------------------------------------------------------------ helpers
    def send_json(self, obj, status=HTTPStatus.OK):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_UPLOAD:
            return None
        return self.rfile.read(length)

    # ------------------------------------------------------------------ routes
    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/health":
            return self.send_json({"ok": True, "version": VERSION, "depth": model.available})
        if path == "/api/tools":
            with file_lock:
                return self.send_json(read_json(TOOLS_FILE, []))
        if path == "/api/settings":
            with file_lock:
                return self.send_json(read_json(SETTINGS_FILE, {}))
        return super().do_GET()

    def do_PUT(self):
        path = self.path.split("?", 1)[0]
        if path not in ("/api/tools", "/api/settings"):
            return self.send_error(HTTPStatus.NOT_FOUND)
        body = self.read_body()
        try:
            data = json.loads(body or b"")
        except ValueError:
            return self.send_json({"error": "invalid JSON"}, HTTPStatus.BAD_REQUEST)
        if path == "/api/tools":
            if not isinstance(data, list) or len(data) > 500:
                return self.send_json({"error": "expected a list of tools"}, HTTPStatus.BAD_REQUEST)
            target = TOOLS_FILE
        else:
            if not isinstance(data, dict):
                return self.send_json({"error": "expected an object"}, HTTPStatus.BAD_REQUEST)
            target = SETTINGS_FILE
        try:
            with file_lock:
                write_json(target, data)
        except OSError as e:
            return self.send_json({"error": "could not save: %s" % e}, HTTPStatus.INTERNAL_SERVER_ERROR)
        return self.send_json({"ok": True})

    def do_POST(self):
        path, _, query = self.path.partition("?")
        if path != "/api/depth":
            return self.send_error(HTTPStatus.NOT_FOUND)
        if not model.available:
            return self.send_json({"error": "The AI depth model is not installed in this image."},
                                  HTTPStatus.SERVICE_UNAVAILABLE)
        body = self.read_body()
        if not body:
            return self.send_json({"error": "Send an image under 40 MB."}, HTTPStatus.BAD_REQUEST)
        size = 518
        for part in query.split("&"):
            if part.startswith("size="):
                try:
                    size = max(266, min(1540, int(part[5:])))
                except ValueError:
                    pass
        t0 = time.time()
        try:
            depth, w, h = model.predict(body, size)
        except Exception as e:  # bad image, model error
            return self.send_json({"error": "Depth failed: %s" % e}, HTTPStatus.UNPROCESSABLE_ENTITY)
        data = depth.tobytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Width", str(w))
        self.send_header("X-Height", str(h))
        self.send_header("X-Seconds", "%.2f" % (time.time() - t0))
        self.end_headers()
        self.wfile.write(data)


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    httpd = ThreadingHTTPServer(("", PORT), Handler)
    httpd.daemon_threads = True
    print("Relief Carve %s on :%d (depth model: %s)" % (VERSION, PORT, "yes" if model.available else "missing"),
          flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
