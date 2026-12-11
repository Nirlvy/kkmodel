const $=id=>document.getElementById(id);
export const windowsApp=location.hash==='#windows';
const ready=windowsApp?new Promise(resolve=>{
  if(window.pywebview?.api){resolve(window.pywebview.api);return;}
  let timer;const done=()=>{clearTimeout(timer);resolve(window.pywebview?.api||null);};
  window.addEventListener('pywebviewready',done,{once:true});timer=setTimeout(done,10000);
}):Promise.resolve(null);

export function toBase64(bytes){
  const chunks=[];
  for(let i=0;i<bytes.length;i+=32766)chunks.push(btoa(String.fromCharCode(...bytes.subarray(i,i+32766))));
  return chunks.join('');
}
async function ask(api,name,...args){
  try{return await api[name](...args);}
  catch(e){throw new Error(e?.message||String(e));}
}
export async function nativeDesktopBackend(){
  const api=await ready;
  if(!api?.native_gl_status)throw new Error('当前桌面程序缺少原生渲染接口，请使用新打包的 Windows 版。');
  return {
    status:()=>ask(api,'native_gl_status'),
    render:snapshot=>ask(api,'native_gl_render',snapshot),
    renderFrame:request=>ask(api,'native_gl_render_frame',request),
    open:snapshot=>ask(api,'native_gl_open_window',snapshot),
    export:snapshot=>ask(api,'native_gl_export',snapshot),
    close:()=>ask(api,'native_gl_close')
  };
}

export async function matchLocal(bytes){
  const api=await ready;if(!api)return null;
  const info=await ask(api,'sources');if(!info.count&&!info.base)return null;
  const encoded=await ask(api,'match_card',toBase64(bytes));
  if(!encoded)return null;
  const text=atob(encoded),data=new Uint8Array(text.length);
  for(let i=0;i<text.length;i++)data[i]=text.charCodeAt(i);return data;
}
export async function bundledBanks(rescan=false){
  const api=await ready;
  if(!api)return [];
  const banks=await ask(api,rescan?'rescan_banks':'bundled_banks');
  if(!Array.isArray(banks)||banks.some(bank=>typeof bank.name!=='string'||!/^http:\/\/127\.0\.0\.1:\d+\//.test(bank.url))){
    throw new Error('桌面素材包清单无效');
  }
  return banks;
}

export function setDrawerExpanded(on){
  const close=$('drawerClose');
  $('drawer').hidden=$('editorTabs').hidden=!on;close.textContent=on?'×':'☰';
  close.setAttribute('aria-expanded',String(on));
  close.setAttribute('aria-label',on?'折叠编辑抽屉':'展开编辑抽屉');
}
export function setupDesktop(rematch,onTabChange){
  const tabs=['Wardrobe','Parts','Body','Face','Pose','Look'];
  function select(which){
    setDrawerExpanded(true);
    for(const t of tabs){const tab=$('tab'+t);tab.setAttribute('aria-selected',String(t===which));tab.tabIndex=t===which?0:-1;$('pane'+t).hidden=t!==which;}
    onTabChange(which);
  }
  for(const [i,t] of tabs.entries()){
    const tab=$('tab'+t);tab.onclick=()=>select(t);
    tab.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
      e.preventDefault();
      const next=tabs[e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+(e.key==='ArrowRight'?1:tabs.length-1))%tabs.length];
      select(next);$('tab'+next).focus();
    };
  }
  for(const [id,tab] of [['poseJump','Pose'],['renderJump','Look']])$(id).onclick=()=>select(tab);
  $('drawerClose').onclick=()=>setDrawerExpanded($('drawer').hidden);select('Wardrobe');
  $('missingImport').onclick=$('resourceImport').onclick=()=>$(windowsApp?'sourceBtn':'bankBtn').click();
  if(!windowsApp)return;
  const button=$('sourceBtn'),dlg=$('sourcesDialog'),status=$('sourceStatus'),apply=$('applySources');
  button.hidden=false;let pickedMods=[],pickedBase='',busy=false;
  const ids=['pickMods','pickBase','closeSources'];
  const update=()=>{
    $('sourceSelection').textContent=[...pickedMods,pickedBase].filter(Boolean).join('\n');
    apply.disabled=busy||(!pickedMods.length&&!pickedBase);
    for(const id of ids)$(id).disabled=busy;
  };
  const error=e=>{status.textContent=e?.message||String(e);};
  button.onclick=async()=>{
    dlg.showModal();const api=await ready;
    if(!api){status.textContent='桌面素材服务未连接，请重新打开工作室。';return;}
    try{await ask(api,'clear_selection');pickedMods=[];pickedBase='';const s=await ask(api,'sources');
      status.textContent='素材库已有 '+s.count+' 个 MOD。'+(s.base?' 已登记原版目录。':'');update();}
    catch(e){error(e);}
  };
  for(const [id,method] of [['pickMods','pick_mods'],['pickBase','pick_base']]){
    $(id).onclick=async()=>{try{const api=await ready;const value=await ask(api,method);if(id==='pickMods')pickedMods=value;else pickedBase=value;update();}catch(e){error(e);}};
  }
  $('closeSources').onclick=()=>dlg.close();dlg.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  apply.onclick=async()=>{
    busy=true;update();status.textContent='正在登记素材并为当前人物提取部件…';
    try{const api=await ready;await ask(api,'register_sources');pickedMods=[];pickedBase='';
      status.textContent=await rematch();}
    catch(e){error(e);}finally{busy=false;update();}
  };
}
