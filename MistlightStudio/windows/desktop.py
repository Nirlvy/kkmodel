import ctypes
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from hashlib import sha256
from importlib.util import find_spec
from pathlib import Path
import os
import re
import secrets
import threading
import traceback
from tempfile import NamedTemporaryFile
import webview
from materials import MaterialStore,resolve_base

BUILTIN_BANKS={'KKS_全量基础与服发.mistassets','KKS_全量配件.mistassets'}

def native_gl_bundled():
    try:
        return find_spec('plugins.native_gl.renderer') is not None
    except ModuleNotFoundError:
        return False


def native_gl_unbundled():
    return {'available':False,'bundled':False,'backend':'desktop',
            'error':'当前正式版默认未包含原生 OpenGL 4.6 渲染插件（实验性功能，当前效果不佳，请使用内置 WebGL 2 渲染风格）。'}


class BankServer:
    def __init__(self, app_dir):
        self.app_dir=app_dir
        self.token=secrets.token_urlsafe(24)
        self.paths={}
        self._lock=threading.Lock()
        self.server=ThreadingHTTPServer(('127.0.0.1',0),self.BankHandler)
        self.server.bank=self
        self.banks=self.rescan()
        threading.Thread(target=self.server.serve_forever,daemon=True).start()

    def rescan(self):
        with self._lock:
            cwd=Path.cwd()
            paths,banks,seen={},[],set()
            for folder in (self.app_dir/'banks',cwd,self.app_dir.parent/'原生资源',cwd/'原生资源'):
                for file in sorted(folder.glob('*.mistassets'),key=lambda p:(p.name.casefold(),p.name)):
                    if not file.is_file():continue
                    path=file.resolve()
                    identity=os.path.normcase(str(path))
                    if identity in seen:continue
                    seen.add(identity)
                    ident=sha256(os.fsencode(identity)).hexdigest()[:24]
                    route=f'/{self.token}/{ident}'
                    paths[route]=path
                    banks.append(dict(id=ident,name=file.name,size=path.stat().st_size,
                                      url=f'http://127.0.0.1:{self.server.server_port}{route}',
                                      builtin=file.name in BUILTIN_BANKS,source=str(folder)))
            self.paths,self.banks=paths,banks
            return banks

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    class BankHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.serve_file()

        def do_HEAD(self):
            self.serve_file(head=True)

        def serve_file(self, head=False):
            path=self.server.bank.paths.get(self.path)
            try:
                source=path.open('rb') if path else None
            except FileNotFoundError:
                source=None
            if source is None:
                self.send_error(404);return
            with source:
                size=os.fstat(source.fileno()).st_size
                start,end=0,size-1
                requested=self.headers.get('Range')
                if requested is not None:
                    match=re.fullmatch(r'bytes=([0-9]{0,20})-([0-9]{0,20})',requested)
                    if match and match[1]:
                        start=int(match[1])
                        if match[2]:end=min(end,int(match[2]))
                    elif match and match[2]:
                        start=max(0,size-int(match[2]))
                    else:
                        start=size
                    if start>end:
                        self.send_response(416)
                        self.range_headers(0)
                        self.send_header('Content-Range',f'bytes */{size}')
                        self.end_headers()
                        return
                self.send_response(206 if requested is not None else 200)
                self.send_header('Content-Type','application/octet-stream')
                self.range_headers(end-start+1)
                if requested is not None:
                    self.send_header('Content-Range',f'bytes {start}-{end}/{size}')
                self.send_header('Cache-Control','no-store')
                self.end_headers()
                if head:return
                source.seek(start)
                remaining=end-start+1
                try:
                    while remaining and (chunk:=source.read(min(256*1024,remaining))):
                        self.wfile.write(chunk)
                        remaining-=len(chunk)
                except (BrokenPipeError,ConnectionResetError):
                    pass

        def range_headers(self,length):
            self.send_header('Content-Length',str(length))
            self.send_header('Accept-Ranges','bytes')
            self.send_header('Access-Control-Allow-Origin','*')
            self.send_header('Access-Control-Expose-Headers','Accept-Ranges, Content-Range, Content-Length')

        def do_OPTIONS(self):
            if self.path not in self.server.bank.paths:
                self.send_error(404);return
            self.send_response(204)
            self.send_header('Access-Control-Allow-Origin','*')
            self.send_header('Access-Control-Allow-Methods','GET, HEAD, OPTIONS')
            self.send_header('Access-Control-Allow-Headers','Range')
            self.send_header('Access-Control-Allow-Private-Network','true')
            self.end_headers()
        def log_message(self,*args):
            pass

class MaterialsAPI:
    def __init__(self,store,banks=()):
        self._store=store;self._window=None;self._mods=[];self._base='';self._lock=threading.Lock();self._banks=banks
        self._native=None;self._native_lock=threading.Lock();self._closed=False
        self._native_bundled=native_gl_bundled()
    def bundled_banks(self):
        return self._banks.banks if isinstance(self._banks,BankServer) else list(self._banks)
    def rescan_banks(self):
        return self._banks.rescan() if isinstance(self._banks,BankServer) else self.bundled_banks()
    def pick_mods(self):
        paths=self._window.create_file_dialog(webview.FileDialog.OPEN,allow_multiple=True,file_types=('MOD 文件 (*.zipmod;*.zip)',))
        if paths:self._mods=list(paths)
        return [Path(f).name for f in self._mods]
    def pick_base(self):
        paths=self._window.create_file_dialog(webview.FileDialog.FOLDER)
        if paths:self._base=str(resolve_base(paths[0]))
        return self._base
    def clear_selection(self):
        self._mods=[];self._base=''
    def sources(self):
        state=self._store.read();return {'count':len(state['mods']),'base':state['base']}
    def register_sources(self):
        with self._lock:
            if not self._mods and not self._base:raise ValueError('请先选择素材')
            result=self._store.register(list(self._mods),self._base);self.clear_selection();return result
    def match_card(self,payload):
        return self._store.prepare(payload)

    def _native_service(self):
        from plugins.native_gl.renderer import NativeGLService

        with self._native_lock:
            if self._closed:raise RuntimeError('桌面工作室正在关闭')
            if self._native is None:self._native=NativeGLService()
            return self._native

    def _native_paths(self,snapshot):
        from plugins.native_gl.renderer import discover_assets,select_assets

        if not isinstance(snapshot,dict):raise ValueError('渲染快照无效')
        available=discover_assets()
        if isinstance(self._banks,BankServer):
            with self._banks._lock:
                for path in self._banks.paths.values():
                    available.setdefault(path.name,path)
        return select_assets(available,snapshot.get('bankNames'))

    def native_gl_status(self):
        if not self._native_bundled:return native_gl_unbundled()
        try:
            return {**self._native_service().status(),'bundled':True,'backend':'desktop'}
        except (ImportError,OSError) as exc:
            return {'available':False,'bundled':True,'gpu':'','glVersion':'','shadowMax':0,
                    'backend':'desktop','error':str(exc)}

    def native_gl_render(self,snapshot):
        if not self._native_bundled:return native_gl_unbundled()
        return self._native_service().render_png_base64(snapshot,self._native_paths(snapshot))

    def native_gl_render_frame(self,frame_req):
        if not self._native_bundled:return native_gl_unbundled()
        return self._native_service().render_cached_frame(frame_req)

    def native_gl_open_window(self,snapshot):
        if not self._native_bundled:return native_gl_unbundled()
        return self._native_service().open_interactive(snapshot,self._native_paths(snapshot))

    def native_gl_export(self,snapshot):
        if not self._native_bundled:return native_gl_unbundled()
        from plugins.native_gl.renderer import finite_number,png_output_path

        paths=self._native_paths(snapshot)
        selected=self._window.create_file_dialog(webview.FileDialog.SAVE,
                    save_filename='雾灯-原生渲染.png',file_types=('PNG (*.png)',))
        if not selected:return {'saved':False}
        path=png_output_path(selected if isinstance(selected,str) else selected[0])
        snapshot={**snapshot,'width':int(finite_number(snapshot.get('width'),1800,64,1800)),
                  'height':int(finite_number(snapshot.get('height'),2400,64,2400))}
        png,info=self._native_service().render_snapshot(snapshot,paths)
        temp=None
        try:
            with NamedTemporaryFile(dir=path.parent,prefix='.mistlight-',suffix='.tmp',delete=False) as output:
                temp=Path(output.name);output.write(png)
            os.replace(temp,path)
        finally:
            if temp:temp.unlink(missing_ok=True)
        return {**info,'saved':True,'name':path.name}

    def native_gl_close(self):
        with self._native_lock:
            if self._native:
                self._native.close();self._native=None

    def _close(self):
        with self._native_lock:
            self._closed=True
        self.native_gl_close()

def run(app_dir):
    local=Path(os.environ['LOCALAPPDATA'])/'MistlightAtelier';local.mkdir(parents=True,exist_ok=True)
    server=api=None
    try:
        server=BankServer(app_dir)
        api=MaterialsAPI(MaterialStore(local/'Materials',app_dir/'convert.py'),server)
        webview.settings['ALLOW_DOWNLOADS']=True
        window=webview.create_window('雾灯 · 角色工作室', (app_dir/'studio.html').as_uri()+'#windows',js_api=api,width=1440,height=940,min_size=(960,660),background_color='#f3f2ed')
        api._window=window
        webview.start(gui='edgechromium',private_mode=False,storage_path=str(local/'WebView2'))
    except Exception:
        log=local/'startup.log';log.write_text(traceback.format_exc(),encoding='utf-8')
        ctypes.windll.user32.MessageBoxW(None,'工作室启动失败。请确认系统已安装 Microsoft Edge WebView2 Runtime。\n诊断记录：'+str(log),'雾灯工作室',16)
    finally:
        if api:api._close()
        if server:server.close()
