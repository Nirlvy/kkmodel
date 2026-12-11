"""Local source catalog and isolated per-card resource conversion."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
from zipfile import ZipFile
from xml.etree import ElementTree

PACK_VERSION = 6

def atomic_json(path, data):
    with tempfile.NamedTemporaryFile(mode='w',prefix='index-',suffix='.tmp',dir=path.parent,delete=False,encoding='utf-8') as f:
        json.dump(data,f,ensure_ascii=False)
    os.replace(f.name,path)

def resolve_base(path):
    root=Path(path)
    for p in (root,root/'abdata'):
        if (p/'list/characustom/00.unity3d').is_file() and (p/'chara/oo_base.unity3d').is_file():
            return p.resolve()
    raise ValueError('这个目录缺少 abdata/list/characustom/00.unity3d 或 chara/oo_base.unity3d。')

def mod_identity(path):
    with ZipFile(path) as archive:
        entries=[n for n in archive.namelist() if n.lower()=='manifest.xml']
        if not entries or archive.getinfo(entries[0]).file_size>512000:raise ValueError(path.name+' 缺少有效的 manifest.xml')
        manifest=ElementTree.fromstring(archive.read(entries[0]))
        guid=(manifest.findtext('guid') or '').strip().lower()
        if not guid:raise ValueError(path.name+' 缺少 MOD 标识')
        return guid,manifest.findtext('name') or path.name

class MaterialStore:
    def __init__(self,directory,worker):
        self.root=Path(directory);self.root.mkdir(parents=True,exist_ok=True)
        self.mods=self.root/'mods';self.cache=self.root/'cache'
        self.mods.mkdir(exist_ok=True);self.cache.mkdir(exist_ok=True)
        self.index=self.root/'sources.json';self.worker=Path(worker);self.lock=threading.RLock()

    def read(self):
        return json.loads(self.index.read_text(encoding='utf8')) if self.index.exists() else {'mods':{},'base':'','revision':0}

    def register(self,mods=(),base=''):
        with self.lock:
            old=self.read(); records=dict(old['mods']); base=str(resolve_base(base)) if base else old['base']
            pending=[]
            try:
                for f in mods:
                    f=Path(f)
                    if f.suffix.lower() not in ('.zip','.zipmod'):raise ValueError(f.name+' 不是 zipmod')
                    with tempfile.NamedTemporaryFile(dir=self.mods,suffix='.tmp',delete=False) as tmp:
                        pending.append(Path(tmp.name))
                        with f.open('rb') as src:shutil.copyfileobj(src,tmp,1024*1024)
                    guid,name=mod_identity(pending[-1])
                    with pending[-1].open('rb') as src:h=hashlib.file_digest(src,'sha256').hexdigest()
                    target=self.mods/(h+'.zipmod')
                    if not target.exists():os.replace(pending[-1],target)
                    records[guid]={'hash':h,'name':name}
                revision=old['revision']+int(bool(base and (base!=old['base'] or not mods)) or records!=old['mods'])
                atomic_json(self.index,{'mods':records,'base':base,'revision':revision})
                return {'mods':len(records),'base':bool(base)}
            finally:
                for f in pending:f.unlink(missing_ok=True)

    def prepare(self,payload):
        with self.lock:
            state=self.read()
            if not state['mods'] and not state['base']:return None
            if not isinstance(payload,str) or len(payload)>250_000_000:raise ValueError('人物卡超过读取上限')
            raw=base64.b64decode(payload,validate=True)
            if not raw.startswith(b'\x89PNG\r\n\x1a\n'):raise ValueError('需要原始 PNG 人物卡')
            fingerprint=hashlib.sha256(raw).hexdigest()
            cache=self.cache/(f'{fingerprint}-{state["revision"]}-v{PACK_VERSION}.mistassets')
            if not cache.exists():
                with tempfile.TemporaryDirectory(dir=self.cache) as tmp:
                    loc=Path(tmp);card=loc/'card.png';card.write_bytes(raw)
                    spec={'card':str(card),'out':str(loc/'result.mistassets'),'mods':{k:str(self.mods/(v['hash']+'.zipmod')) for k,v in state['mods'].items()},'base':state['base']}
                    job=loc/'job.json';atomic_json(job,spec)
                    exe=Path(sys.executable).with_name('python.exe') if os.name=='nt' else Path(sys.executable)
                    result=subprocess.run([str(exe),str(self.worker),str(job)],encoding='utf-8',errors='replace',capture_output=True,timeout=900,
                           creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),env=dict(os.environ,PYTHONUTF8='1'))
                    if result.returncode:raise ValueError((result.stderr or result.stdout or '素材转换失败').strip().splitlines()[-1][:460])
                    out=loc/'result.mistassets'
                    if not out.exists():return None
                    if out.stat().st_size>120_000_000:raise ValueError('生成的部件包过大，请分批选择素材')
                    os.replace(out,cache)
            return base64.b64encode(cache.read_bytes()).decode('ascii')
