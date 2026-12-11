import {nativeDesktopBackend,windowsApp} from './desktop.js';
import manifest from '../plugins/native_gl/plugin.json';

const $=id=>document.getElementById(id);
const preference='mistlight-plugin-'+manifest.id;
const address='http://127.0.0.1:18460';
const bridgeHint='请使用内置 WebGL 2 渲染风格。'

async function bridgeBackend(){
  async function request(path,options={}){
    let response;
    try{
      response=await fetch(address+path,{...options,cache:'no-store',signal:AbortSignal.timeout(path==='/health'?4500:120000)});
    }catch{
      throw new Error('本地原生桥接未连接。'+bridgeHint);
    }
    const payload=await response.json();
    if(response.status===409&&path==='/render-frame'&&payload.needScene===true)return payload;
    if(!response.ok||payload.available===false)throw new Error(payload.error||'原生桥接请求失败');
    return payload;
  }
  const status=await request('/health');
  const action=(path,snapshot)=>request(path,{method:'POST',headers:{
    'Content-Type':'application/json','X-Mistlight-Session':status.session
  },body:JSON.stringify(snapshot)});
  return {status:()=>status,render:snapshot=>action('/render',snapshot),
    renderFrame:request=>action('/render-frame',request),open:snapshot=>action('/open-window',snapshot)};
}

function dimensions({width,height},kind){
  if(!width||!height)throw new Error('舞台尺寸不可用');
  let scale;
  if(kind==='export')scale=Math.min(1800/width,2400/height);
  else if(kind==='open')scale=Math.min(1200/width,1200/height);
  else{
    scale=Math.min(window.devicePixelRatio||1,1.5,1920/width,1200/height);
    if(kind==='drag')scale=Math.min(2400/Math.max(width,height),Math.max(scale*.68,160/Math.min(width,height)));
  }
  return [Math.max(64,Math.round(width*scale)),Math.max(64,Math.round(height*scale))];
}

export function setupPlugins({capture,captureCamera,viewport,watch,setCoverage,onConnect}){
  const enabled=$('pluginNativeGl'),live=$('nativeGlLive'),overlay=$('nativeGlOverlay');
  const controls=$('nativeGlControls'),status=$('nativeGlStatus'),frame=$('nativeGlFrame'),badge=$('nativeGlBadge');
  const split=$('nativeGlSplit'),softness=$('nativeGlSoftness'),shadow=$('nativeGlShadow'),ssao=$('nativeGlSSAO');
  let sceneGen=0,cameraSeq=0,lastDispatchedSeq=0,lastShownSeq=0,sceneKey=null;
  let fineTimer=0,pendingFine=false,retryQuality,cacheRetries=0,busy=false,painted=null;
  let connection,shutdown=Promise.resolve(),connectionGen=0,skipped=[],suspended=false,resumePreview=false;

  function showStatus(text){status.textContent=text;}
  function hideFrame(){
    painted=null;overlay.hidden=badge.hidden=true;frame.removeAttribute('src');
    setCoverage({active:false});
  }
  function showSplit(){
    const cutFrac=Number(split.value)/100;
    $('nativeGlSplitValue').textContent=split.value+'%';
    if(suspended)return;
    const view=viewport();
    const active=!!painted&&painted.slot===view.slot&&cutFrac>0;
    if(active){
      overlay.style.left=view.x+'px';overlay.style.width=view.width+'px';
      overlay.style.setProperty('--native-cut',(view.width-Math.round(view.width*cutFrac))+'px');
    }
    overlay.hidden=badge.hidden=!active;
    setCoverage({active,slot:view.slot,cutFrac,beachAlpha:painted?.mode==='beach_alpha'});
  }
  function connect(){
    if(connection)return connection;
    const attempt=(async()=>{
      await shutdown;
      const backend=await (windowsApp?nativeDesktopBackend():bridgeBackend());
      const info=await backend.status();
      if(!info.available)throw new Error(info.error||'原生 OpenGL 4.6 不可用');
      return {backend,info};
    })();
    connection=attempt;
    attempt.catch(()=>{if(connection===attempt)connection=null;});
    return attempt;
  }
  function describe(result){
    const size=result.shadowSize?' · '+(result.shadowSize===4096?'4K':'2K')+' 阴影':'';
    return result.gpu+size+(result.ms===undefined?'':' · '+result.ms+' ms');
  }
  function lighting(){
    return {shadowQuality:shadow.value,shadowSoftness:Number(softness.value),useSSAO:ssao.checked};
  }
  function cancelFine(){
    clearTimeout(fineTimer);fineTimer=0;pendingFine=false;
  }
  function requestFine(){
    if(suspended)return;
    pendingFine=true;++cameraSeq;void preview();
  }
  function scheduleFine(){
    cancelFine();if(!suspended)fineTimer=setTimeout(requestFine,120);
  }
  function invalidateScene(schedule=live.checked){
    ++sceneGen;sceneKey=null;retryQuality=null;cacheRetries=0;skipped=[];
    cancelFine();lastDispatchedSeq=cameraSeq;hideFrame();
    if(schedule&&enabled.checked)scheduleFine();
  }
  function cameraChanged(){
    if(suspended)return;
    if(painted)showSplit();
    if(!enabled.checked||!live.checked)return;
    ++cameraSeq;scheduleFine();void preview();
  }
  async function preview(){
    if(suspended||!enabled.checked||busy||(!pendingFine&&!retryQuality&&(!sceneKey||cameraSeq<=lastDispatchedSeq)))return;
    if(!sceneKey&&cacheRetries>1){pendingFine=false;return;}
    const gen=sceneGen,seq=cameraSeq;
    const quality=pendingFine?'fine':retryQuality||'drag';
    pendingFine=false;retryQuality=null;lastDispatchedSeq=seq;busy=true;
    const current=()=>gen===sceneGen&&enabled.checked&&!suspended;
    try{
      const {backend}=await connect();
      if(!current())return;
      const view=viewport(),[width,height]=dimensions(view,quality);
      const full=sceneKey?null:capture(width,height);
      const snapshot=full?.snapshot??{sceneKey,...captureCamera(width,height)};
      const mode=snapshot.backdrop==='beach'?'beach_alpha':snapshot.backdrop==='alpha'?'alpha':'opaque';
      Object.assign(snapshot,lighting(),{overlayMode:mode,quality,format:quality==='drag'?'webp':'png'});
      if(full)showStatus('正在准备原生场景…');
      const started=performance.now();
      const result=await (full?backend.render(snapshot):backend.renderFrame(snapshot));
      if(!current())return;
      if(result.available===false){fallBack(result.error);return;}
      if(result.needScene){
        sceneKey=null;
        if(++cacheRetries===1)retryQuality=quality;
        else showStatus('原生场景已失效，请重新渲染舞台。');
        return;
      }
      sceneKey=result.sceneKey;
      if(full)skipped=full.skipped;
      const src='data:'+result.mime+';base64,'+result.image;
      const image=new Image();image.src=src;await image.decode();
      if(!current()||seq<=lastShownSeq)return;
      frame.src=src;overlay.dataset.alpha=String(mode==='alpha');
      const timing=result.frameMs??result.ms;
      const label=quality==='drag'?'拖拽实时':(result.shadowSize===4096?'4K 精帧':'精帧');
      badge.textContent='OpenGL 4.6 · '+timing+' ms · '+label;
      painted={slot:view.slot,mode};lastShownSeq=seq;showSplit();
      showStatus(describe(result)+' · '+Math.round(performance.now()-started)+' ms 上屏'+
        (skipped.length?' · PNG 未包含：'+skipped.join('、'):''));
    }catch(error){if(current())showStatus(error.message);}
    finally{
      busy=false;
      void preview();
    }
  }
  async function action(kind,button){
    if(suspended)return;
    const version=connectionGen;
    button.disabled=true;
    try{
      const {backend,info}=await connect();
      if(version!==connectionGen||suspended)return;
      const {snapshot,skipped}=capture(...dimensions(viewport(),kind));
      Object.assign(snapshot,lighting());
      showStatus(kind==='export'?'正在导出原生 PNG…':'正在打开 GPU 预览窗口…');
      let result;
      if(kind==='open')result=await backend.open(snapshot);
      else if(backend.export)result=await backend.export(snapshot);
      else{
        result=await backend.render(snapshot);
        if(version!==connectionGen)return;
        const link=document.createElement('a');
        link.href='data:image/png;base64,'+result.image;
        link.download='雾灯-原生渲染.png';link.click();
      }
      if(version===connectionGen){
        if(result.available===false){fallBack(result.error);return;}
        const message=kind==='open'?'GPU 窗口已打开':result.saved===false?'已取消导出':'原生 PNG 已生成';
        showStatus(message+' · '+describe({...info,...result})+(skipped.length?' · PNG 未包含：'+skipped.join('、'):''));
      }
    }catch(error){if(version===connectionGen)showStatus(error.message);}
    finally{button.disabled=false;}
  }
  function fallBack(message){
    enabled.checked=live.checked=false;
    toggle(true);
    showStatus(message);
  }
  function toggle(save){
    const on=enabled.checked,version=++connectionGen;
    if(save)try{localStorage.setItem(preference,on?'1':'0');}catch{}
    controls.hidden=!on;
    invalidateScene(false);
    if(!on){
      resumePreview=false;
      watch(null);
      const open=connection;connection=null;
      if(windowsApp&&open)shutdown=open.then(({backend})=>backend.close()).catch(()=>{});
      return;
    }
    $('nativeGlPanel').open=true;
    showStatus('正在检测 OpenGL 4.6…');
    connect().then(({info})=>{
      if(version!==connectionGen)return;
      watch(kind=>{if(kind==='scene')invalidateScene();else cameraChanged();});
      showStatus(describe(info)+' · '+(info.shadowMax>=4096?'支持 4K 阴影':'最高 2K 阴影'));
      onConnect?.();
      if(live.checked)scheduleFine();
    }).catch(error=>{if(version===connectionGen)fallBack(error.message);});
  }

  enabled.onchange=()=>toggle(true);
  live.onchange=()=>{if(live.checked)scheduleFine();else{cancelFine();lastDispatchedSeq=cameraSeq;}};
  split.oninput=showSplit;
  softness.oninput=()=>{$('nativeGlSoftnessValue').textContent=Number(softness.value).toFixed(2);cameraChanged();};
  shadow.onchange=ssao.onchange=cameraChanged;
  $('nativeGlNow').onclick=()=>{
    if(cacheRetries>1)invalidateScene(false);
    cancelFine();requestFine();
  };
  $('nativeGlExport').onclick=e=>action('export',e.currentTarget);
  $('nativeGlWindow').onclick=e=>action('open',e.currentTarget);
  try{enabled.checked=(localStorage.getItem(preference)??Number(manifest.defaultEnabled).toString())==='1';}catch{}
  if(enabled.checked)toggle(false);
  return {setSuspended(paused){
    if(suspended===paused)return;
    suspended=paused;
    if(paused){
      resumePreview=!!painted||busy||pendingFine||!!retryQuality;
      invalidateScene(false);
    }else{
      if(enabled.checked&&(live.checked||resumePreview))requestFine();
      resumePreview=false;
    }
  }};
}
