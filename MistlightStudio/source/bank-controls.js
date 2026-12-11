import {bundledBanks,windowsApp} from './desktop.js';
import {digest} from './cards.js';
import {activeBanks,bankKeys,IndexedBank,prepareBank,rebuildCatalog} from './native.js';
import {banks,cacheBank,canCacheBank,persistedBanks} from './wardrobe.js';

const $=id=>document.getElementById(id);
const builtinNames=['KKS_全量基础与服发.mistassets','KKS_全量配件.mistassets'];
const baseName='人物部件.mistassets';
const preferenceKey='mistlight-disabled-banks';
const enabledKey='mistlight-enabled-directory-banks';

export function setupBanks({persist,refresh,report}){
  const remote=new Map(),local=new Map(),sources=new Map(),names=new WeakMap();
  let disabled=new Set(),optedIn=new Set();
  try{
    disabled=new Set(JSON.parse(localStorage.getItem(preferenceKey))||[]);
    optedIn=new Set(JSON.parse(localStorage.getItem(enabledKey))||[]);
  }catch{}
  const preference=row=>row.builtin?'builtin:'+row.name:row.id;
  const defaultEnabled=row=>row.builtin||!row.url&&!row.file;
  const checked=row=>defaultEnabled(row)?!disabled.has(preference(row)):optedIn.has(preference(row));
  const rows=()=>{
    const available=[...remote.values(),...local.values()];
    return [{id:'embedded',name:baseName,fixed:true},...available.filter(row=>row.name!==baseName),
      ...builtinNames.filter(name=>!available.some(row=>row.name===name)).map(name=>({id:name,name,builtin:true,missing:true}))];
  };
  let queue=Promise.resolve();
  const enqueue=work=>{
    const next=queue.then(work);
    queue=next.catch(e=>report(e.message,true));return next;
  };
  function render(){
    $('bankChecklist').replaceChildren(...rows().map(row=>{
      const label=document.createElement('label'),box=document.createElement('input'),name=document.createElement('span');
      label.className='bank-choice';label.title=row.source||row.name;
      box.type='checkbox';box.checked=checked(row);box.disabled=!!row.fixed;
      name.textContent=row.name;
      const note=document.createElement('small');
      note.textContent=row.fixed?' · 内置基底':row.missing?' · 待扫描':row.size?' · '+(row.size/1048576).toFixed(1)+' MB':'';
      name.append(note);label.append(box,name);
      box.onchange=()=>{
        const enabled=box.checked;
        enqueue(async()=>{
          const choices=defaultEnabled(row)?disabled:optedIn;
          if(enabled===defaultEnabled(row))choices.delete(preference(row));else choices.add(preference(row));
          try{
            localStorage.setItem(preferenceKey,JSON.stringify([...disabled]));
            localStorage.setItem(enabledKey,JSON.stringify([...optedIn]));
          }catch{}
          await rebuildAndRefresh();
        });
      };
      return label;
    }));
  }
  function addCached(hash,pack,source){
    const name=pack.name||pack.blob?.name||'本地部件包 '+hash.slice(0,8)+'.mistassets';
    const row={id:'cache:'+hash,name,builtin:builtinNames.includes(name),size:pack.blob?.size??pack.bytes.length,source:'本地缓存',hash};
    local.set(row.id,row);
    if(source)sources.set(hash,source);
    return row;
  }
  async function sourceFor(row){
    if(row.file){
      const {hash,saved}=await registerFile(row.file);
      local.delete(row.id);
      if(!saved)report(row.name+' 已载入，重新打开后需再次导入。',true);
      return {hash,source:sources.get(hash)};
    }
    if(row.url){
      if(row.loaded)return row.loaded;
      const indexed=await IndexedBank.open(row.url);
      if(indexed){
        row.loaded={hash:indexed.manifest.revision,source:prepareBank(indexed)};
      }else{
        if(row.size>450e6)throw new Error('旧版部件资源包超过 450 MB');
        const response=await fetch(row.url);if(!response.ok)throw new Error('HTTP '+response.status);
        const bytes=new Uint8Array(await response.arrayBuffer());
        row.loaded={hash:await digest(bytes),source:prepareBank(bytes)};
      }
      return row.loaded;
    }
    const {hash}=row,pack=banks.get(hash);
    if(!sources.has(hash)){
      const input=pack.blob?await IndexedBank.open(pack.blob):pack.bytes;
      if(!input||pack.blob&&input.manifest.revision!==hash)throw new Error('缓存的素材包清单无效');
      sources.set(hash,prepareBank(input));
    }
    return {hash,source:sources.get(hash)};
  }
  async function rebuild(){
    const enabled=new Map(),errors=[];
    for(const row of rows().filter(row=>checked(row)&&!row.fixed&&!row.missing))try{
      const {hash,source}=await sourceFor(row);
      if(!enabled.has(hash)){enabled.set(hash,source);names.set(source,row.name);}
    }catch(e){errors.push(row.name+' · '+e.message);}
    for(const [hash,pack] of banks)pack.enabled=enabled.has(hash);
    rebuildCatalog(enabled.values());render();
    return errors;
  }
  async function rebuildAndRefresh(){
    const errors=await rebuild();await refresh();
    if(errors.length)report(errors.join('；'),true);
  }
  async function probeBridgeBanks(){
    try{
      const res=await fetch('http://127.0.0.1:18460/banks',{cache:'no-store',signal:AbortSignal.timeout(800)});
      if(!res.ok)return [];
      const list=await res.json();
      return Array.isArray(list)?list.filter(b=>typeof b?.name==='string'&&/^http:\/\/127\.0\.0\.1:\d+\/banks\//.test(b.url)):[];
    }catch{return [];}
  }
  async function discover(rescan=false){
    let found=[];
    if(windowsApp)found=await bundledBanks(rescan);
    else{
      if(/^https?:$/.test(location.protocol)){
        try{
          const res=await fetch(new URL('./banks',location.href),{cache:'no-store',signal:AbortSignal.timeout(800)});
          if(res.ok&&res.headers.get('Content-Type')?.includes('application/json')){
            const list=await res.json();
            if(Array.isArray(list))found=list.filter(b=>typeof b?.name==='string'&&typeof b?.url==='string');
          }
        }catch{}
        if(!found.length){
          const candidates=['./原生资源/','./'].flatMap(dir=>builtinNames.map(name=>({dir,name})));
          found=(await Promise.all(candidates.map(async({dir,name})=>{
            const url=new URL(dir+encodeURIComponent(name),location.href).href;
            try{
              const head=await fetch(url,{method:'HEAD'}),size=Number(head.headers.get('Content-Length'));
              if(head.ok&&size>=22&&!head.headers.get('Content-Type')?.startsWith('text/html'))return {id:url,url,name,size,source:dir,builtin:true};
            }catch{}
          }))).filter(Boolean);
        }
      }
      if(rescan&&!found.length)found=await probeBridgeBanks();
    }
    const next=new Map();
    for(const entry of found){
      const id=entry.id||entry.url,old=remote.get(id);
      next.set(id,{...entry,id,builtin:entry.builtin??builtinNames.includes(entry.name),loaded:!rescan&&old?.url===entry.url?old.loaded:undefined});
    }
    remote.clear();for(const [id,row] of next)remote.set(id,row);
  }
  async function register(bytes,{name,blob,indexed,source}={}){
    const hash=indexed?.manifest.revision||await digest(bytes);
    const existing=banks.get(hash);
    source??=sources.get(hash)||prepareBank(indexed||bytes);
    const pack=cacheBank(hash,blob?{name,blob,keys:bankKeys(source)}:{name,bytes,keys:bankKeys(source)});
    pack.keys??=bankKeys(source);
    if(name&&!existing?.name)pack.name=name;
    addCached(hash,pack,source);
    const saved=persistedBanks.has(hash)||(!blob||await canCacheBank(blob))&&await persist([],[],[],[],[[hash,pack]]);
    return {hash,count:pack.keys.length,saved};
  }
  async function registerFile(file){
    const indexed=await IndexedBank.open(file);
    if(!indexed&&file.size>450e6)throw new Error('旧版部件资源包超过 450 MB');
    return register(indexed?null:new Uint8Array(await file.arrayBuffer()),{name:file.name,blob:indexed?file:null,indexed});
  }
  async function filesSelected(files){
    let count=0,saved=true;
    const errors=[];
    for(const file of files)try{
      if(file.name===baseName)continue;
      const result=await registerFile(file);
      count+=result.count;saved&&=result.saved;
    }catch(e){errors.push(file.name+' · '+e.message);}
    errors.push(...await rebuild());await refresh();
    report(count?'已登记 '+count+' 项部件资源。'+(saved?'':' 本次已登记，重新打开后需再次导入。')+(errors.length?' '+errors.join('；'):''):
      errors.join('；')||'未找到新的 .mistassets 资源包。',!saved||!!errors.length);
  }
  function pick(id){const input=$(id);input.value='';input.click();}
  $('bankBtn').onclick=()=>pick('bankFile');
  $('bankFile').onchange=()=>enqueue(()=>filesSelected([...$('bankFile').files]));
  async function folderSelected(entries){
    for(const [id,row] of local)if(row.file)local.delete(id);
    for(const {file,source} of entries.sort((a,b)=>a.source.localeCompare(b.source))){
      const {name,size}=file;
      if(name===baseName||!/\.mistassets$/i.test(name))continue;
      const id='folder:'+source;
      local.set(id,{id,file,name,size,source,builtin:builtinNames.includes(name)});
    }
    await rebuildAndRefresh();$('bankChecklist').closest('details').open=true;
  }
  $('bankFolder').onchange=()=>{
    const entries=[...$('bankFolder').files].map(file=>({file,source:file.webkitRelativePath||file.name}));
    enqueue(()=>folderSelected(entries));
  };
  $('bankDirBtn').onclick=async()=>{
    if(windowsApp){enqueue(async()=>{await discover(true);await rebuildAndRefresh();});return;}
    if(!window.showDirectoryPicker){pick('bankFolder');return;}
    try{
      const folder=await window.showDirectoryPicker({mode:'read'}),entries=[];
      async function collect(dir,path){
        for await(const entry of dir.values()){
          const source=path+'/'+entry.name;
          if(entry.kind==='directory')await collect(entry,source);
          else if(/\.mistassets$/i.test(entry.name))entries.push({file:await entry.getFile(),source});
        }
      }
      await collect(folder,folder.name);enqueue(()=>folderSelected(entries));
    }catch(e){if(e.name!=='AbortError')pick('bankFolder');}
  };
  render();
  return {rebuild,register,enqueue,sync:()=>enqueue(async()=>{const before=remote.size;await discover(true);if(remote.size!==before||remote.size>0)await rebuildAndRefresh();}),enabledNames:()=>activeBanks.map(source=>names.get(source)).filter(Boolean),async start(){
    for(const [hash,pack] of banks)addCached(hash,pack);
    try{await discover();}catch(e){return [...await rebuild(),e.message];}
    return rebuild();
  },addCached};
}
