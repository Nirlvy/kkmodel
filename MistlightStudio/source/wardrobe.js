import {encode,decode} from '@msgpack/msgpack';
import {zipSync,unzipSync,strToU8,strFromU8} from 'three/addons/libs/fflate.module.js';
import {digest} from './cards.js';

export const library=new Map(),bindings=new Map(),models=new Map(),banks=new Map(),palettes=new Map(),coordinates=new Map(),sessions=new Map();
export const persistedBanks=new Set();
export const projectFileLimit=852*1024*1024;
let nextBankOrder=0;
let dbPromise;
function db(){
  if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{
    const request=indexedDB.open('Mistlight-wardrobe-v2',3);
    request.onupgradeneeded=()=>{for(const name of ['library','bindings','models','banks','palettes','coordinates','sessions'])if(!request.result.objectStoreNames.contains(name))request.result.createObjectStore(name);};
    request.onerror=()=>reject(request.error);request.onsuccess=()=>resolve(request.result);
  });return dbPromise;
}
export async function restore(){
  const d=await db();
  const results=await Promise.allSettled([['library',library],['bindings',bindings],['models',models],['banks',banks],['palettes',palettes],['coordinates',coordinates],['sessions',sessions]].map(([name,map])=>new Promise((ok,bad)=>{
    const t=d.transaction(name),q=t.objectStore(name).openCursor(),entries=[];
    q.onsuccess=()=>{const c=q.result;if(c){entries.push([c.key,c.value]);c.continue();}};
    t.oncomplete=()=>{
      if(name==='banks'){
        entries.sort(([,a],[,b])=>(a.order??-1)-(b.order??-1));
        for(const [key,value] of entries){
          persistedBanks.add(key);
          nextBankOrder=Math.max(nextBankOrder,(value.order??-1)+1);
        }
      }
      for(const [key,value] of entries)map.set(key,value);
      ok();
    };
    t.onabort=t.onerror=()=>bad(t.error);
  })));
  const failure=results.find(r=>r.status==='rejected');if(failure)throw failure.reason;
}
export function cacheBank(key,record){
  const pack=banks.get(key)||record;
  if(!pack.bundled)pack.order??=nextBankOrder++;
  banks.set(key,pack);
  return pack;
}
export async function canCacheBank(blob){
  try{
    const {usage,quota}=await navigator.storage.estimate();
    return !Number.isFinite(quota)||quota<=0||blob.size<=quota-(usage||0);
  }catch{return true;}
}
export async function remember(rows=[],links=[],blobs=[],images=[],packs=[],cards=[]){
  for(const r of rows)library.set(r.key,r);
  for(const [k,v] of links)bindings.set(k,v);
  for(const [k,v] of blobs)models.set(k,v);
  for(const [k,v] of images)palettes.set(k,v);
  const pendingPacks=[];
  for(const [k,v] of packs){
    const pack=cacheBank(k,v);
    if(!pack.bundled&&!persistedBanks.has(k))pendingPacks.push([k,pack]);
  }
  for(const [key,bytes] of cards)coordinates.set(key,bytes);
  const d=await db();
  await new Promise((ok,bad)=>{const t=d.transaction(['library','bindings','models','palettes','banks','coordinates'],'readwrite');
    for(const r of rows)t.objectStore('library').put(r,r.key);
    for(const [k,v] of links)t.objectStore('bindings').put(v,k);
    for(const [k,v] of blobs)t.objectStore('models').put(v,k);
    for(const [k,v] of images)t.objectStore('palettes').put(v,k);
    for(const [k,v] of pendingPacks)t.objectStore('banks').put(v,k);
    for(const [key,bytes] of cards)t.objectStore('coordinates').put(bytes,key);
    t.oncomplete=()=>{for(const [k] of pendingPacks)persistedBanks.add(k);ok();};
    t.onabort=t.onerror=()=>bad(t.error);
  });
}
export async function saveSession(key,state){
  if(!key)return;
  sessions.set(key,state);
  const d=await db();
  await new Promise((resolve,reject)=>{
    const t=d.transaction('sessions','readwrite');
    t.objectStore('sessions').put(state,key);
    t.oncomplete=resolve;t.onabort=t.onerror=()=>reject(t.error);
  });
}
function validateCatalog(rows){
  if(!Array.isArray(rows)||rows.length>20000)throw new Error('衣柜清单无效（最多 20000 条）');
  for(const r of rows){
    if(!r||typeof r.asset!=='string'||typeof r.key!=='string'||!['wear','hair','acc'].includes(r.kind)||!Number.isInteger(r.slot)||r.slot<0||r.slot>(r.kind==='wear'?8:r.kind==='acc'?1023:3))throw new Error('衣柜条目无效');
    if(r.color!=null&&(!Array.isArray(r.color)||r.color.length<3||!r.color.slice(0,3).every(n=>typeof n==='number'&&Number.isFinite(n))))throw new Error('衣柜条目颜色无效');
  }
}
function archiveLimit(){
  let total=0,count=0;
  return size=>{
    total+=size;
    if(++count>1024||size>500*1024*1024||total>850*1024*1024)throw new Error('工程包内容超过可用内存限制');
  };
}
export function packageProject(state,original,rows,format='mistlight',referencedKeys=[],portableBank){
  validateCatalog(rows);
  const archive={'project.json':strToU8(JSON.stringify({...state,format,version:2})),
    'catalog.msgpack':encode(rows.map(r=>({...r,raw:r.raw||null,extra:r.extra||null})))};
  if(original)archive['card.png']=original;
  const cardKeys=format==='mistlight-wardrobe'?coordinates.keys():new Set([
    ...Object.values(state.coordinateRefs||{}),...Object.values(state.keptHair||{}).flatMap(rows=>rows.map(r=>r.sourceCoordinate).filter(Boolean))
  ]);
  for(const key of cardKeys){const card=coordinates.get(key);if(card)archive['coordinates/'+key+'.png']=card;}
  const linkage=[];
  for(const row of rows){const hash=bindings.get(row.asset),file=hash&&models.get(hash);
    if(!file)continue;linkage.push([row.asset,hash]);archive['assets/'+hash+'.glb']=file.bytes;
  }
  for(const row of rows)for(const k of [...Object.values(row.look?.maps||{}),row.look?.overlay].filter(Boolean)){
    const data=palettes.get(k);if(data)archive['textures/'+k+'.png']=data;
  }
  const keys=new Set([...referencedKeys,...rows.flatMap(r=>[r.nativeKey,...(r.subKeys||[])])]);
  if(format==='mistlight-wardrobe'){
    for(const [k,pack] of banks)if(pack.bytes&&pack.enabled!==false)archive['banks/'+k+'.mistassets']=pack.bytes;
  }else{
    const providers=new Map();
    for(const [k,pack] of banks)if(pack.enabled!==false)for(const key of pack.keys)if(keys.has(key))providers.set(key,k);
    const used=new Set(providers.values());
    for(const [k,pack] of banks)if(pack.bytes&&pack.enabled!==false&&used.has(k))archive['banks/'+k+'.mistassets']=pack.bytes;
  }
  if(portableBank)archive['banks/'+portableBank[0]+'.mistassets']=portableBank[1];
  archive['bindings.json']=strToU8(JSON.stringify([...new Map(linkage)]));
  const check=archiveLimit();
  for(const bytes of Object.values(archive))check(bytes.length);
  return zipSync(archive,{level:1});
}
export async function unpackProject(bytes,format='mistlight'){
  const check=archiveLimit();
  const archive=unzipSync(bytes,{filter(f){
    check(f.originalSize);
    return ['project.json','card.png','catalog.msgpack','bindings.json'].includes(f.name)||/^(assets\/[a-f0-9]{64}\.glb|textures\/[a-f0-9]{64}\.png|banks\/[a-f0-9]{64}\.mistassets|coordinates\/[a-f0-9]{64}\.png)$/.test(f.name);
  }});
  if(!archive['project.json']||!archive['catalog.msgpack']||!archive['bindings.json'])throw new Error('不是雾灯工程包');
  const state=JSON.parse(strFromU8(archive['project.json']));if(state.format!==format||state.version!==2)throw new Error(format==='mistlight'?'请选择角色工程 .mistpack':'请选择衣柜备份 .mistcloset');
  const rows=decode(archive['catalog.msgpack']);validateCatalog(rows);
  const links=JSON.parse(strFromU8(archive['bindings.json'])),blobs=new Map();
  for(const [asset,hash] of links){if(!/^[a-f0-9]{64}$/.test(hash)||!rows.some(r=>r.asset===asset))throw new Error('模型关联无效');
    if(blobs.has(hash))continue;const b=archive['assets/'+hash+'.glb'];
    if(!b||await digest(b)!==hash)throw new Error('工程包中的模型缺失或损坏');blobs.set(hash,{bytes:b});
  }
  const images=[],packs=[],cards=[];
  for(const [name,data] of Object.entries(archive)){
    const m=/^(textures|banks|coordinates)\/([a-f0-9]{64})\./.exec(name);if(!m)continue;
    if(await digest(data)!==m[2])throw new Error('资源校验失败');
    (m[1]==='banks'?packs:m[1]==='coordinates'?cards:images).push([m[2],data]);
  }
  return {state,original:archive['card.png'],rows,links,blobs:[...blobs],images,packs,cards};
}
