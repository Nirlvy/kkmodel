import * as T from 'three';
import {decode,encode} from '@msgpack/msgpack';
import {unzipSync,zipSync} from 'three/addons/libs/fflate.module.js';
import {palettes} from './wardrobe.js';
import packed from '../原生资源/人物部件.mistassets';
import {faceMatrices,warpFace} from './native-face.js';
import {bodyCurves,bindBodyShape,shapedBodyParent,effectiveBodyValues} from './body-shape.js';
import {makeNativeRig} from './avatar.js';
import {createKKToonMaterial,createOutlineMesh,createBrowOverlay,RENDER_STYLES} from './skin-shader.js';
import {IndexedBank} from './indexed-bank.js';
import {digest,makerPreview} from './cards.js';

export {IndexedBank};

const wearFields=['ClothesTop','ClothesBot','ClothesBra','ClothesShorts','ClothesGloves','ClothesPanst','ClothesSocks','ClothesShoesInner','ClothesShoesOuter'];
const headKeys=['HairBack','HairFront','HairSide','HairOption'];
const v=(a)=>new T.Vector3(...a);
let baseBank,bank,fullStockBank=false;
export const activeBanks=[];
export const hasFullStockBank=()=>fullStockBank;
function decodeBank(bytes){
  let size=0,count=0;
  const zip=unzipSync(bytes,{filter:f=>{
    size+=f.originalSize;if(size>800e6||++count>10000)throw new Error('部件包超出读取上限');
    return f.name==='meshes.msgpack'||/^tex\/[a-f0-9]{24}\.png$/.test(f.name);
  }});
  if(!zip['meshes.msgpack'])throw new Error('缺少模型目录');
  const db=decode(zip['meshes.msgpack'],{maxBinLength:400e6});delete zip['meshes.msgpack'];
  if(!['mist-native-1','mist-native-2','mist-native-3'].includes(db.format)||!Array.isArray(db.joints)||typeof db.models!=='object'||!db.anchors)throw new Error('部件格式无效');
  const legacyFlip=db.format!=='mist-native-3';
  for(const asset of Object.values(db.models)){
    if(!asset||typeof asset.name!=='string'||!Array.isArray(asset.meshes))throw new Error('部件索引无效');
    const flipAsset=legacyFlip&&(asset.cat==='body'||(typeof asset.cat==='number'&&((asset.cat>=105&&asset.cat<=113)||(asset.cat>=200&&asset.cat<=214))));
    for(const m of asset.meshes){
      if(!m.p?.length||m.p.length%12||m.n?.length!==m.p.length||m.uv?.length!==m.p.length/3*2||!Array.isArray(m.parts))throw new Error('部件网格无效');
      if(flipAsset){
        for(const f of ['p','n']){const arr=new Float32Array(m[f].slice().buffer);for(let i=0;i<arr.length;i+=3){arr[i]=-arr[i];arr[i+2]=-arr[i+2];}m[f]=new Uint8Array(arr.buffer);}
      }
    }
  }
  if(legacyFlip){for(const [k,p] of Object.entries(db.anchors))if(!k.startsWith('head/'))db.anchors[k]=[-p[0],p[1],-p[2]];}
  return {...db,zip};
}
function copyCatalog(base){
  return {...base,models:{...base.models},styles:{...base.styles},indexedModels:{...base.indexedModels},
    indexedTextures:{...base.indexedTextures},anchors:{...base.anchors},zip:{...base.zip},sources:{...base.sources}};
}
function catalog(){
  if(!baseBank)baseBank=decodeBank(packed);
  return bank??=copyCatalog(baseBank);
}
function mergeBank(db,extra){
  if(extra.joints.join()!==db.joints.join())throw new Error('部件骨架版本不兼容');
  Object.assign(db.zip,extra.zip);Object.assign(db.sources,extra.sources);
  const installed=[];
  const hasSeparateLineMask=model=>model?.meshes.some(mesh=>mesh.parts.some(part=>Object.hasOwn(part,'lm')));
  for(const [k,model] of Object.entries(extra.models)){
    const existing=db.models[k];
    if(existing?.skinMaps&&!model.skinMaps)continue;
    if(k.startsWith('base|100|')&&hasSeparateLineMask(existing)&&!hasSeparateLineMask(model))continue;
    if(existing&&extra.format==='mist-native-1'&&existing.anchors)continue;
    if(existing&&db.indexedModels[k]&&k.startsWith('base|'))continue;
    db.models[k]=model;delete db.indexedModels[k];installed.push(k);
  }
  for(const [k,val] of Object.entries(extra.anchors))if(!(k in db.anchors))db.anchors[k]=val;
  if(!db.faceTex)db.faceTex=extra.faceTex;if(!db.faceDetail)db.faceDetail=extra.faceDetail;if(!db.faceLine)db.faceLine=extra.faceLine;
  if(!db.bodyTex)db.bodyTex=extra.bodyTex;if(!db.bodyDetail)db.bodyDetail=extra.bodyDetail;if(!db.bodyLine)db.bodyLine=extra.bodyLine;
  return installed;
}
function isFullStock(extra){
  if(extra instanceof IndexedBank)return !!extra.manifest.models['base|body|1']&&extra.manifest.catalog.length>=1200;
  const keys=Object.keys(extra.models);
  return !!extra.models['base|105|303']&&keys.filter(key=>key.startsWith('base|')).length>=556;
}
export function prepareBank(input){
  const source=input instanceof IndexedBank?input:decodeBank(input);
  const data=source instanceof IndexedBank?source.manifest:source;
  if(data.joints.join()!==catalog().joints.join())throw new Error('部件骨架版本不兼容');
  return source;
}
export const bankKeys=source=>Object.keys(source instanceof IndexedBank?source.manifest.models:source.models);
function mergeIndexed(db,source){
  const {manifest}=source;
  for(const row of manifest.catalog){
    const [key,cat,id,name,sex,thumbKey,hasMesh,parentKey,defaultColors,colorFlags,empty]=row;
    db.styles[key]={key,cat,id,name,sex,thumbKey,hasMesh,parentKey,defaultColors,colorFlags,empty,source,
      available:false};
    if(!empty&&!Object.hasOwn(manifest.models,key))continue;
    db.models[key]={name,cat,hasMesh,empty,meshes:[]};
    if(empty)delete db.indexedModels[key];else db.indexedModels[key]=source;
  }
  for(const name of Object.keys(manifest.index))if(name.startsWith('tex/'))db.indexedTextures[name]=source;
  for(const [key,value] of Object.entries(manifest.anchors||{}))if(!(key in db.anchors))db.anchors[key]=value;
  for(const key of ['faceTex','faceDetail','faceLine','bodyTex','bodyDetail','bodyLine'])if(manifest[key])db[key]=manifest[key];
}
function buildCatalog(sources){
  catalog();
  const db=copyCatalog(baseBank);
  for(const source of sources){
    if(source instanceof IndexedBank)mergeIndexed(db,source);else mergeBank(db,source);
  }
  for(const row of Object.values(db.styles))row.available=row.empty||!!db.models[row.key];
  return db;
}
export function rebuildCatalog(enabledSources){
  const sources=[...new Set(enabledSources)],next=buildCatalog(sources);
  activeBanks.splice(0,activeBanks.length,...sources);bank=next;fullStockBank=sources.some(isFullStock);
  return bank;
}
// The embedded legacy pack has meshes but no accessory catalogue metadata.
const embeddedAccessories={
  'base|121|8':{parentKey:'a_n_hair_pony',defaultColors:[[.908,.48033,.48033,1],[0,0,0,1],[0,0,0,1],[1,1,1,1]]},
  'base|123|303':{parentKey:'a_n_earrings_L',defaultColors:[[.601,.92379,1,1],[.94902,.99608,1,1],[1,.98039,.8,1],[1,1,1,1]]},
  'base|124|1':{parentKey:'a_n_bust_f',defaultColors:[[.32353,.77606,1,1],[.11724,0,1,1],[.5,.5,.5,1],[1,1,1,1]]},
  'base|124|22':{parentKey:'a_n_neck',defaultColors:[[1,.87018,.52941,1],[.99265,.99265,.99265,1],[.5,.5,.5,1],[1,1,1,1]]},
  'base|125|300':{parentKey:'a_n_back',defaultColors:[[.8,.8,.8,1],[.54717,.47748,.47748,1],[.36792,.36792,.36792,1],[1,1,1,1]]},
  'base|128|33':{parentKey:'a_n_wrist_L',defaultColors:[[1,.86148,.63971,1],[1,1,1,1],[.90668,.93295,.94853,1],[1,1,1,1]]}
};
export function makerStyles(cat,sex,{builtin=false}={}){
  const active=catalog(),db=builtin?baseBank:active,rows=new Map();
  for(const row of Object.values(db.styles||{}))if(row.cat===cat)rows.set(row.id,row);
  const prefix='base|'+cat+'|';
  for(const [key,model] of Object.entries(db.models))if(key.startsWith(prefix)){
    const id=Number(key.slice(prefix.length));
    if(!rows.has(id))rows.set(id,{key,cat,id,name:model.name,empty:model.empty,available:true,
      parentKey:model.parentKey??embeddedAccessories[key]?.parentKey,
      defaultColors:model.defaultColors??embeddedAccessories[key]?.defaultColors,colorFlags:model.colorFlags});
  }
  const legacy=cat===423?'nip':cat===424?'underhair':null;
  if(legacy)for(const [key,model] of Object.entries(db.models)){
    const old='base|'+legacy+'|';
    if(!key.startsWith(old))continue;
    const id=Number(key.slice(old.length));
    if(!rows.has(id))rows.set(id,{key,cat,id,name:model.name,available:true});
  }
  return [...rows.values()].filter(row=>row.sex===undefined||row.sex<0||row.sex===sex||cat===105&&row.id<=2)
    .filter(row=>!builtin||(!row.empty&&db.models[row.key]&&active.models[row.key]?.kind!=='effect'))
    .sort((a,b)=>a.id-b.id);
}
export function getThumbURL(row){return row?.source&&row.thumbKey?row.source.getThumbURL(row.thumbKey):Promise.resolve(null);}
export async function portableIndexedAssets(keys){
  const db=catalog(),models={},files={},hashes=new Set();
  const collect=value=>{
    if(typeof value==='string'&&/^[a-f0-9]{24}$/.test(value))hashes.add(value);
    else if(value&&typeof value==='object'&&!ArrayBuffer.isView(value))for(const v of Object.values(value))collect(v);
  };
  for(const key of new Set(keys)){
    if(db.indexedModels[key])models[key]=await db.indexedModels[key].ensureModel(key);
    else if(db.styles[key]?.empty)models[key]=db.models[key];
    if(models[key])collect(models[key]);
  }
  if(!Object.keys(models).length)return null;
  const {joints,anchors,sources,faceTex,faceDetail,faceLine,bodyTex,bodyDetail,bodyLine}=db;
  const metadata={format:'mist-native-3',models,joints,anchors,sources,faceTex,faceDetail,faceLine,bodyTex,bodyDetail,bodyLine};
  for(const tex of [faceTex,faceDetail,faceLine,bodyTex,bodyDetail,bodyLine])if(tex)hashes.add(tex);
  for(const hash of hashes){
    const name='tex/'+hash+'.png',source=db.indexedTextures[name];
    if(source)files[name]=[new Uint8Array(await (await source.ensureTexture(hash)).arrayBuffer()),{level:0}];
    else if(db.zip[name])files[name]=[db.zip[name],{level:0}];
  }
  const bytes=zipSync({...files,'meshes.msgpack':encode(metadata)},{level:3});
  return [await digest(bytes),bytes];
}
export async function prepareNative(card,getCatalog=catalog){
  if(!hasNative(card,getCatalog))return null;
  const db=getCatalog(),key=bodyKey(card);
  return db.indexedModels[key]?.ensureModel(key)||db.models[key];
}
export function stageBanks(packs){
  const pending=packs.map(([hash,bytes])=>[hash,{bytes},prepareBank(bytes)]);
  let staged=pending.length?buildCatalog([...activeBanks,...pending.map(([, ,source])=>source)]):null;
  return {
    getCatalog:()=>staged||catalog(),
    commit:()=>{
      if(pending.length)rebuildCatalog([...activeBanks,...pending.map(([, ,source])=>source)]);
      const installed=pending.map(([hash,pack,source])=>[hash,pack,source]);
      pending.length=0;staged=null;return installed;
    }
  };
}
const refs=new WeakMap();
function lookup(c,path,cat,id,alias){
  if(!refs.has(c)){
    const entries=(c.links||[]).filter(r=>typeof r?.ModID==='string'&&typeof r.Property==='string');
    refs.set(c,new Map(entries.map(r=>[c.isCoordinate?r.Property.replace(/^outfit\d+\./,''):r.Property,r])));
  }
  const links=refs.get(c),r=links.get(path)||links.get(alias);
  return r?[r.ModID.toLowerCase(),r.CategoryNo,r.Slot].join('|'):['base',cat,id].join('|');
}
// Both clothing slots reference the same vanilla shoe lookup table.
const wearCategory=i=>Math.min(105+i,112);
function wearKey(c,prefix,i,id){
  const path=prefix+'ChaFileClothes.';
  return lookup(c,path+wearFields[i],wearCategory(i),id,i===5?path+'ClothesPants':undefined);
}
function choices(c,s,coordinate,db=catalog()){
  const suit=coordinate||c.coordinates[s],parts=suit.clothes.parts,acc=suit.accessories?.parts||[],out=[];
  const add=(k,kind,slot,raw,required=true)=>out.push({k,kind,slot,raw,required});
  const who=coordinate||c,prefix=coordinate?'':'outfit'+s+'.';
  add(lookup(c,'ChaFileFace.headId',100,c.face.headId),'head',0,c.face);
  for(const [i,h] of c.hair.parts.slice(0,4).entries()){
    const k=lookup(c,'ChaFileHair.'+headKeys[i],101+i,h.id);
    if(!db.models[k]?.empty)add(k,'hair',i,h);
  }
  const top=parts[0]?.id,sub=([1,2].includes(top)&&suit.clothes.subPartsId?.length)?suit.clothes.subPartsId:null;
  for(const [i,g] of parts.entries()){
    if(!g.id||(i===0&&sub))continue;
    const k=wearKey(who,prefix,i,g.id);
    add(k,'wear',i,g,![2,3].includes(i));
  }
  if(sub){
    const name=top===1?'Sailor':'Jacket',cat=top===1?200:210;
    sub.slice(0,3).forEach((id,i)=>add(lookup(who,prefix+'ChaFileClothes.Clothes'+name+'Sub'+'ABC'[i],cat+i,id),'sub',i,parts[0]));
  }
  for(const [i,a] of acc.entries())if(a.type!==120&&a.type>0)add(lookup(who,prefix+'accessory'+i+'.ChaFileAccessory.PartsInfo.id',a.type,a.id),'acc',i,a);
  return out;
}
function makeupFor(c,suit,coordinate){
  const outfit=coordinate||c.coordinates[suit];
  return outfit?.enableMakeup&&outfit.makeup
    ?{data:outfit.makeup,owner:coordinate||c,prefix:coordinate?'':'outfit'+suit+'.'}
    :{data:c.face.baseMakeup,owner:c,prefix:''};
}
export const bodyKey=card=>card.sex===0?'base|mbody|1':'base|body|1';
const makeupFields=[[401,'eyeshadow'],[402,'cheek'],[403,'lip']];
export function projectDependencies(c,suit,coordinate){
  const {data,owner,prefix}=makeupFor(c,suit,coordinate);
  const f=c.face,b=c.body;
  return [bodyKey(c),'base|400|'+f.detailId,'base|420|'+b.detailId,...choices(c,suit,coordinate).map(r=>r.k),
    ...makeupFields.map(([cat,key])=>lookup(owner,prefix+'ChaFileMakeup.'+key+'Id',cat,data?.[key+'Id'])),
    ...[[404,'lipLineId'],[406,'eyebrowId'],[407,'whiteId'],[410,'hlUpId'],[411,'hlDownId'],
      [412,'eyelineUpId'],[413,'eyelineDownId'],[414,'noseId']].map(([cat,key])=>lookup(c,'ChaFileFace.'+key,cat,f[key])),
    ...(f.pupil||[]).flatMap((p,i)=>[lookup(c,'ChaFileFace.Pupil'+(i+1),408,p.id),'base|409|'+p.gradMaskId]),
    ...(b.paintId||[]).map((id,i)=>lookup(c,'ChaFileBody.Paint'+(i+1),421,id)),
    lookup(c,'ChaFileBody.sunburnId',422,b.sunburnId),lookup(c,'ChaFileBody.nipId',423,b.nipId),
    lookup(c,'ChaFileBody.underhairId',424,b.underhairId),'base|nip|'+b.nipId,'base|underhair|'+b.underhairId,
    lookup(c,'ChaFileHair.glossId',433,c.hair.glossId,'ChaFileHair.HairGloss'),
    ...(b.paintLayoutId||[]).map(id=>'base|3|'+id)
  ];
}
function hairMounted(d,list,db=catalog()){
  const key=d.raw.parentKey?.toLowerCase()||'';
  return key.startsWith('a_n_hair_')||key.startsWith('a_n_head')&&!list.some(r=>r.kind==='hair'&&r.slot<2&&!db.models[r.k]?.empty);
}
export function retainedHair(c,refs,suit){
  return refs.filter(d=>d.kind==='acc'&&hairMounted(d,refs)).map(d=>({
    k:d.k,kind:d.kind,slot:d.slot,raw:d.raw,look:d.look,required:d.required,
    materialSlot:d.materialSlot??d.slot,materialSuit:d.materialSuit??suit,
    materialCoordinate:d.materialCoordinate
  }));
}

export const renderDefaults={style:'kks',toon:true,shadow:.22,warmth:.44,gloss:.52,rim:.24,softFace:true,brows:true,outline:1.25,outlineColor:'#3b364a',light:[.34,.58],bloom:.20,mood:'sky',backdrop:'beach'};
export {RENDER_STYLES};
export const expressionPresets={smile:{mouthSmile:.23,browHappy:.4},laugh:{smileEye:.76,mouthSmile:.85},wink:{winkL:1,mouthSmile:.46},
  shy:{shy:.76,browShy:.65,mouthSmile:.16},surprise:{mouthOpen:.94},closed:{blink:1,mouthSmile:.18}};
export function preferredSuit(c,db=catalog()){
  const hasWear=s=>choices(c,s,null,db).some(r=>r.kind==='wear'||r.kind==='sub');
  if(Number.isInteger(c.savedSuit)&&c.coordinates[c.savedSuit]&&(hasWear(c.savedSuit)||!c.coordinates.some((_,s)=>hasWear(s))))return c.savedSuit;
  const all=c.coordinates.map((_,s)=>{const refs=choices(c,s,null,db).filter(r=>r.required);
    const matched=refs.filter(r=>db.models[r.k]);
    const headWords=new Set(matched.filter(r=>r.kind==='acc'&&r.raw.parentKey?.includes('head')).flatMap(r=>db.models[r.k].name.toLowerCase().split(/[^a-z0-9]+/)).filter(w=>w.length>2&&!['hair','front','back','head','side','acc','app','long','short','the'].includes(w)));
    const coordinated=matched.filter(r=>r.kind==='wear'&&db.models[r.k].name.toLowerCase().split(/[^a-z0-9]+/).some(w=>headWords.has(w))).length;
    const n=matched.length;return {s,coordinated,score:n/(refs.length||1),n};});
  all.sort((a,b)=>b.coordinated-a.coordinated||b.n-a.n||b.score-a.score||Number(b.s===c.savedSuit)-Number(a.s===c.savedSuit)||Number(b.s===c.backSuit)-Number(a.s===c.backSuit)||a.s-b.s);
  return all[0].s;
}
export function hasNative(c,getCatalog=catalog){
  if(!c||!['KK','KKS'].includes(c.game)||![0,1].includes(c.sex))return false;
  const k=lookup(c,'ChaFileFace.headId',100,c.face.headId);
  const {models}=getCatalog();
  return !!(models[k]?.hasMesh||models[k]?.meshes?.length)&&!!(models[bodyKey(c)]?.hasMesh||models[bodyKey(c)]?.meshes?.length);
}
const typeArray=(a,C)=>new C(a.slice().buffer);
const isStubColor=col=>Array.isArray(col)&&col.length>=4&&col.every(x=>x===.5);
function faceTint(col,def){return Array.isArray(col)&&!isStubColor(col)?new T.Color().setRGB(...col.slice(0,3),T.SRGBColorSpace):new T.Color(def);}
function bodyPaintPlacement(layout,cardLayout=[]){
  const [x=.5,y=.5,rotation=.5,scale=.5]=cardLayout.map(value=>T.MathUtils.clamp(value,0,1));
  const field=(key,fallback)=>layout?.[key]!==undefined&&Number.isFinite(Number(layout[key]))?Number(layout[key]):fallback;
  // CreateBodyTexture interpolates the two center ranges in reverse for X/Y and forward for scale.
  const cx=field('CenterX',.345)+(1-2*x)*field('MoveX',.085);
  const cy=field('CenterY',-.365)+(1-2*y)*field('MoveY',.105);
  const zoom=field('CenterScale',-5.5)+(2*scale-1)*field('AddScale',4.5);
  return [cx,1+cy,(2*rotation-1)*Math.PI,1/Math.max(1,Math.abs(zoom))];
}
function srgbRGB(col,def){
  const c=col?.isColor?col:faceTint(col,def),out={r:0,g:0,b:0};c.getRGB(out,T.SRGBColorSpace);
  return [Math.round(T.MathUtils.clamp(out.r,0,1)*255),Math.round(T.MathUtils.clamp(out.g,0,1)*255),Math.round(T.MathUtils.clamp(out.b,0,1)*255)];
}
const srgbHex=(col,def)=>'#'+srgbRGB(col,def).map(x=>x.toString(16).padStart(2,'0')).join('');
function irisTexture(color){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
  const cx=canvas.getContext('2d'),grad=cx.createLinearGradient(0,15,0,116);
  grad.addColorStop(0,'#332733');grad.addColorStop(.53,'#435b61');grad.addColorStop(.85,'#'+color.getHexString());grad.addColorStop(1,'#cfebe3');
  cx.beginPath();cx.ellipse(64,64,43,57,0,0,Math.PI*2);cx.fillStyle=grad;cx.fill();cx.strokeStyle='#604f55';cx.lineWidth=4;cx.stroke();
  cx.beginPath();cx.ellipse(64,63,14,27,0,0,Math.PI*2);cx.fillStyle='#34424c';cx.fill();
  cx.beginPath();cx.ellipse(48,36,9,10,0,0,Math.PI*2);cx.fillStyle='white';cx.fill();const t=new T.CanvasTexture(canvas);t.colorSpace=T.SRGBColorSpace;return t;
}
function jointName(name){
  const names={'腰':'cf_j_waist01','胸':'cf_j_spine02','头':'cf_j_head'};
  const limb={'肩':'arm00','肘':'forearm01','腕':'hand','髋':'thigh00','膝':'leg01','踝':'leg03'};
  return names[name]||'cf_j_'+limb[name[1]]+'_'+(name[0]==='左'?'l':'r');
}
function maskBodyMesh(mesh,uniforms){
  const declarations='uniform sampler2D uBodyMaskTex;\nuniform float uHasBodyMask;\n';
  const discard='if(uHasBodyMask>0.5 && texture2D(uBodyMaskTex,vTex).r<0.5)discard;';
  const fragment=source=>declarations+source.replace(/void main\(\)\s*{/,match=>match+'\n'+discard);
  for(const material of [...mesh.material,...(mesh.userData.outline?.material||[])]){
    Object.assign(material.uniforms,uniforms);material.fragmentShader=fragment(material.fragmentShader);
  }
  const depth=new T.MeshDepthMaterial({depthPacking:T.RGBADepthPacking});
  depth.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,uniforms);
    const varying='varying vec2 vTex;\n';
    shader.vertexShader=varying+shader.vertexShader.replace('#include <uv_vertex>','#include <uv_vertex>\nvTex=uv;');
    shader.fragmentShader=fragment(varying+shader.fragmentShader);
  };
  mesh.customDepthMaterial=depth;
  if(mesh.isSkinnedMesh)mesh.onBeforeShadow=mesh.onBeforeRender;
}

function skirtVertices(mesh,position,hipY){
  if(!mesh.shapeBones||!mesh.shapeIndices)return null;
  const skirt=mesh.shapeBones.map(([name])=>/^cf_[js]_sk_/i.test(name));
  if(!skirt.some(Boolean))return null;
  const indices=typeArray(mesh.shapeIndices,Uint16Array),weights=typeArray(mesh.sw,Float32Array);
  let hem=Infinity,waist=-Infinity;
  const vertices=[];
  for(let i=0;i<position.count;i++){
    let weight=0;
    for(let j=4*i;j<4*i+4;j++)if(skirt[indices[j]])weight+=weights[j];
    if(weight<=.001)continue;
    const y=position.getY(i);
    hem=Math.min(hem,y);waist=Math.max(waist,y);vertices.push(i);
  }
  if(hem>=hipY-.05)return null;
  const seams=new Map();
  for(const i of vertices){
    const y=position.getY(i),fade=T.MathUtils.smoothstep(waist-y,0,Math.min(.10,waist-hem));
    if(!fade)continue;
    const key=[position.getX(i),y,position.getZ(i)].map(v=>Math.round(v*1e6)).join('/');
    if(seams.has(key))seams.get(key).indices.push(i);
    else seams.set(key,{indices:[i],fade});
  }
  return {vertices:[...seams.values()],count:vertices.length,maxPush:Math.min(.34,.16+.36*(waist-hem))};
}

function skirtSolver(it,attach,sk,curves){
  const inverse=new T.Matrix4(),affine=new T.Matrix3(),linear=new Float64Array(12);
  const matrices=sk.bones.map(()=>new T.Matrix4());
  const legs=['左','右'].map(side=>['髋','膝','踝'].map(name=>({bone:it.joints[side+name],point:new T.Vector3()})));
  const capsules=legs.flatMap(leg=>[0,1].map(i=>({
    start:leg[i].point,end:leg[i+1].point,axis:new T.Vector3(),length:0,radius:0
  })));
  const center=new T.Vector3(),restCenter=new T.Vector3(),outward=new T.Vector3(),waistRotation=new T.Quaternion();
  const original=new T.Vector3(),posed=new T.Vector3(),displacement=new T.Vector3(),back=new T.Vector3(),relative=new T.Vector3();

  function skin(mesh,i){
    const {skinIndex,skinWeight}=mesh.geometry.attributes;
    linear.fill(0);
    for(let j=i*4;j<i*4+4;j++){
      const w=skinWeight.array[j];if(!w)continue;
      const m=matrices[skinIndex.array[j]].elements;
      for(let k=0;k<12;k++)linear[k]+=w*m[k+Math.floor(k/3)];
    }
  }
  function sphereExit(point,origin,direction,radius){
    relative.subVectors(point,origin);
    const dot=relative.dot(direction),disc=dot*dot+radius*radius-relative.lengthSq();
    if(disc<=0)return 0;
    return (-dot+Math.sqrt(disc))*T.MathUtils.smoothstep(disc,0,radius*radius*.035);
  }
  function capsuleExit(point,direction,{start,end,axis,length,radius}){
    relative.subVectors(point,start);
    const height=relative.dot(axis),slope=direction.dot(axis);
    const a=1-slope*slope,b=relative.dot(direction)-height*slope;
    const disc=b*b-a*(relative.lengthSq()-height*height-radius*radius);
    let exit=0;
    if(disc>0&&a>1e-7){
      const t=(-b+Math.sqrt(disc))/a,y=height+t*slope;
      if(y>=0&&y<=length)exit=t*T.MathUtils.smoothstep(disc,0,a*radius*radius*.035);
    }
    return Math.max(exit,sphereExit(point,start,direction,radius),sphereExit(point,end,direction,radius));
  }
  return (skirts,values,sway)=>{
    if(!skirts.some(({mesh})=>mesh.visible))return;
    attach.updateWorldMatrix(true,false);inverse.copy(attach.matrixWorld).invert();
    it.joints['腰'].updateWorldMatrix(true,true);
    waistRotation.copy(it.joints['腰'].quaternion);
    for(const [i,bone] of sk.bones.entries())matrices[i].multiplyMatrices(inverse,bone.matrixWorld).multiply(sk.boneInverses[i]);
    for(const leg of legs)for(const {bone,point} of leg)point.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(inverse);
    let spread=0;
    for(const capsule of capsules){
      capsule.length=capsule.axis.subVectors(capsule.end,capsule.start).length();capsule.axis.divideScalar(capsule.length);
      spread=Math.max(spread,Math.hypot(capsule.axis.x,capsule.axis.z));
    }
    const flex=T.MathUtils.smoothstep(spread,.055,.29);
    for(const [i,side] of ['L','R'].entries()){
      for(const j of [0,1]){
        const cap=capsules[2*i+j];
        const name=j?'leg01':'thigh01',curve='cf_a_'+name+'_'+side;
        const shape=curves.has(curve)?curves.evaluate(curve,values):null;
        const thickness=shape?Math.max(shape[6],shape[8]):1+((values[j?34:28]??.5)-.5)*.28;
        cap.radius=(j?.058+.012*flex:.099+.041*flex)*thickness+.009;
      }
    }
    center.copy(legs[0][0].point).lerp(legs[1][0].point,.5);
    restCenter.copy(legs[0][0].bone.position).lerp(legs[1][0].bone.position,.5).add(it.joints['腰'].position);
    for(const {mesh,vertices,shapedPos,maxPush} of skirts){
      if(!mesh.visible)continue;
      const position=mesh.geometry.attributes.position,output=position.array;
      let changed=false;
      for(const {indices,fade} of vertices){
        const first=indices[0];skin(mesh,first);
        original.fromArray(shapedPos,first*3);
        const {x,y,z}=original,m=linear;
        posed.set(m[0]*x+m[3]*y+m[6]*z+m[9],m[1]*x+m[4]*y+m[7]*z+m[10],m[2]*x+m[5]*y+m[8]*z+m[11]);
        // Follow the authored outside of each panel, including when a leg has already crossed it.
        outward.subVectors(original,restCenter).setY(0).applyQuaternion(waistRotation);
        if(outward.lengthSq()<1e-8)outward.subVectors(posed,center);
        outward.setY(0).normalize();
        let push=0;
        for(const capsule of capsules)push=Math.max(push,capsuleExit(posed,outward,capsule));
        push=Math.min(maxPush,push)*fade;
        displacement.copy(outward).multiplyScalar(push);
        displacement.x+=sway*fade;
        displacement.y=push*.10;
        for(const i of indices){
          if(i!==first)skin(mesh,i);
          back.copy(displacement).applyMatrix3(affine.set(m[0],m[3],m[6],m[1],m[4],m[7],m[2],m[5],m[8]).invert());
          const j=3*i,px=Math.fround(shapedPos[j]+back.x),py=Math.fround(shapedPos[j+1]+back.y),pz=Math.fround(shapedPos[j+2]+back.z);
          if(output[j]===px&&output[j+1]===py&&output[j+2]===pz)continue;
          position.setXYZ(i,px,py,pz);changed=true;
        }
      }
      if(changed)position.needsUpdate=true;
    }
  };
}

export function makeNative(original,getCatalog=catalog,preparedBody){
  let c=original;
  let db=getCatalog();
  const key=bodyKey(c),body=preparedBody||db.models[key],male=c.sex===0;
  const anchors={...(male?{}:db.anchors),...body.anchors};
  const abs=Object.fromEntries(db.joints.map(name=>[name,v(anchors[jointName(name)])]));
  const it=makeNativeRig(c,abs),figure=it.figure;
  const sk=new T.Skeleton(db.joints.map(n=>it.joints[n]));it.object.updateMatrixWorld(true);sk.calculateInverses();
  const inverse=sk.boneInverses.map(m=>m.clone());const attach=new T.Group();figure.add(attach);
  const partsBySlot={};const mounts={};
  for(const kind of ['wear','hair'])for(let i=0;i<(kind==='wear'?9:4);i++){const k=kind+'/'+i;partsBySlot[k]=[];mounts[k]=new T.Group();
    const parent=kind==='hair'?'头':i===0?'胸':'腰';it.joints[parent].add(mounts[k]);}
  const curves=bodyCurves(body.shapeCurves),deformers=[],skirts=[];
  const solveSkirt=skirtSolver(it,attach,sk,curves);
  let shapeValues=effectiveBodyValues(c,c.body.shapeValueBody,c.nipStandRate);
  let skirtSway=0;
  function updateSkirt(sway=skirtSway){
    skirtSway=sway;
    if(skirts.length)solveSkirt(skirts,shapeValues,sway);
  }
  const headMeshes=[],headMounts=[],bodyMounts=[],coordinateCards=new Map(),coordinateIds=new WeakMap(),coordinateHair=new Map();
  let lastRows=[],headModel,headWarp,nextCoordinate=0,dressRevision=0,released=false;
  let effectiveCoordinates=coordinateCards;
  const coverage=Object.fromEntries(['body','bra','inner'].map(key=>[key,{
    uniforms:{uBodyMaskTex:{value:null},uHasBodyMask:{value:0}},images:[]
  }]));
  Object.assign(it,{coordinateCards,nipStandRate:c.nipStandRate,faceValues:c.face.shapeValueFace.slice(),expression:{preset:'neutral',blink:0,mouth:0,blush:0,lookAt:false},
    clothingState:'full',partVisibility:{},renderSettings:{...renderDefaults}});const textureCache=new Map(),usedTextures=new Set();
  const skin=new T.Color();
  const realMeshes=[],pending=new Set(),textureErrors=new Set();
  function clear(){
    for(const o of realMeshes){
      for(const mesh of [o,o.userData.outline,o.userData.browOverlay].filter(Boolean)){mesh.removeFromParent();for(const m of mesh.material)m.dispose();}
      o.geometry.dispose();o.customDepthMaterial?.dispose();
    }
    realMeshes.length=skirts.length=0;for(const k of Object.keys(partsBySlot))partsBySlot[k]=[];
  }
  function bytesTexture(id,b,linear=false,clamp=false){
    if(!b)return null;
    usedTextures.add(id);if(textureCache.has(id))return textureCache.get(id);
    const t=new T.Texture();
    t.colorSpace=linear?T.NoColorSpace:T.SRGBColorSpace;t.wrapS=t.wrapT=clamp?T.ClampToEdgeWrapping:T.RepeatWrapping;t.anisotropy=4;
    textureCache.set(id,t);
    const ready=(async()=>{
      const raw=typeof b==='function'?await b():b;
      if(t.userData.released||!raw)return;
      const url=URL.createObjectURL(raw instanceof Blob?raw:new Blob([raw],{type:'image/png'}));
      try{
        t.image=await new T.ImageLoader().loadAsync(url);
        if(t.userData.released)return;
        t.needsUpdate=true;
        for(const refresh of t.userData.refresh||[])refresh();
        delete t.userData.refresh;
        it.repaint?.();
      }finally{URL.revokeObjectURL(url);}
    })().catch(error=>{
      if(!t.userData.released){textureErrors.add(error);textureCache.delete(id);}
    }).finally(()=>pending.delete(ready));
    pending.add(ready);return t;
  }
  const layered=new Map();
  function releaseTexture(texture){
    texture.userData.released=true;
    delete texture.userData.refresh;
    texture.dispose();
  }
  function pruneTextures(){
    for(const [id,texture] of textureCache)if(!usedTextures.has(id)){
      releaseTexture(texture);textureCache.delete(id);layered.delete(id);
    }
  }
  function layers(id,baseTexture,overlayBytes,baseColor,hideBase){
    if(!overlayBytes)return baseTexture;
    if(overlayBytes.length<24)return baseTexture;
    const hdr=new DataView(overlayBytes.buffer,overlayBytes.byteOffset,overlayBytes.byteLength),w=hdr.getUint32(16),h=hdr.getUint32(20);
    if(hdr.getUint32(0)!==0x89504e47||!w||!h||w>8192||h>8192||w*h>24e6)return baseTexture;
    const over=bytesTexture('overlay/'+id,overlayBytes);
    usedTextures.add(id);if(layered.has(id))return layered.get(id);
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const texture=new T.CanvasTexture(canvas);texture.colorSpace=T.SRGBColorSpace;texture.wrapS=texture.wrapT=T.RepeatWrapping;layered.set(id,texture);textureCache.set(id,texture);
    const paint=()=>{if(texture.userData.released||!over.image?.width||(!hideBase&&baseTexture&&!baseTexture.image?.width))return;
      const ctx=canvas.getContext('2d');ctx.clearRect(0,0,canvas.width,canvas.height);
      if(!hideBase){ctx.fillStyle=baseColor;ctx.fillRect(0,0,canvas.width,canvas.height);
        if(baseTexture?.image)ctx.drawImage(baseTexture.image,0,0,canvas.width,canvas.height);}
      ctx.drawImage(over.image,0,0);texture.needsUpdate=true;it.repaint?.();};
    for(const src of [over,baseTexture])if(src&&!src.image?.complete)src.userData.refresh=(src.userData.refresh||[]).concat(paint);
    paint();return texture;
  }

  function bankTexture(hash,linear=false,clamp=false){
    if(!hash)return null;
    const path='tex/'+hash+'.png',source=db.indexedTextures[path];
    return bytesTexture(hash+(linear?'/data':'')+(clamp?'/clamp':''),source?()=>source.ensureTexture(hash):db.zip[path],linear,clamp);
  }
  function faceTexture(cat,slot,field,owner=c){
    const key=field?lookup(owner,field,cat,slot):'base|'+cat+'|'+slot;
    return bankTexture(db.models[key]?.image);
  }
  function faceOverlay(cat,slot,field){
    const requested=db.models[lookup(c,'ChaFileFace.'+field,cat,slot)];
    const texture=bankTexture(requested?.image);
    if(texture||requested?.empty)return texture;
    const prefix='base|'+cat+'|',stock=bankTexture(db.models[prefix+'0']?.image);
    if(stock||cat===408)return stock;
    const lowest=Object.keys(db.models).filter(k=>k.startsWith(prefix)&&db.models[k].image)
      .sort((a,b)=>Number(a.slice(prefix.length))-Number(b.slice(prefix.length)))[0];
    return bankTexture(db.models[lowest]?.image);
  }
  function paintTexture(id,base,tint,stamps,{iris=false,rawIris=false,gradient=null,pupil,overlayOnly=false}={}){
    usedTextures.add(id);if(layered.has(id))return layered.get(id);
    const canvas=document.createElement('canvas'),stamp=document.createElement('canvas'),size=iris?512:1024;
    canvas.width=canvas.height=stamp.width=stamp.height=size;
    const ctx=canvas.getContext('2d'),ink=stamp.getContext('2d'),texture=new T.CanvasTexture(canvas);
    texture.colorSpace=T.SRGBColorSpace;layered.set(id,texture);textureCache.set(id,texture);
    const paint=()=>{
      if(texture.userData.released)return;
      ctx.clearRect(0,0,size,size);
      if(base?.image?.width)ctx.drawImage(base.image,0,0,size,size);
      if(tint&&(!base||base.image?.width)){
        ctx.globalCompositeOperation=base?'multiply':'source-over';
        ctx.fillStyle=srgbHex(tint,'#fff');ctx.fillRect(0,0,size,size);
        if(base){ctx.globalCompositeOperation='destination-in';ctx.drawImage(base.image,0,0,size,size);}
      }
      const add=(tex,value,dx=0,dy=0,boost=1,placement)=>{
        if(!tex?.image?.width)return;
        ink.clearRect(0,0,size,size);ink.globalCompositeOperation='source-over';ink.globalAlpha=1;
        ink.drawImage(tex.image,0,0,size,size);
        if(value){ink.globalCompositeOperation='source-in';ink.fillStyle=srgbHex(value,'#fff');ink.globalAlpha=T.MathUtils.clamp((value[3]??1)*boost,0,1);ink.fillRect(0,0,size,size);}
        if(placement){
          const [x,y,rotation,scale]=placement;
          ctx.save();ctx.translate(x*size,(1-y)*size);ctx.rotate(rotation);
          const extent=scale*size;ctx.drawImage(stamp,-extent/2,-extent/2,extent,extent);ctx.restore();
        }else ctx.drawImage(stamp,dx,dy);
      };
      ctx.globalCompositeOperation='source-atop';
      if(iris){
        if(gradient?.image?.width&&rawIris){
          ink.clearRect(0,0,size,size);ink.globalCompositeOperation='source-over';ink.globalAlpha=1;
          const scale=.5+(pupil.gradScale??.5);
          ink.drawImage(gradient.image,(1-scale)*size/2,((1-scale)/2+((pupil.gradOffsetY??.5)-.5)*.18)*size,size*scale,size*scale);
          const img=ink.getImageData(0,0,size,size),d=img.data,[r,g,b]=srgbRGB(pupil.subColor,'#7864b8');
          const blend=T.MathUtils.clamp(pupil.gradBlend??.55,0,1);
          for(let i=0;i<d.length;i+=4){const lum=d[i]/255;d[i]=r;d[i+1]=g;d[i+2]=b;d[i+3]=Math.round(lum*blend*255);}
          ink.putImageData(img,0,0);
          ctx.drawImage(stamp,0,0);
        }
        if(rawIris){
          const shade=ctx.createLinearGradient(0,size*.06,0,size*.52);
          shade.addColorStop(0,'rgba(48,26,92,0.62)');shade.addColorStop(1,'rgba(48,26,92,0)');
          ctx.fillStyle=shade;ctx.fillRect(0,0,size,size);
        }
      }
      if(iris||overlayOnly)ctx.globalCompositeOperation='source-over';
      for(const [tex,value,y=.5,x=.5,boost=1,placement] of stamps)add(tex,value,(x-.5)*size*.12,(y-.5)*size*.12,boost,placement);
      ctx.globalCompositeOperation='source-over';texture.needsUpdate=true;it.repaint?.();
    };
    for(const tex of [base,gradient,...stamps.map(([t])=>t)])if(tex&&!tex.image?.complete)tex.userData.refresh=(tex.userData.refresh||[]).concat(paint);
    paint();return texture;
  }

function material(part,mesh,d,suit,images){
  const materialName=part.m.toLowerCase(),name=mesh.name.toLowerCase(),kind=d.kind;
  const type={acc:2,wear:1,sub:1,hair:3,head:4,body:4}[kind],slot=d.materialSlot??(kind==='sub'?0:d.slot);
  const coord=effectiveCoordinates.get(suit),materialSuit=d.materialSuit??suit;
  const local=[1,2].includes(type)?(d.materialSuit===undefined?coord:d.materialCoordinate):null;
  const overrides=(local?local.nativeMaterial:c.nativeMaterial)||{};
  const match=p=>p.ObjectType===type&&p.Slot===slot&&p.MaterialName?.toLowerCase()===materialName&&(![1,2].includes(type)||local||p.CoordinateIndex===materialSuit);
  const prop=(list,key)=>list?.find(p=>match(p)&&p.Property?.replace(/^_/,'').toLowerCase()===key.toLowerCase());
  const rep=!d.look?.maps?.[materialName]&&prop(overrides.props,'MainTex');
  const cacheKey=(local?coordinateId(coordinateCards.get(suit)||local):materialSuit)+'/'+d.k+'/'+slot+'/'+materialName;
  const head=kind==='head',names=materialName+' '+name;
  const white=head&&/sirome/.test(names),iris=head&&!white&&(/hitomi/.test(materialName)||/hitomi_[lr]02$/.test(name));
  const brow=head&&/mayuge/.test(names),line=head&&/eyeline/.test(names),nose=head&&/noseline/.test(names),lash=head&&/eyelash/.test(names);
  const detailLayer=brow||line||nose||lash;
  const face=head&&!iris&&!white&&!detailLayer&&(name==='cf_o_face'||materialName.startsWith('cf_m_face_'));
  const custom=d.look?.maps?.[materialName];
  const replacement=(custom&&bytesTexture('p/'+custom,images.get(custom)))||
    (rep&&bytesTexture('override/'+cacheKey,overrides.tex?.[rep.TexID]));
  const embedded=head&&!face&&[d.model.listTex,db.faceTex].includes(part.t)?null:part.t;
  let map=replacement||(rep?null:bankTexture(embedded||(!head||face?d.model.listTex:null)));
  const ov=c.nativeMaterial?.overlay,ids=ov?.lookup?.[suit]||{};
  const overlay=i=>ov?.images?.['_TextureID_'+ids[i]];
  const garmentSlots=['ct_top_parts_A','ct_clothesBot','ct_bra','ct_shorts','ct_gloves','ct_panst','ct_socks','ct_shoes_inner','ct_shoes_outer'];
  const clothesLayers=overrides.clothes?.[local?0:suit]||overrides.clothes;
  const clothesLayer=d.look?.overlay?[images.get(d.look.overlay),d.look.hide]:clothesLayers?.[kind==='sub'?'ct_top_parts_'+'ABC'[d.slot]:garmentSlots[slot]];
  if((kind==='wear'||kind==='sub')&&clothesLayer&&!/light|lace/.test(materialName))map=layers('clothes/'+cacheKey+'/'+(d.look?.overlay||''),map,clothesLayer[0],'#ffffff',!map&&clothesLayer[1]);
  const f=c.face;
  const isMainBody=kind==='body'&&name==='o_body_a',skinDetail=face||kind==='body';
  let color=faceTint(part.c?._Color,'#fff'),mask=bankTexture(part.cm,true),skinOverlay=null;
  if(face){
    const {data,owner,prefix}=makeupFor(c,suit,coord);
    const stamps=makeupFields.map(([cat,key])=>[faceTexture(cat,data?.[key+'Id'],prefix+'ChaFileMakeup.'+key+'Id',owner),
      data?.[key+'Color'],.5,.5,cat===402?1.35:1]);
    stamps.push([faceTexture(404,f.lipLineId,'ChaFileFace.lipLineId'),f.lipLineColor]);
    stamps.push([bytesTexture('eye-face/'+suit,overlay(2)),null]);
    const faceKey='face/'+cacheKey+'/'+JSON.stringify([data,f.lipLineId,f.lipLineColor]);
    if(stamps.some(([tex])=>tex))skinOverlay=paintTexture(faceKey,null,null,stamps,{overlayOnly:true});
    map=map||bankTexture(db.faceTex);color.copy(skin);mask=null;
  }else if(kind==='body'){
    if(name==='o_tang'){color.set('#e88c92');mask=null;}
    else if(name==='o_mnpa'||name==='o_mnpb'){
      const sub=faceTint(c.body.skinSubColor,'#e89c8f');
      color.copy(skin).lerp(sub,.32);mask=null;
    }else{
      map=layers('body/'+suit,map||bankTexture(d.model.skinMaps?.albedo||db.bodyTex),overlay(4),'#ffffff',false);color.copy(skin);mask=null;
      if(isMainBody){
        const b=c.body,sun=b.sunburnId>0?faceTexture(422,b.sunburnId,'ChaFileBody.sunburnId'):null;
        const stamps=[[sun,b.sunburnColor]];
        for(const [i,id] of (b.paintId||[]).entries()){
          if(id<=0)continue;
          const tex=faceTexture(421,id,'ChaFileBody.Paint'+(i+1));
          const layout=db.models['base|3|'+b.paintLayoutId?.[i]]?.data;
          const placement=bodyPaintPlacement(layout,b.paintLayout?.[i]);
          stamps.push([tex,b.paintColor?.[i],.5,.5,1,placement]);
        }
        if(stamps.some(([tex])=>tex))skinOverlay=paintTexture('body-paint/'+suit+'/'+JSON.stringify(
          [b.sunburnId,b.sunburnColor,b.paintId,b.paintColor,b.paintLayoutId,b.paintLayout]),null,null,stamps,{overlayOnly:true});
      }
    }
  }else if(iris){
    const right=/_r/i.test(mesh.name),pupil=f.pupil?.[Number(right)]||{},pupilColor=faceTint(pupil.baseColor,'#66b5b8');
    const painted=bytesTexture('eye-overlay/'+suit+'/'+right,overlay(right?10:8)||overlay(8));
    const rawIris=!(painted||replacement)&&faceOverlay(408,pupil.id,'Pupil'+(right?2:1));
    map=painted||replacement||rawIris;
    if(!map){
      const key='iris/'+right+'/'+JSON.stringify(pupil.baseColor);
      usedTextures.add(key);
      if(!textureCache.has(key))textureCache.set(key,irisTexture(pupilColor));
      map=textureCache.get(key);
    }
    map=paintTexture('iris-final/'+cacheKey+'/'+right+'/'+JSON.stringify([pupil,f.hlUpId,f.hlDownId,f.hlUpColor,f.hlDownColor]),map,rawIris?pupilColor:null,c.hideEyesHighlight?[]:[
      [faceTexture(410,f.hlUpId,'ChaFileFace.hlUpId'),f.hlUpColor,f.hlUpY,f.hlUpX],
      [faceTexture(411,f.hlDownId,'ChaFileFace.hlDownId'),f.hlDownColor,f.hlDownY,f.hlDownX]
    ],{iris:true,rawIris,gradient:rawIris?faceTexture(409,pupil.gradMaskId):null,pupil});
    color.set('white');mask=null;
  }else if(white){
    color=faceTint(f.whiteBaseColor,'#fffaf6');mask=null;
    const shadow=faceTexture(407,f.whiteId,'ChaFileFace.whiteId');
    if(shadow&&!isStubColor(f.whiteSubColor))map=paintTexture('sclera/'+cacheKey,null,color,[[shadow,f.whiteSubColor]],{});
    if(map)color.set('white');
  }else if(brow){
    map=replacement||faceOverlay(406,f.eyebrowId,'eyebrowId');
    color=faceTint(f.eyebrowColor,'#675a59');mask=null;
  }else if(line){
    const down=/down|low/.test(materialName+' '+name),tag=down?'eyelineDownId':'eyelineUpId';
    map=replacement||faceOverlay(down?413:412,f[tag],tag);
    color=faceTint(f.eyelineColor,'#463e48');mask=null;
  }else if(nose){
    map=replacement||faceOverlay(414,f.noseId,'noseId');color.set('#a9766d');mask=null;
  }else if(kind==='hair')color=faceTint(d.raw.baseColor,'#74665e');
  const clothes=kind==='wear'||kind==='sub',accessory=kind==='acc';
  const channels=mesh.channels??(clothes?7:accessory?7:0);
  const chosen=clothes?d.raw.colorInfo?.map(info=>info?.baseColor):accessory?d.raw.color:null;
  const tint=(i,fallback)=>faceTint(channels&(1<<i)?chosen?.[i]:null,fallback);
  if(chosen){
    if(channels&8){color=tint(3,'#fff');mask=null;}
    else if(channels&1&&(accessory||mask||!map||mesh.channels!==undefined))color=tint(0,'#e4e2de');
  }
  const colors=[1,2].map(i=>channels&(1<<i)&&chosen?.[i]?tint(i,'#fff'):faceTint(part.c?.['_Color'+(i+1)],'#fff'));
  const overrideColor=(key,fallback)=>{
    const value=prop(overrides.colors,key)?.Value;
    if(Array.isArray(value))return faceTint(value,'#fff');
    if(value&&Number.isFinite(value.r))return faceTint([value.r,value.g,value.b],'#fff');
    return fallback;
  };
  const floats={...((part.f instanceof Uint8Array)?{}:part.f)};
  for(const key of ['_ShadowExtend','_LineWidthS','_rimV','_rimpower','_SpecularPower']){
    const value=Number(prop(overrides.floats,key)?.Value??d.look?.rims?.[materialName]?.[key.slice(1).toLowerCase()]);
    if(Number.isFinite(value))floats[key]=value;
  }
  const flat=detailLayer||iris||white;
  const hairGloss=kind==='hair'||kind==='acc'&&/hair|twintail|髪|发/i.test(d.model.name+' '+materialName);
  const useHairGrad=kind==='hair'&&Array.isArray(d.raw.startColor)&&!isStubColor(d.raw.startColor)&&Array.isArray(d.raw.endColor)&&!isStubColor(d.raw.endColor);
  const style=face?db.models['base|400|'+f.detailId]:isMainBody&&!male?db.models['base|420|'+c.body.detailId]:null;
  const detailTex=bankTexture((isMainBody?d.model.skinMaps?.detailMask:part.dm),true);
  const lineTex=bankTexture(style?.line||(isMainBody?d.model.skinMaps?.lineMask||part.lm||db.bodyLine:face?part.lm:part.lm||part.dm),true);
  const detailPower=T.MathUtils.clamp((face?f.detailPower:c.body.detailPower)??.5,0,1);
  const skinSubColor=faceTint(c.body.skinSubColor,'#e89c8f');
  const nip=db.models[lookup(c,'ChaFileBody.nipId',423,c.body.nipId)]||db.models['base|nip|'+c.body.nipId]||db.models['base|nip|0'];
  const nipTex=isMainBody&&!male?bankTexture(nip?.image,true,true):null;
  const nipRGB=Array.isArray(c.body.nipColor)&&c.body.nipColor.length>=3
    ?new T.Color().setRGB(...c.body.nipColor.slice(0,3),T.SRGBColorSpace):new T.Color('#d98785');
  const nipColor=new T.Vector4(nipRGB.r,nipRGB.g,nipRGB.b,T.MathUtils.clamp(c.body.nipColor?.[3]??1,0,1));
  const areolaSize=T.MathUtils.clamp(c.body.areolaSize??.5,0,1);
  const nipGloss=T.MathUtils.clamp(c.body.nipGlossPower??.5,0,1);
  const uhId=c.body.underhairId;
  const underhair=db.models[lookup(c,'ChaFileBody.underhairId',424,uhId)]||db.models['base|underhair|'+uhId];
  const underhairTex=isMainBody&&!male&&uhId>0?bankTexture(underhair?.image,false,true):null;
  const underhairColor=faceTint(c.body.underhairColor,'#4a3b37');
  const laceCutout=(kind==='wear'||kind==='sub'||kind==='acc')&&/lace|bra_09|shorts_09|sheer|mesh|レース|シースルー/i.test(materialName+' '+name+' '+(d.model?.name||''));
  const mat=createKKToonMaterial({
    map,mask,detail:skinDetail?detailTex:detailTex||lineTex,skinDetail,texture2:bankTexture(part.t2),
    lineMask:skinDetail?lineTex:null,skinOverlay,skinSubColor,detailPower,
    nipTex,nipColor,areolaSize,nipGloss,underhairTex,underhairColor,pelvisCleft:kind==='body'&&name==='o_mnpb',
    color:overrideColor('Color',color),
    colors:colors.map((v,i)=>overrideColor('Color'+(i+2),v)),shadow:overrideColor('ShadowColor',faceTint(part.c?._ShadowColor,'#c6bed2')),
    hair:useHairGrad?[faceTint(d.raw.startColor,'#ffffff'),faceTint(d.raw.endColor,'#ffffff')]:null,
    hairGloss,hairGlossMap:kind==='hair'?faceTexture(433,c.hair.glossId,'ChaFileHair.glossId'):null,
    skinGloss:skinDetail?c.body.skinGlossPower:undefined,
    face,flat,floats,transparent:detailLayer||iris,
    opacity:nose ? .55 : brow?(f.eyebrowColor?.[3]??1):line?(f.eyelineColor?.[3]??1):1,
    cutoff:detailLayer ? .001 : kind==='body'||face?0:laceCutout?.50:.42,
    bangs:kind==='hair'&&[1,2].includes(d.slot)||kind==='acc'&&/bang|front|hair/i.test(d.model.name)
  });
  mat.name=part.m;mat.userData.noOutline=flat||laceCutout||/tooth|canine|tongue|mnp|tang/i.test(materialName+' '+name);
  mat.userData.opacity=mat.uniforms.uOpacity.value;
  if(kind==='hair'){
    if(d.raw.outlineColor&&!isStubColor(d.raw.outlineColor))mat.userData.outlineTint=faceTint(d.raw.outlineColor,'#3b364a');
    if(d.raw.glossColor&&!isStubColor(d.raw.glossColor))mat.uniforms.uSpecularColor.value.copy(faceTint(d.raw.glossColor,'#ffffff'));
  }
  if(detailLayer&&!map)mat.visible=false;
  mat.userData.iris=iris;mat.userData.brow=brow;mat.userData.shader=overrides.shaders?.find(match)?.ShaderName;
  const cardRim=Number(prop(overrides.floats,'rimV')?.Value??d.look?.rims?.[materialName]?.rimv);
  if(Number.isFinite(cardRim))mat.userData.cardRim=T.MathUtils.clamp(cardRim,0,1);
  if(line){mat.depthWrite=false;mat.polygonOffset=true;mat.polygonOffsetFactor=-1.5;}
  if(iris){mat.depthWrite=false;}
  return mat;
}
  function coordinateId(coord){
    if(!coordinateIds.has(coord))coordinateIds.set(coord,'coord/'+nextCoordinate++);
    return coordinateIds.get(coord);
  }
  function accessoryJoint(ref){
    if(!ref)return '胸';
    const side=ref.endsWith('_l')?'左':ref.endsWith('_r')?'右':'';
    if(side){
      if(/wrist|hand|index|middle|ring/.test(ref))return side+'腕';
      if(/elbo|forearm/.test(ref))return side+'肘';
      if(/arm|shoulder/.test(ref))return side+'肩';
      if(/ankle|heel|foot/.test(ref))return side+'踝';
      if(/knee/.test(ref))return side+'膝';
      if(/leg|thigh/.test(ref))return side+'髋';
    }
    if(/waist|kokan|dan/.test(ref))return '腰';
    return '胸';
  }
  function anchor(d){
    const ref=d.raw?.parentKey?.toLowerCase()||'';
    const head=d.kind==='head'||d.kind==='hair'||(d.kind==='acc'&&
      (headModel?.sockets?.[ref]||!body.sockets?.[ref]&&(ref.includes('head')||/hair|ear|nose|mouth|megane/.test(ref))));
    const n=head?'头':d.kind==='acc'?accessoryJoint(ref):'胸',coord=abs[n].clone();
    if(d.kind==='hair'){
      const root=new T.Group();it.joints[n].add(root);
      const basePos=v(headModel?.anchors?.cf_j_faceup_ty||[0,.05,.006]);
      const update=()=>{
        root.position.copy(basePos);root.quaternion.identity();root.scale.set(1,1,1);
        const m=headWarp?.cf_j_faceup_ty||headWarp?.cf_j_facebase;
        if(m){root.updateMatrix();root.matrix.premultiply(m);root.matrix.decompose(root.position,root.quaternion,root.scale);}
      };
      headMounts.push(update);update();
      return {node:root,root};
    }
    if(d.kind==='acc'){
      const socket=(head?headModel:body)?.sockets?.[ref];
      const root=new T.Group();let node=root;it.joints[n].add(root);
      if(socket){
        const parentRest=new T.Matrix4().fromArray(socket.parentRest).transpose();
        const local=new T.Matrix4().compose(v(socket.position),new T.Quaternion().fromArray(socket.quaternion),v(socket.scale));
        const offset=new T.Matrix4().makeTranslation(...(head?[0,0,0]:abs[n].clone().negate().toArray()));
        root.matrixAutoUpdate=false;
        const update=()=>{
          const warp=headWarp?.[socket.parent.toLowerCase()];
          const parent=head?(warp?warp.clone().multiply(parentRest):parentRest):shapedBodyParent(socket.parent,parentRest,curves,shapeValues,c.sex);
          root.matrix.copy(offset).multiply(parent).multiply(local);root.matrixWorldNeedsUpdate=true;
        };
        (head?headMounts:bodyMounts).push(update);update();
      }else{
        if(head)coord.add(v(headModel?.anchors?.[ref]||anchors['head/'+ref]||[0,.265,0]));
        else if(anchors[ref])coord.copy(v(anchors[ref]));
        const rest=coord.sub(abs[n]);root.position.copy(rest);
        if(head){
          const update=()=>{
            root.position.copy(rest);root.quaternion.identity();root.scale.set(1,1,1);
            if(headWarp?.[ref]){root.updateMatrix();root.matrix.premultiply(headWarp[ref]);root.matrix.decompose(root.position,root.quaternion,root.scale);}
          };
          headMounts.push(update);update();
        }
      }
      const authoredMove=d.raw.addMove;
      const move=(Number.isInteger(authoredMove?.[0])?authoredMove[2]:authoredMove?.flat())||[];
      for(let j=0;j<2;j++){if(!move[j*3])break;const b=new T.Group();node.add(b);node=b;
        const a=move[j*3],rot=move[j*3+1]||[0,0,0],scale=move[j*3+2]||[1,1,1];
        b.position.set(a[0]*.01,a[1]*.01,a[2]*.01);b.rotation.set(...rot.map(T.MathUtils.degToRad),'YXZ');b.scale.fromArray(scale);}
      return {node,root};
    }return {node:it.joints[n]};
  }
  let rigidRoots=[];
  // Project a bust-mounted necktie out of the shirt, using the garment's rest geometry.
  function drape(positions,node){
    const torso=realMeshes.filter(o=>o.userData.category==='wear/0');if(!torso.length)return;
    node.updateWorldMatrix(true,false);it.joints['胸'].updateWorldMatrix(true,false);
    const local=node.matrixWorld.clone().premultiply(it.joints['胸'].matrixWorld.clone().invert());
    const back=local.clone().invert(),p=new T.Vector3();
    const surfaces=[];
    for(const o of torso){const a=o.geometry.attributes.position,ix=o.geometry.index;
      for(let i=0;i<ix.count;i+=3){
        const ia=ix.getX(i),ib=ix.getX(i+1),ic=ix.getX(i+2);
        const x0=a.getX(ia),y0=a.getY(ia),x1=a.getX(ib),y1=a.getY(ib),x2=a.getX(ic),y2=a.getY(ic);
        if(Math.min(x0,x1,x2)>.105||Math.max(x0,x1,x2)<-.105)continue;
        const den=(y1-y2)*(x0-x2)+(x2-x1)*(y0-y2);if(Math.abs(den)<1e-10)continue;
        surfaces.push([x0,y0,x1,y1,x2,y2,a.getZ(ia),a.getZ(ib),a.getZ(ic),den]);}}
    for(let i=0;i<positions.length;i+=3){p.fromArray(positions,i).applyMatrix4(local).add(abs['胸']);let front=-Infinity;
      for(const [x0,y0,x1,y1,x2,y2,z0,z1,z2,den] of surfaces){
        const a=((y1-y2)*(p.x-x2)+(x2-x1)*(p.y-y2))/den;if(a<0||a>1)continue;
        const b=((y2-y0)*(p.x-x2)+(x0-x2)*(p.y-y2))/den;if(b<0||a+b>1)continue;
        front=Math.max(front,a*z0+b*z1+(1-a-b)*z2);}
      if(front>-Infinity)p.z=Math.max(p.z,front+.004);
      p.sub(abs['胸']).applyMatrix4(back).toArray(positions,i);}
  }
  function addModel(d,suit,images){
    const m=db.models[d.k];if(!m)return false;d.model=m;
    const head=d.kind==='head',isRigid=['head','hair','acc'].includes(d.kind);
    if(head){headModel=m;sculpt();}
    const mount=isRigid?anchor(d):null;if(mount?.root)rigidRoots.push(mount.root);
    const type=d.kind==='acc'?2:['wear','sub'].includes(d.kind)?1:d.kind==='hair'?3:4;
    const local=[1,2].includes(type)?(d.materialSuit===undefined?coordinateCards.get(suit):d.materialCoordinate):null;
    const overrides=local?local.nativeMaterial:c.nativeMaterial,materialSlot=d.materialSlot??(d.kind==='sub'?0:d.slot);
    const hidden=new Set([...(d.look?.hidden||[]),...(overrides?.renderers||[]).filter(p=>p.ObjectType===type&&p.Slot===materialSlot&&p.Property===0&&String(p.Value)==='0'&&(type>=3||local||p.CoordinateIndex===(d.materialSuit??suit))).map(p=>p.RendererName?.toLowerCase())]);
    let visible=0;
    for(const b of m.meshes){
      if(male&&d.kind==='body'&&/^o_mnp[ab]$/i.test(b.name))continue;
      if(hidden.has(b.name.toLowerCase())||/gag_eye|namida|kage|shadowcaster/i.test(b.name))continue;
      if(d.kind==='wear'&&[1,2,3,5].includes(d.slot)&&/_c$/i.test(b.name))continue;
      const geom=new T.BufferGeometry(),pos=typeArray(b.p,Float32Array);
      if(d.kind==='acc'&&d.raw.parentKey==='a_n_bust_f'&&/tie/i.test(m.name+' '+b.name))drape(pos,mount.node);
      geom.setAttribute('position',new T.BufferAttribute(pos,3));
      geom.setAttribute('normal',new T.BufferAttribute(typeArray(b.n,Float32Array),3));
      geom.setAttribute('uv',new T.BufferAttribute(typeArray(b.uv,Float32Array),2));
      if(b.uv1)geom.setAttribute('aUv1',new T.BufferAttribute(typeArray(b.uv1,Float32Array),2));
      if(b.uv2)geom.setAttribute('aUv2',new T.BufferAttribute(typeArray(b.uv2,Float32Array),2));
      if(b.vc?.length===pos.length/3)geom.setAttribute('aVertexColorR',new T.BufferAttribute(b.vc,1,true));
      const groups=b.parts.map(part=>typeArray(part.tri||part.f,Uint32Array)),materials=b.parts.map(part=>material(part,b,d,suit,images));
      const indices=[];
      for(const [group,tris] of groups.entries()){
        geom.addGroup(indices.length,tris.length,group);
        for(const index of tris)indices.push(index);
      }
      geom.setIndex(indices);
      const morphs=Object.entries(b.morphs||{}).map(([name,[ids,delta]])=>({
        name,indices:typeArray(ids,Uint16Array),initial:typeArray(delta,Float32Array),warped:typeArray(delta,Float32Array)
      }));
      if(head){
        headMeshes.push({geom,b,morphs,initial:pos.slice(),normals:geom.attributes.normal.array.slice(),sculpted:pos.slice()});
      }
      let o;
      if(!isRigid&&b.si){
        geom.setAttribute('skinIndex',new T.Uint16BufferAttribute(typeArray(b.si,Uint8Array),4));
        geom.setAttribute('skinWeight',new T.BufferAttribute(typeArray(b.sw,Float32Array),4));
        o=new T.SkinnedMesh(geom,materials);o.bindMode=T.DetachedBindMode;attach.add(o);
        o.bind(sk,new T.Matrix4());o.frustumCulled=false;
        o.onBeforeRender=()=>{attach.updateWorldMatrix(true,false);o.bindMatrixInverse.copy(attach.matrixWorld).invert();};
        const skirt=(d.kind==='sub'||d.kind==='wear'&&d.slot<2)?skirtVertices(b,geom.attributes.position,abs['左髋'].y):null;
        o.userData.skirtVerts=skirt?.count??0;
        const apply=bindBodyShape(geom,b,curves,c.sex);
        if(apply)apply(shapeValues);
        if(skirt){
          const shapedPos=pos.slice();
          skirts.push({mesh:o,vertices:skirt.vertices,shapedPos,maxPush:skirt.maxPush});
          if(apply)deformers.push(values=>{apply(values);shapedPos.set(pos);});
        }else if(apply)deformers.push(apply);
      }else{o=new T.Mesh(geom,materials);(mount?.node||attach).add(o);}
      visible++;o.name=b.name;const category=d.kind==='sub'?'wear/0':d.kind+'/'+d.slot;
      o.userData.category=category;
      const opaqueMesh=materials.some(m=>!m.transparent&&!m.userData.noOutline)&&!/^(o_mnpa|o_mnpb|o_tang)$/i.test(b.name);
      o.castShadow=opaqueMesh;o.receiveShadow=opaqueMesh||/^(o_mnpa|o_mnpb)$/i.test(b.name);
      if(materials.some(m=>m.userData.iris))o.renderOrder=4;
      else if(materials.some(m=>/eyeline/.test(m.name.toLowerCase())))o.renderOrder=6;
      o.userData.outline=createOutlineMesh(o);
      if(d.kind==='body'&&/^(o_body_a|cf_o_body|o_body)$/i.test(b.name))maskBodyMesh(o,coverage.body.uniforms);
      if(d.kind==='wear'&&d.slot===2)maskBodyMesh(o,coverage.bra.uniforms);
      if(d.kind==='sub'&&d.slot===0)maskBodyMesh(o,coverage.inner.uniforms);
      if(d.kind==='wear'||d.kind==='sub'){
        o.userData.coverage={body:m.OverBodyMask,bra:m.OverBraMask,inner:m.OverInnerMask};
        o.userData.hidesBra=m.NotBra===1;
      }
      if(materials.some(m=>m.userData.brow))o.userData.browOverlay=createBrowOverlay(o);
      realMeshes.push(o);(partsBySlot[category]||=[]).push(o);
    }
    d.disabled=m.meshes.length>0&&visible===0;return true;
  }
  function drawSuit(rows,images=palettes){
    const revision=++dressRevision,base=getCatalog();
    const preview=makerPreview(original,it.makerEdits,coordinateCards),card=preview.card,suit=it.suit;
    const coord=preview.coordinates.get(suit);
    let list=choices(card,suit,coord,base);
    if(coord)for(const d of list)if(d.kind==='acc'){d.materialSuit=it.suit;d.materialCoordinate=coord;}
    for(const row of rows){
      if(!row.part&&!row.standalone)continue;
      if(row.kind==='wear'&&row.slot===0){
        if(row.subKeys?.length&&!row.standalone){
          list=list.filter(d=>d.kind!=='sub'&&!(d.kind==='wear'&&d.slot===0));
          list.splice(1,0,...row.subKeys.map((k,slot)=>({k,kind:'sub',slot,raw:row.part,required:true,materialSuit:row.coord??null,materialCoordinate:null})));
          continue;
        }
        if(row.standalone||![1,2].includes(row.id))list=list.filter(d=>d.kind!=='sub');
      }
      const current=list.find(r=>r.kind===row.kind&&r.slot===row.slot);
      if(current){
        if(row.look)current.look=row.look;
        if(row.standalone||(row.kind==='wear'&&!row.id))current.skip=true;
        else{current.raw=row.part;current.k=row.nativeKey||current.k;if(row.kind==='acc'||row.kind==='wear'){current.materialSuit=row.coord??null;current.materialCoordinate=null;}}
      }else if(row.nativeKey&&(row.kind==='hair'||row.id||row.kind==='acc')&&!(row.kind==='wear'&&row.slot===0&&list.some(r=>r.kind==='sub'))){
        list.push({kind:row.kind,slot:row.slot,k:row.nativeKey,raw:row.part,look:row.look,required:row.kind!=='wear'||![2,3].includes(row.slot),materialSuit:row.coord??null,materialCoordinate:null});
      }
    }
    const retained=coordinateHair.get(it.suit);
    if(retained?.length){
      const slots=new Set(retained.map(d=>d.slot));
      list=list.filter(d=>d.kind!=='acc'||!hairMounted(d,list,base));
      let next=1+Math.max(...slots,...list.filter(d=>d.kind==='acc').map(d=>d.slot));
      for(const d of list)if(d.kind==='acc'&&slots.has(d.slot)){
        d.materialSlot=d.slot;d.slot=next++;
      }
      list.push(...retained.map(d=>({...d,retained:true})));
    }
    list=list.filter(r=>!r.skip&&(r.kind!=='wear'||categoryAllowed(r.slot)&&(r.slot<7||!base.models[r.k]?.empty)));
    const shoes=card.shoesType===0?7:8;
    const hasShoe=i=>list.some(d=>d.kind==='wear'&&d.slot===i)||rows.some(r=>r.standalone&&r.kind==='wear'&&r.slot===i);
    const shoeSlot=hasShoe(shoes)?shoes:15-shoes;
    list=list.filter(d=>d.kind!=='wear'||d.slot<7||d.slot===shoeSlot);
    const appearance=projectDependencies(card,suit,coord).filter(k=>/\|(?:3|4\d\d|nip|underhair)\|/.test(k));
    const requested=new Set([...list.map(d=>d.k),...appearance]);
    const pendingModels=[...requested].filter(k=>base.indexedModels[k]).map(async k=>[k,await base.indexedModels[k].ensureModel(k)]);
    if(pendingModels.length)return Promise.all(pendingModels).then(finish);
    return finish([]);

    function finish(decoded){
      if(released||revision!==dressRevision||suit!==it.suit)return false;
      c=card;effectiveCoordinates=preview.coordinates;it.shoeSlot=shoeSlot;
      db={...base,models:{...base.models,...Object.fromEntries(decoded),[key]:body}};
      it.makerSockets=Object.keys({...body.sockets,...db.models[list.find(d=>d.kind==='head')?.k]?.sockets});
      skin.copy(faceTint(c.body.skinMainColor,'#ffe2d5'));
      if(!Object.hasOwn(it.makerEdits||{},'body.skinMainColor'))skin.lerp(new T.Color('#ffe6d9'),.20);
      shapeValues=effectiveBodyValues(c,Object.assign(c.body.shapeValueBody.slice(),it.values),it.nipStandRate);
      lastRows=rows;deformers.length=0;headMeshes.length=0;headMounts.length=0;bodyMounts.length=0;headModel=null;headWarp=null;
      clear();for(const n of rigidRoots)n.removeFromParent();rigidRoots=[];
      usedTextures.clear();textureErrors.clear();
      const missing=[],seen=[],effects=[];
      addModel({kind:'body',slot:0,k:key,raw:{}},suit,images);
      for(const d of list){
        const model=db.models[d.k];
        if(model?.empty)continue;
        if(model?.kind==='effect'){d.effect=model.name;effects.push(model.name);continue;}
        if(addModel(d,suit,images)){if(!d.disabled)seen.push(model.name);}else if(d.required)missing.push(d.k);
      }
      it.nativeInfo={seen,missing,effects,refs:list};sculpt();applyVisibility();setExpression(it.expression.preset,it.expression);
      pruneTextures();it.object.updateMatrixWorld(true);
      return true;
    }
  }
  function expressionWeights(){
    const {preset='neutral',blink=0,mouth=0}=it.expression,base=expressionPresets[preset]||{};
    return {...base,blink:Math.max(blink,base.blink||0),mouthOpen:Math.max(mouth,base.mouthOpen||0)};
  }
  function applyHeadExpressions(){
    const amounts=expressionWeights();
    const closed=Math.max(amounts.blink||0,amounts.winkL||0,amounts.winkR||0);
    const hasMorphs=headMeshes.some(h=>h.morphs.length);
    for(const entry of headMeshes){
      const {geom,morphs,sculpted}=entry,pos=geom.attributes.position;
      pos.array.set(sculpted);
      for(const m of morphs){
        const w=amounts[m.name]||0;if(w<=1e-4)continue;
        for(let i=0;i<m.indices.length;i++){
          const k=m.indices[i]*3;
          pos.array[k]+=m.warped[3*i]*w;pos.array[k+1]+=m.warped[3*i+1]*w;pos.array[k+2]+=m.warped[3*i+2]*w;
        }
      }
      pos.needsUpdate=true;geom.computeBoundingSphere();
    }
    const {preset='neutral',blush=0}=it.expression;
    for(const o of partsBySlot['head/0']||[]){
      for(const m of o.material){
        if(m.userData.face)m.uniforms.uBlush.value=Math.max(blush,preset==='shy' ? .6 : 0);
        const right=/_r/i.test(o.name);
        if(m.userData.iris||/sirome/.test(m.name))m.uniforms.uOpacity.value=1-Math.max(amounts.blink||0,right?(amounts.winkR||0):(amounts.winkL||0))*.96;
        if(o.name.toLowerCase().includes('eyeline')&&!hasMorphs)m.uniforms.uOpacity.value=m.userData.opacity*(1-closed*.45);
      }
    }
  }
  function sculpt(values=it.faceValues){
    it.faceValues=values;if(!headModel)return;
    const amounts=expressionWeights(),hasMorphs=headMeshes.some(h=>h.morphs.length);
    const mouthBonus=!hasMorphs?amounts.mouthOpen||0:0,smileBonus=!hasMorphs?amounts.mouthSmile||0:0,eyeSmile=!hasMorphs?amounts.smileEye||0:0;
    const faceVals=(mouthBonus>1e-4||smileBonus>1e-4||eyeSmile>1e-4)?Object.assign(values.slice(),{
      45:T.MathUtils.clamp((values[45]??.5)+mouthBonus*.5,0,1),
      41:T.MathUtils.clamp((values[41]??.5)-mouthBonus*.25,0,1),
      42:T.MathUtils.clamp((values[42]??.5)+smileBonus*.35,0,1),
      46:T.MathUtils.clamp((values[46]??.5)+smileBonus*.45,0,1),
      34:T.MathUtils.clamp((values[34]??.5)-eyeSmile*.35,0,1)
    }):values;
    const matrices=headModel.rig?.length?faceMatrices(headModel.rig,c,it.suit,headModel.shapes,faceVals):null;
    headWarp=matrices?Object.fromEntries(headModel.rig.map(([name],i)=>[name.toLowerCase(),matrices[i]])):null;
    for(const entry of headMeshes){
      const {geom,b,morphs,initial,normals,sculpted}=entry,{normal}=geom.attributes;
      sculpted.set(initial);normal.array.set(normals);
      warpFace(sculpted,b,matrices,{byName:headWarp});warpFace(normal.array,b,matrices,{normal:true,byName:headWarp});
      for(const m of morphs){
        m.warped.set(m.initial);warpFace(m.warped,b,matrices,{indices:m.indices,linear:true,byName:headWarp});
      }
      normal.needsUpdate=true;
    }
    applyHeadExpressions();
    for(const update of headMounts)update();
  }
  function setExpression(preset,settings={}){
    it.expression={...it.expression,...settings,preset};
    if(!headMeshes.some(h=>h.morphs.length))sculpt(it.faceValues);
    else applyHeadExpressions();
  }
  const categoryAllowed=i=>!male||i!==2;
  function clothingAllows(i){
    if(it.clothingState==='full')return true;
    if(it.clothingState==='nude')return false;
    return male?![0,4,7,8].includes(i):i===2||i===3;
  }
  function categoryVisible(key){
    const [kind,index]=key.split('/'),i=Number(index);
    if(kind==='wear'&&(!categoryAllowed(i)||i>=7&&i!==it.shoeSlot||!clothingAllows(i)))return false;
    if(it.partVisibility[key]!==undefined)return it.partVisibility[key];
    if(it.suit===c.savedSuit&&!coordinateCards.has(it.suit)&&kind==='acc'){
      const d=it.nativeInfo?.refs.find(r=>r.kind==='acc'&&r.slot===i);
      if(!d?.retained)return c.showAccessory?.[d?.materialSlot??i]!==false;
    }
    return true;
  }
  function applyVisibility(){
    const masks={body:new Set(),bra:new Set(),inner:new Set()};
    const hideBra=realMeshes.some(o=>o.userData.hidesBra&&categoryVisible(o.userData.category)&&!it.renderedGear?.has(o.userData.category));
    for(const o of realMeshes){
      const {category,outline,browOverlay,coverage:mask}=o.userData;
      o.visible=categoryVisible(category)&&!it.renderedGear?.has(category)&&!(hideBra&&category==='wear/2');
      if(outline)outline.visible=o.visible&&it.renderSettings.toon;
      if(browOverlay)browOverlay.visible=o.visible&&it.renderSettings.brows;
      if(o.visible&&category.startsWith('wear/')&&mask)for(const [key,hash] of Object.entries(mask))if(hash)masks[key].add(hash);
    }
    for(const [key,o] of it.renderedGear||[])o.visible=categoryVisible(key);
    for(const [key,hashes] of Object.entries(masks))updateMask(coverage[key],hashes);
    updateSkirt();
  }
  function updateMask(state,hashes){
    const images=[];
    for(const hash of hashes){
      const texture=bankTexture(hash,true);if(!texture)continue;
      if(texture.image?.width)images.push(texture.image);
      else{
        const refresh=texture.userData.refresh??=[];
        if(!refresh.includes(applyVisibility))refresh.push(applyVisibility);
      }
    }
    if(images.length===state.images.length&&images.every((image,i)=>image===state.images[i]))return;
    state.images=images;state.uniforms.uHasBodyMask.value=Number(!!images.length);
    if(!images.length)return;
    if(!state.canvas){
      state.canvas=document.createElement('canvas');state.scratch=document.createElement('canvas');
      const texture=new T.CanvasTexture(state.canvas);texture.wrapS=texture.wrapT=T.RepeatWrapping;
      state.uniforms.uBodyMaskTex.value=texture;
    }
    const {canvas:maskCanvas,scratch:maskScratch}=state;
    const w=Math.max(...images.map(image=>image.width)),h=Math.max(...images.map(image=>image.height));
    maskCanvas.width=maskScratch.width=w;maskCanvas.height=maskScratch.height=h;
    const ctx=maskCanvas.getContext('2d'),scratch=maskScratch.getContext('2d',{willReadFrequently:true});
    const result=ctx.createImageData(w,h);result.data.fill(255);
    // Red is authored skin retention. The darkest overlapping mask wins.
    for(const image of images){
      scratch.clearRect(0,0,w,h);scratch.drawImage(image,0,0,w,h);
      const data=scratch.getImageData(0,0,w,h).data;
      for(let i=0;i<data.length;i+=4)if(data[i+3])result.data[i]=Math.min(result.data[i],data[i]);
    }
    ctx.putImageData(result,0,0);state.uniforms.uBodyMaskTex.value.needsUpdate=true;
  }
  const MOOD_LIGHT={
    sky:{key:'#fff6ea',sky:'#cfeaff',ground:'#ecd8c2',mix:0},
    warm:{key:'#ffd29e',sky:'#e6b5c4',ground:'#b67362',mix:.48},
    night:{key:'#bad4ff',sky:'#4868a6',ground:'#2a3552',mix:.76}
  };
  const look=new T.Vector3(),viewLight=new T.Vector3();
  function updateRender(camera,light,width,height){
    attach.updateWorldMatrix(true,false);
    const invAttach=attach.matrixWorld.clone().invert();
    const s=it.renderSettings,st=RENDER_STYLES[s.style]||RENDER_STYLES.kks,ml=MOOD_LIGHT[s.mood]||MOOD_LIGHT.sky;
    const effOutline=s.outline*st.outlineScale;
    const outlineColor=new T.Color(s.outlineColor);
    viewLight.copy(light).transformDirection(camera.matrixWorldInverse);
    look.copy(camera.position);it.joints['头'].worldToLocal(look);look.normalize();
    for(const o of realMeshes){
      if(o.isSkinnedMesh&&o.bindMode===T.DetachedBindMode)o.bindMatrixInverse.copy(invAttach);
      const {outline,browOverlay}=o.userData;
      if(outline){
        outline.visible=o.visible&&s.toon&&effOutline>0.01;
        outline.material.forEach((m,i)=>{
          const u=m.uniforms;
          u.uViewportHeight.value=height;u.uViewportWidth.value=width;u.uOutlineWidth.value=effOutline;
          const mat=o.material[i];
          u.uOutlineColor.value.copy(mat.userData.outlineTint||outlineColor);
          if(!mat.userData.outlineTint)u.uOutlineColor.value.lerp(mat.uniforms.uBaseColor.value,.28);
        });
      }
      if(browOverlay)browOverlay.visible=o.visible&&s.brows;
      for(const m of o.material){
        const u=m.uniforms;
        u.uStyle.value=st.id;u.uMoodMix.value=ml.mix;
        u.uKeyColor.value.set(ml.key);u.uSkyColor.value.set(ml.sky);u.uGroundColor.value.set(ml.ground);
        u.uToon.value=Number(s.toon);u.uLightDir.value.copy(viewLight);
        u.uShadowThreshold.value=s.shadow;u.uShadowWarmth.value=s.warmth*.42;
        u.uHairGloss.value=m.userData.hair?s.gloss:0;u.uRimIntensity.value=m.userData.cardRim??s.rim;
        u.uFaceSoftNormal.value=m.userData.face&&s.softFace ? .78 : 0;
        if(m.userData.iris)u.uTexOffset.value.set(it.expression.lookAt?-.10*look.x:0,it.expression.lookAt?-.10*look.y:0);
      }
    }
  }
  function translatePose(sign){
    if(!it.poseOffsets)return;
    for(const bone of it.bones){
      const delta=it.poseOffsets[bone.name];
      if(delta)bone.position.addScaledVector(v(delta),sign);
    }
  }
  function setPoseOffsets(offsets){
    translatePose(-1);it.poseOffsets=offsets;translatePose(1);
    ground();updateSkirt();
  }
  function ground(soleY){
    if(soleY!==undefined){figure.position.y=-soleY*figure.scale.y;return;}
    const calc=b=>{it.object.updateWorldMatrix(true,true);
    const p=b.getWorldPosition(new T.Vector3());it.object.worldToLocal(p);return p.y;};
    if(it.poseOffsets){
      figure.position.set(0,0,0);
      const s=figure.scale.y;
      const support=[['左踝',.084],['右踝',.084],['左膝',.055],['右膝',.055],['腰',.09],['胸',.11],['头',.09],['左腕',.045],['右腕',.045]];
      const low=Math.min(...support.map(([name,pad])=>calc(it.joints[name])-pad*s));
      if(low<0)figure.position.y=-low;
      return;
    }
    const y=Math.min(calc(it.joints['左踝']),calc(it.joints['右踝']));figure.position.y+=.084*figure.scale.y-y;}
  for(const [s,name] of [[1,'左'],[-1,'右']]){
    it.joints[name+'肩'].rotation.z=s*1.27;
    it.joints[name+'肘'].rotation.set(-.025,0,s*.014);
  }
  for(const b of it.bones)it.rest.set(b,b.quaternion.clone());
  function shape(values){
    const vals=shapeValues=effectiveBodyValues(c,values,it.nipStandRate);
    translatePose(-1);
    if(curves.available){
      const d=(name,j)=>curves.evaluate(name,vals)[j];
      figure.scale.setScalar(d('cf_a_height',7));it.joints['头'].scale.setScalar(d('cf_a_head',6));
      const hs=c.nativeMaterial?.boneEdits?.cf_s_head?.[0]?.[0];if(hs)it.joints['头'].scale.multiply(v(hs));
      for(const [sign,side] of [[-1,'左'],[1,'右']]){
        const shoulder=it.joints[side+'肩'],hip=it.joints[side+'髋'],letter=sign===-1?'L':'R';
        shoulder.position.x=sign*Math.abs(abs[side+'肩'].x)*d('cf_a_shoulder',6);
        shoulder.position.y=abs[side+'肩'].y-abs['胸'].y+d('cf_a_shoulder',1);
        hip.position.x=abs[side+'髋'].x+d('cf_a_thigh01_'+letter+'_aid',0);
      }
      for(const apply of deformers)apply(vals);
      for(const update of bodyMounts)update();
      translatePose(1);ground();updateSkirt();return;
    }
    const val=(i,amt)=>1+(T.MathUtils.clamp(Number(vals[i]??.5),-.5,1.5)-.5)*amt;
    figure.scale.y=val(0,.35);it.joints['头'].scale.setScalar(val(1,.4));const hs=c.nativeMaterial?.boneEdits?.cf_s_head?.[0]?.[0];if(hs)it.joints['头'].scale.multiply(v(hs));it.joints['胸'].scale.x=val(16,.21);it.joints['腰'].scale.x=val(18,.16);
    for(const [s,n] of [[-1,'左'],[1,'右']]){
      it.joints[n+'肩'].position.x=s*Math.abs(abs[n+'肩'].x)*val(37,.49);
      it.joints[n+'髋'].position.x=s*Math.abs(abs[n+'髋'].x)*val(24,.45);
      it.joints[n+'髋'].scale.x=val(28,.28);it.joints[n+'肩'].scale.y=val(39,.23);
    }translatePose(1);ground();updateSkirt();
  }
  async function texturesReady(){
    await Promise.all([...pending]);
    if(textureErrors.size)throw textureErrors.values().next().value;
  }
  Object.assign(it,{native:true,setPoseOffsets,categoryVisible,coordinateHair,texturesReady,partsBySlot,mounts,body:shape,dress:drawSuit,ground,updateSkirt,updateRender,refreshVisibility:applyVisibility,
    setFaceShape:sculpt,setExpression,setClothingState:state=>{it.clothingState=state==='underwear'?'half':state;applyVisibility();},
    setPartVisible:(key,visible)=>{it.partVisibility[key]=visible;applyVisibility();},
    applyCoordinate:(coord,suit=it.suit,redress=true)=>{
      if(coord){coordinateId(coord);coordinateCards.set(suit,coord);}
      else coordinateCards.delete(suit);
      if(redress&&suit===it.suit){it.partVisibility={};if(it.clothingMode==='auto')it.clothingState='full';drawSuit(lastRows.filter(r=>r.kind==='hair'));}
    },
    releaseNative:()=>{
      released=true;
      for(const t of textureCache.values())releaseTexture(t);
      textureCache.clear();layered.clear();
      for(const mask of Object.values(coverage))mask.uniforms.uBodyMaskTex.value?.dispose();
      for(const o of realMeshes)o.customDepthMaterial?.dispose();
      realMeshes.length=skirts.length=0;sk.dispose();
    }});
  // Keep native bind inverses independent of pose changes.
  sk.boneInverses=inverse;it.suit=preferredSuit(c,db);shape(c.body.shapeValueBody);return it;
}
export function assetName(k,getCatalog=catalog){return k&&getCatalog().models[k]?.name;}
export function dependencies(c,s,coord){return choices(c,s,coord);}
export function nativeKey(c,kind,i,coord){
  if(kind==='acc'){const a=c.coordinates[coord].accessories.parts[i];return lookup(c,'outfit'+coord+'.accessory'+i+'.ChaFileAccessory.PartsInfo.id',a.type,a.id);}
  return kind==='wear'?wearKey(c,'outfit'+coord+'.',i,c.coordinates[coord].clothes.parts[i].id)
    :lookup(c,'ChaFileHair.'+headKeys[i],101+i,c.hair.parts[i].id);
}
