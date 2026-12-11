"""Rebuild the portable Windows x64 distribution using only the project and vendor directory."""
import argparse
import hashlib
import io
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

ROOT=Path(__file__).resolve().parents[1]
VENDOR=ROOT/'vendor'
HTML='雾灯角色工作室.html'

def unpack_npm(package,target):
    target.mkdir(parents=True,exist_ok=True)
    with tarfile.open(package) as t:
        for f in t:
            if not f.isfile():continue
            parts=Path(f.name).parts
            if not parts or parts[0]!='package' or '..' in parts:raise ValueError(f.name)
            out=target.joinpath(*parts[1:]);out.parent.mkdir(parents=True,exist_ok=True)
            with t.extractfile(f) as src,out.open('wb') as dest:shutil.copyfileobj(src,dest)

def build_html(node,esbuild):
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        w=Path(temp)
        shutil.copytree(ROOT/'source',w/'source',ignore=shutil.ignore_patterns('node_modules'))
        (w/'plugins/native_gl').mkdir(parents=True)
        shutil.copy2(ROOT/'plugins/native_gl/plugin.json',w/'plugins/native_gl/plugin.json')
        shutil.copytree(ROOT/'示例',w/'示例')
        (w/'原生资源').mkdir()
        shutil.copy2(ROOT/'原生资源/人物部件.mistassets',w/'原生资源/人物部件.mistassets')
        shutil.copy2(ROOT/'THIRD_PARTY.txt',w/'THIRD_PARTY.txt')
        modules=w/'source/node_modules'
        for name,loc in [('three','three'),('msgpack','@msgpack/msgpack'),('esbuild-api','esbuild')]:
            unpack_npm(VENDOR/(name+'.tgz'),modules/loc)
        if not esbuild:
            unpack_npm(VENDOR/'esbuild-win.tgz',w/'esbuild-win');esbuild=w/'esbuild-win/esbuild.exe'
        subprocess.run([str(node),str(w/'source/build.mjs')],check=True,env=dict(os.environ,ESBUILD_BINARY_PATH=str(Path(esbuild).resolve())))
        shutil.copy2(w/HTML,ROOT/HTML)

def verify_vendor():
    import json
    records=json.loads((VENDOR/'sha256.json').read_text(encoding='utf8'))
    for name,h in records.items():
        with (VENDOR/name).open('rb') as f:
            if hashlib.file_digest(f,'sha256').hexdigest()!=h:raise ValueError('依赖校验失败 '+name)

def package(destination,include_native_gl=False):
    resources=ROOT/'原生资源'
    banks=[resources/name for name in ('人物部件.mistassets','KKS_全量基础与服发.mistassets','KKS_全量配件.mistassets')]
    plugin=ROOT/'plugins/native_gl'
    plugin_files=('plugin.json','renderer.py','bridge.py','启动原生渲染插件.bat')
    required_files=banks+([plugin/name for name in plugin_files] if include_native_gl else [])
    for required in required_files:
        if not required.is_file():raise FileNotFoundError(f'缺少发布文件：{required}')
    for bank in banks[1:]:
        with zipfile.ZipFile(bank) as z:
            if 'manifest.msgpack' not in z.namelist() or not any(name.startswith('models/') for name in z.namelist()):
                raise ValueError(f'需要 v4 索引资源包：{bank.name}')

    destination.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        stage=Path(tmp)/'MistlightStudio';runtime=stage/'runtime';app=stage/'app'
        runtime.mkdir(parents=True);app.mkdir()
        with zipfile.ZipFile(VENDOR/'python-win.zip') as z:z.extractall(runtime)
        site=runtime/'Lib/site-packages';site.mkdir(parents=True)
        for whl in sorted((VENDOR/'wheels').glob('*.whl')):
            with zipfile.ZipFile(whl) as z:z.extractall(site)
        # The NumPy Windows wheel ships the Microsoft C++ runtime with a content-hash suffix.
        # UnityPy and the texture decoders load the same DLL by its standard Windows name.
        support=list((site/'numpy.libs').glob('msvcp140-*.dll'))
        if len(support)!=1:raise ValueError('缺少 Windows C++ 运行库')
        shutil.copy2(support[0],runtime/'msvcp140.dll')
        (runtime/'python312._pth').write_text('python312.zip\n.\nLib/site-packages\n../app\n../app/converter\nimport site\n',encoding='ascii')
        for n in ['desktop.py','materials.py','convert.py','selfcheck.py']:shutil.copy2(ROOT/'windows'/n,app/n)
        (app/'converter').mkdir()
        for n in ('native_base.py','build_assets.py','requirements.txt'):shutil.copy2(ROOT/'资源工具'/n,app/'converter'/n)
        (app/'banks').mkdir()
        for bank in banks:shutil.copy2(bank,app/'banks'/bank.name)
        if include_native_gl:
            for root in (stage,app):
                target=root/'plugins/native_gl';target.mkdir(parents=True)
                for name in plugin_files:shutil.copy2(plugin/name,target/name)
        page=(ROOT/HTML).read_text(encoding='utf8')
        policy="script-src 'unsafe-inline';"
        if page.count(policy)!=1:raise ValueError('无法识别桌面脚本策略')
        # pywebview builds its method table with new Function and runs callbacks via eval.
        (app/'studio.html').write_text(page.replace(policy,"script-src 'unsafe-inline' 'unsafe-eval';",1),encoding='utf8')
        shutil.copy2(ROOT/'windows/selfcheck.cmd',stage/'Windows自检.cmd')
        for name in ('使用说明.txt','THIRD_PARTY.txt'):shutil.copy2(ROOT/name,stage/name)
        shutil.copy2(ROOT/'原生资源/来源.txt',stage/'素材来源.txt')
        shutil.copy2(VENDOR/'distlib-license.txt',stage/'launcher-license.txt')
        boot=io.BytesIO()
        with zipfile.ZipFile(boot,'w') as z:
            info=zipfile.ZipInfo('__main__.py',(2020,1,1,0,0,0))
            z.writestr(info,(ROOT/'windows/launcher.py').read_bytes())
        exe=stage/'雾灯工作室.exe'
        exe.write_bytes((VENDOR/'w64.exe').read_bytes()+b'#!<launcher_dir>\\runtime\\pythonw.exe\r\n'+boot.getvalue())
        archive=Path(tmp)/'release.zip'
        with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
            for f in sorted(stage.rglob('*')):
                if f.is_file():z.write(f,f.relative_to(stage.parent))
        target=destination/'雾灯工作室_Windows_x64.zip';os.replace(archive,target)
        return target

if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--reuse-html',action='store_true');cli.add_argument('--node',type=Path,default=VENDOR/'node.exe')
    cli.add_argument('--esbuild',type=Path);cli.add_argument('--out',type=Path,default=ROOT/'dist')
    cli.add_argument('--include-native-gl',action='store_true',help='Include the experimental OpenGL 4.6 plugin')
    args=cli.parse_args();verify_vendor()
    if not args.reuse_html:build_html(args.node,args.esbuild)
    print(package(args.out.resolve(),args.include_native_gl))
