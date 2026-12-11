"""Optional loopback companion for the standalone Mistlight HTML."""

import argparse
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import sys
import threading
import webbrowser

if __package__:
    from .renderer import MAX_CARD_BASE64, NativeGLService, discover_assets, select_assets
else:
    # The relocatable Python's ._pth omits the script directory.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from renderer import MAX_CARD_BASE64, NativeGLService, discover_assets, select_assets

BUILTIN_BANKS = {"KKS_全量基础与服发.mistassets", "KKS_全量配件.mistassets"}


def allowed_origin(origin):
    return origin == "null" or bool(origin and re.fullmatch(r"https?://(?:127\.0\.0\.1|localhost)(?::\d{1,5})?", origin))


def find_studio_html():
    here = Path(__file__).resolve()
    candidates = [
        here.parents[2] / "雾灯角色工作室.html",
        here.parents[2] / "app" / "studio.html",
        here.parents[1] / "studio.html",
        Path.cwd() / "雾灯角色工作室.html",
    ]
    for path in candidates:
        if path.is_file():
            return path
    return None


def scan_bank_routes(port):
    assets = discover_assets()
    routes, entries = {}, []
    for raw_path in assets.values():
        path = Path(raw_path).resolve()
        if not path.is_file():
            continue
        ident = sha256(os.fsencode(os.path.normcase(str(path)))).hexdigest()[:24]
        route = f"/banks/{ident}"
        routes[route] = path
        entries.append({
            "id": ident,
            "name": path.name,
            "size": path.stat().st_size,
            "url": f"http://127.0.0.1:{port}{route}",
            "builtin": path.name in BUILTIN_BANKS,
            "source": str(path.parent),
        })
    return assets, routes, entries


class BridgeHandler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(20)

    def _local(self):
        return (self.client_address[0] == "127.0.0.1" and
                self.headers.get("Host") in (f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"))

    def _cors(self):
        origin = self.headers.get("Origin")
        if allowed_origin(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")

    def _reply(self, code, result):
        raw = json.dumps(result, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _range_headers(self, length):
        self._cors()
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range, Content-Length")

    def _serve_bank(self, path, head=False):
        try:
            source = path.open("rb")
        except FileNotFoundError:
            self._reply(404, {"error": "资源包不存在"})
            return
        with source:
            size = os.fstat(source.fileno()).st_size
            start, end = 0, size - 1
            requested = self.headers.get("Range")
            if requested is not None:
                match = re.fullmatch(r"bytes=([0-9]{0,20})-([0-9]{0,20})", requested)
                if match and match[1]:
                    start = int(match[1])
                    if match[2]:
                        end = min(end, int(match[2]))
                elif match and match[2]:
                    start = max(0, size - int(match[2]))
                else:
                    start = size
                if start > end:
                    self.send_response(416)
                    self._range_headers(0)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.end_headers()
                    return
            self.send_response(206 if requested is not None else 200)
            self.send_header("Content-Type", "application/octet-stream")
            self._range_headers(end - start + 1)
            if requested is not None:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if head:
                return
            source.seek(start)
            remaining = end - start + 1
            try:
                while remaining and (chunk := source.read(min(256 * 1024, remaining))):
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def do_OPTIONS(self):
        origin = self.headers.get("Origin")
        ok_path = self.path in ("/health", "/render", "/render-frame", "/open-window", "/banks") or self.path in self.server.bank_routes
        if not self._local() or not allowed_origin(origin) or not ok_path:
            self._reply(403, {"error": "桥接仅接受本机 Studio"})
            return
        self.send_response(204)
        self._cors()
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Mistlight-Session, Range")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()

    def do_HEAD(self):
        origin = self.headers.get("Origin")
        if not self._local() or (origin is not None and not allowed_origin(origin)):
            self.send_error(403)
            return
        bank_path = self.server.bank_routes.get(self.path)
        if bank_path is not None:
            self._serve_bank(bank_path, head=True)
            return
        self.send_error(404)

    def do_GET(self):
        origin = self.headers.get("Origin")
        if not self._local() or (origin is not None and not allowed_origin(origin)):
            self._reply(403, {"error": "桥接仅接受本机 Studio"})
            return
        if self.path in ("/", "/index.html"):
            html = self.server.studio_html
            if html is None or not html.is_file():
                self._reply(404, {"error": "未找到 雾灯角色工作室.html"})
                return
            raw = html.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                self.wfile.write(raw)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        if self.path == "/banks":
            assets, routes, entries = scan_bank_routes(self.server.server_port)
            self.server.assets, self.server.bank_routes, self.server.bank_entries = assets, routes, entries
            self._reply(200, entries)
            return
        bank_path = self.server.bank_routes.get(self.path)
        if bank_path is not None:
            self._serve_bank(bank_path, head=False)
            return
        if self.path != "/health":
            self._reply(404, {"error": "接口不存在"})
        elif self.headers.get("Sec-Fetch-Mode") == "navigate":
            self._reply(403, {"error": "请从 Studio 插件面板连接"})
        else:
            self._reply(200, {**self.server.service.status(), "backend": "bridge",
                              "banks": list(self.server.assets), "session": self.server.token})

    def do_POST(self):
        if not self._local() or not allowed_origin(self.headers.get("Origin")) or not secrets.compare_digest(
            self.headers.get("X-Mistlight-Session", ""), self.server.token
        ):
            self._reply(403, {"error": "请从本地 Studio 重新连接桥接"})
            return
        actions = {"/render": self.server.service.render_png_base64,
                   "/render-frame": self.server.service.render_cached_frame,
                   "/open-window": self.server.service.open_interactive}
        frame_only = self.path == "/render-frame"
        if self.path not in actions:
            self._reply(404, {"error": "接口不存在"})
            return
        if self.headers.get_content_type() != "application/json":
            self._reply(415, {"error": "请提交 JSON 快照"})
            return
        if not self.server.requests.acquire(blocking=False):
            self._reply(429, {"error": "原生渲染忙，请稍后重试"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            limit = 65536 if frame_only else MAX_CARD_BASE64 + 65536
            if not 0 < length <= limit:
                self._reply(413, {"error": "快照超出大小上限"})
                return
            snapshot = json.loads(self.rfile.read(length))
            if not isinstance(snapshot, dict):
                raise ValueError("渲染快照无效")
            if frame_only:
                result = actions[self.path](snapshot)
            else:
                paths = select_assets(self.server.assets, snapshot.get("bankNames"))
                result = actions[self.path](snapshot, paths)
        except (ValueError, TypeError, KeyError) as exc:
            self._reply(400, {"error": str(exc)})
        except Exception as exc:
            self._reply(500, {"error": str(exc)})
        else:
            self._reply(409 if result.get("needScene") else 200, result)
        finally:
            self.server.requests.release()

    def log_message(self, *_args):
        pass


def main():
    from threading import BoundedSemaphore

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18460)
    parser.add_argument("--open-browser", action="store_true", help="Open Mistlight Studio in default browser")
    args = parser.parse_args()
    with NativeGLService() as service, ThreadingHTTPServer(("127.0.0.1", args.port), BridgeHandler) as server:
        assets, routes, entries = scan_bank_routes(server.server_port)
        server.service, server.assets, server.token = service, assets, secrets.token_urlsafe(24)
        server.bank_routes, server.bank_entries = routes, entries
        server.studio_html = find_studio_html()
        server.requests = BoundedSemaphore(3)
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"Mistlight Native GL & Asset Bridge  {url}", flush=True)
        print("Banks: " + ", ".join(server.assets), flush=True)
        print("Studio HTML & built-in resource packs ready. Press Ctrl+C to stop.", flush=True)
        if args.open_browser and server.studio_html:
            threading.Timer(0.4, lambda: webbrowser.open(url)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
