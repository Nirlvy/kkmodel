"""Exercise the packaged UI and pywebview JS bridge with native file selection supplied by the test."""
import argparse
import json
import re
from pathlib import Path
import sys
import tempfile
from zipfile import ZipFile
from playwright.sync_api import sync_playwright,expect

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'windows'))
from materials import MaterialStore

def check(archive,mod,browser,out):
    out.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp,ZipFile(archive) as z,sync_playwright() as w:
        loc=Path(tmp);app=loc/'studio.html';app.write_bytes(z.read('MistlightStudio/app/studio.html'))
        js=z.read('MistlightStudio/runtime/Lib/site-packages/webview/js/api.js').decode().replace('%(platform)s','edgechromium').replace('%(token)s','test')
        store=MaterialStore(loc/'saved',ROOT/'windows/convert.py')
        def dispatch(name,params):
            args=json.loads(params)
            if name=='bundled_banks':return []
            if name=='sources':
                state=store.read();return {'count':len(state['mods']),'base':state['base']}
            if name=='clear_selection':return None
            if name=='pick_mods':return [mod.name]
            if name=='pick_base':return ''
            if name=='register_sources':return store.register([mod])
            if name=='match_card':return store.prepare(args[0])
            raise ValueError(name)
        b=w.chromium.launch(executable_path=str(browser) if browser else None,args=['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'])
        ctx=b.new_context(offline=True,viewport={'width':1400,'height':900},accept_downloads=True)
        p=ctx.new_page();errors=[];net=[];p.on('pageerror',lambda e:errors.append(str(e)))
        p.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
        p.on('request',lambda r:net.append(r.url) if r.url.startswith('http') else None);p.expose_function('nativeDispatch',dispatch)
        names=['bundled_banks','sources','clear_selection','pick_mods','pick_base','register_sources','match_card']
        cmds=[{'func':n,'params':['payload'] if n=='match_card' else []} for n in names]
        connect="""window.chrome=window.chrome||{};window.chrome.webview={postMessage:async ([name,params,id])=>{
         try{const value=await window.nativeDispatch(name,params);window.pywebview._returnValuesCallbacks[name][id]({value:JSON.stringify(value)});}
         catch(e){window.pywebview._returnValuesCallbacks[name][id]({value:JSON.stringify({message:e.message}),isError:true});}
        }};"""
        payload=connect+js+';window.pywebview._createApi('+json.dumps(cmds)+');window.dispatchEvent(new Event("pywebviewready"));'
        p.add_init_script('document.addEventListener("DOMContentLoaded",()=>{const s=document.createElement("script");s.textContent='+json.dumps(payload)+';document.head.append(s);});')
        expect.set_options(timeout=40000);p.set_default_timeout(40000);p.goto(app.as_uri()+'#windows');q=lambda s:p.locator('#'+s)
        expect(q('status')).to_contain_text('原生模型');p.get_by_text('导入素材',exact=True).click()
        q('sourceBtn').click();q('pickMods').click();q('applySources').click()
        expect(q('sourceStatus')).to_contain_text(re.compile('已匹配|素材已登记'),timeout=160000)
        assert len(store.read()['mods'])==1
        print('packaged bridge:',q('sourceStatus').inner_text(),flush=True)
        q('closeSources').click();q('faceCamera').click();q('originalBtn').click();p.wait_for_timeout(500);p.screenshot(path=str(out/'界面预览.png'))
        q('originalBtn').click();q('homeCam').click();q('tabPose').click();pose=q('kksPoseGrid').locator('.pose-tile').first;pose.click();expect(pose).to_have_attribute('aria-pressed','true')
        with p.expect_download(timeout=120000) as d:q('saveMesh').click()
        glb=out/'姿势.glb';d.value.save_as(str(glb));assert glb.read_bytes()[:4]==b'glTF'
        p.reload();expect(q('status')).to_contain_text('原生模型');assert not net and not errors,(net,errors)
        print('PASS packaged scene, real pywebview JS, offline MOD registration, posed GLB and reload; native OS dialogs simulated');b.close()
if __name__=='__main__':
    cmd=argparse.ArgumentParser();cmd.add_argument('--zip',type=Path,required=True);cmd.add_argument('--mod',type=Path,required=True);cmd.add_argument('--browser',type=Path);cmd.add_argument('--out',type=Path,default=Path('qa-result'))
    args=cmd.parse_args();check(args.zip,args.mod,args.browser,args.out)
