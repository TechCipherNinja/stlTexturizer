"""Relief Carve server: serves the web app, runs AI depth, stores the custom bit library.

Everything else (relief building, STL/PNG export, toolpaths, G-code) runs in the browser.
Standard library only, plus numpy/Pillow/onnxruntime for the depth model.
"""
import json
import os
import queue
import sys
import tempfile
import threading
import time
import uuid
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import depth as depthlib  # noqa: E402

WEB_DIR = os.environ.get("WEB_DIR", os.path.join(os.path.dirname(__file__), "..", "web"))
DATA_DIR = os.environ.get("DATA_DIR", "/data")
MODEL_DIR = os.environ.get("MODEL_DIR", "/models")
PORT = int(os.environ.get("PORT", "8080"))
MAX_UPLOAD = 40 * 1024 * 1024
TOOLS_FILE = os.path.join(DATA_DIR, "tools.json")
SETTINGS_FILE = os.path.join(DATA_DIR, "settings.json")
VERSION = os.environ.get("APP_VERSION", "dev")

MODELS = {
    "da3": depthlib.OnnxDepth(os.path.join(MODEL_DIR, "da3-mono-large.onnx"), "da3", "Depth Anything 3 Mono-Large"),
    "da2": depthlib.OnnxDepth(os.path.join(MODEL_DIR, "depth-anything-v2-small.onnx"), "da2", "Depth Anything V2 Small"),
}
file_lock = threading.Lock()

# ---------------------------------------------------------------- depth jobs
# Depth can take minutes on a small CPU, so requests become jobs that the page polls.
JOBS = {}
jobs_lock = threading.Lock()
job_queue = queue.Queue()
JOB_TTL = 15 * 60


def default_model():
    return next((k for k, m in MODELS.items() if m.available), None)


def run_job(job):
    def progress(value, label):
        job["progress"], job["label"] = round(float(value), 3), label
    job["state"] = "running"
    try:
        model = MODELS[job["model"]]
        depth, w, h, info = depthlib.estimate(model, job.pop("image"), job["quality"], progress)
        job.update(state="done", result=depth.astype("<f4").tobytes(), width=w, height=h, info=info,
                   progress=1.0, label="Done")
    except Exception as e:  # bad image, model error, out of memory
        import traceback
        traceback.print_exc()
        job.update(state="error", error="Depth failed: %s" % e)
    job["finished"] = time.time()


def worker():
    while True:
        job = job_queue.get()
        run_job(job)


def expire_jobs():
    now = time.time()
    with jobs_lock:
        for k in [k for k, j in JOBS.items() if now - j.get("finished", now) > JOB_TTL]:
            del JOBS[k]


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
            return self.send_json({
                "ok": True, "version": VERSION, "depth": default_model() is not None,
                "models": {k: {"available": m.available, "label": m.label} for k, m in MODELS.items()},
            })
        if path.startswith("/api/depth/"):
            return self.depth_status(path[len("/api/depth/"):])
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
        params = dict(p.split("=", 1) for p in query.split("&") if "=" in p)
        name = params.get("model") or default_model()
        if name not in MODELS or not MODELS[name].available:
            return self.send_json({"error": "That depth model is not installed in this image."},
                                  HTTPStatus.SERVICE_UNAVAILABLE)
        quality = params.get("quality", "high")
        if quality not in depthlib.PRESETS:
            quality = "high"
        body = self.read_body()
        if not body:
            return self.send_json({"error": "Send an image under 40 MB."}, HTTPStatus.BAD_REQUEST)
        expire_jobs()
        job = {"id": uuid.uuid4().hex[:12], "state": "queued", "progress": 0.0, "label": "Waiting",
               "model": name, "quality": quality, "image": body, "created": time.time()}
        with jobs_lock:
            JOBS[job["id"]] = job
        if params.get("wait") == "1":  # synchronous (tests, scripts)
            run_job(job)
            return self.depth_status(job["id"] + "/result")
        job_queue.put(job)
        return self.send_json({"job": job["id"], "queued": job_queue.qsize()}, HTTPStatus.ACCEPTED)

    def depth_status(self, rest):
        job_id, _, what = rest.partition("/")
        with jobs_lock:
            job = JOBS.get(job_id)
        if not job:
            return self.send_json({"error": "Unknown or expired depth job."}, HTTPStatus.NOT_FOUND)
        if what == "result":
            if job["state"] == "error":
                return self.send_json({"error": job["error"]}, HTTPStatus.UNPROCESSABLE_ENTITY)
            if job["state"] != "done":
                return self.send_json({"error": "Not finished yet."}, HTTPStatus.CONFLICT)
            data = job["result"]
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("X-Width", str(job["width"]))
            self.send_header("X-Height", str(job["height"]))
            self.send_header("X-Seconds", str(job["info"].get("seconds", "")))
            self.send_header("X-Info", json.dumps(job["info"]))
            self.end_headers()
            self.wfile.write(data)
            return None
        return self.send_json({k: job.get(k) for k in ("id", "state", "progress", "label", "error", "width",
                                                       "height", "info", "model", "quality")})


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    httpd = ThreadingHTTPServer(("", PORT), Handler)
    httpd.daemon_threads = True
    threading.Thread(target=worker, daemon=True).start()
    print("Relief Carve %s on :%d (depth models: %s)" % (
        VERSION, PORT, ", ".join("%s=%s" % (k, "yes" if m.available else "missing") for k, m in MODELS.items())),
        flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
