import * as T from 'three';
import {matchLocal,setupDesktop,toBase64} from './desktop.js';
import starter from '../示例/青瓷试衣.mistpack';
import kksCard from '../示例/KKS_晚霞.png';
import kkCard from '../示例/KK_青瓷.png';
import kksFemale from '../示例/KKS_默认女性模板.png';
import kksMale from '../示例/KKS_默认男性模板.png';
import {readCard,readCoordinateCard,inventory,slotKey,bodyFields,faceFields,labelFor,suitNames,exportCard,exportCoordinateCard,digest,makerPreview,makerConflicts} from './cards.js';
import {library,bindings,models,banks,palettes,restore,remember,packageProject,unpackProject,projectFileLimit,coordinates,sessions,saveSession} from './wardrobe.js';
import {exportVisible} from './mesh-export.js';
import {assetName,dependencies,projectDependencies,bankKeys,prepareNative,portableIndexedAssets,stageBanks,retainedHair,hasNative,makeNative,nativeKey,makerStyles,renderDefaults,RENDER_STYLES,expressionPresets} from './native.js';
import {setupBanks} from './bank-controls.js';
import {setupMaker} from './maker.js';
import {makeAtelier,poseNames} from './avatar.js';
import kksPoses from './kks-poses.json';
import poseWear from './posewear-catalog.json';
import {posePreviewURL,POSE_VIEWS} from './pose-preview.js';
import {attachHandles} from './pose-controls.js';
import {loadWearable,fit} from './fitting.js';

const $=k=>document.getElementById(k);
const femaleTemplateParts=[
  ['hair.parts.0.id',101,6,2],
  ['hair.parts.1.id',102,36,1],
  ['coordinates.0.clothes.parts.0.id',105,319,3],
  ['coordinates.0.clothes.parts.1.id',106,312,31],
  ['coordinates.0.clothes.parts.6.id',111,16,1],
  ['coordinates.1.clothes.parts.2.id',107,8,305],
  ['coordinates.1.clothes.parts.3.id',108,7,305]
];
function download(name,bytes,type){
  const url=URL.createObjectURL(new Blob([bytes],{type})),a=document.createElement('a');
  a.href=url;a.download=name.replace(/[\\/:*?"<>|]/g,'_');a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
function poseOf(it){
  return {version:2,bones:Object.fromEntries(it.bones.map(b=>[b.name,b.quaternion.toArray()])),
    ...(it.poseOffsets?{offsets:it.poseOffsets}:{})};
}
function applyPose(it,pose){
  if(!pose||typeof pose!=='object')throw new Error('姿势格式无效');
  const bones=pose.version===2?pose.bones:pose,offsets=pose.version===2?pose.offsets:null;
  if(!bones||typeof bones!=='object')throw new Error('关节旋转无效');
  let n=0;
  for(const b of it.bones){const q=bones[b.name];if(q===undefined)continue;
    if(!Array.isArray(q)||q.length!==4||!q.every(Number.isFinite)||Math.hypot(...q)<.001)throw new Error('关节旋转无效');n++;}
  if(!n)throw new Error('这个姿势和当前骨架没有共同关节');
  if(offsets){
    if(!it.setPoseOffsets||typeof offsets!=='object')throw new Error('此角色不支持原版姿势位移');
    for(const [name,delta] of Object.entries(offsets)){
      if(!Object.hasOwn(it.joints,name)||!Array.isArray(delta)||delta.length!==3||
         !delta.every(v=>Number.isFinite(v)&&Math.abs(v)<=5))throw new Error('关节位移无效');
    }
  }
  for(const b of it.bones)if(bones[b.name])b.quaternion.fromArray(bones[b.name]).normalize();
  if(it.setPoseOffsets)it.setPoseOffsets(offsets??null);else it.ground?.();manual(it);
}
function manual(it){it.poseId=null;it.preset='自定义';it.offsets?.clear();it.poseBase=new Map(it.bones.map(b=>[b,b.quaternion.clone()]));}
export function emptyActor(card=null,getCatalog,preparedBody){
  const it=hasNative(card,getCatalog)?makeNative(card,getCatalog,preparedBody):makeAtelier(card);it.card=card;it.values={...Object.fromEntries(bodyFields.map(({i})=>[i,card?.body.shapeValueBody[i]??.5]))};
  it.nipStandRate??=card?.nipStandRate??0;
  it.faceValues??=card?.face.shapeValueFace?.slice()||[];it.expression??={preset:'neutral',blink:0,mouth:0,blush:0,lookAt:false};
  it.clothingMode='auto';it.clothingState??='full';it.partVisibility??={};it.renderSettings??={...renderDefaults};it.coordinateRefs={};
  it.makerEdits={};it.hairSameSetting=true;it.eyesSameSetting=true;
  it.rows=[];it.sourceId='';it.changes=new Map();it.baseRows=new Map();it.suit=it.suit??0;it.renderedGear=new Map();it.gearRevision=0;return it;
}
export function setupEditor(ctx){
  const {slot,slots,comparing,captureCardFrame,replace,refresh,draw,camera,controls,dispose,viewport,setCharacterExpanded,leaveWalk}=ctx;
  let staleStorage=false,showHandles=false,handles,handlesSuspended=false;
  const bankCacheWarning='已载入本次会话，但本地缓存保存失败，重启后需重新导入';
  const startupNotes=[];
  const tell=(s,msg,w=false)=>{s.message=msg;s.warn=w;if(s===slot()){$('status').textContent=msg;$('status').classList.toggle('warn',w);}};
  const fail=(s,e)=>tell(s,String(e.message||e),true);
  function startupWarning(message,error){
    startupNotes.push(message);console.warn(message,error);tell(slot(),startupNotes.join(' '),true);
  }
  const bankControls=setupBanks({persist,refresh:refreshBanks,report:(message,warn)=>tell(slot(),message,warn)});
  const ready=bankControls.enqueue(async()=>{
    try{await restore();}catch(e){staleStorage=true;startupWarning('无法恢复本地衣柜缓存。',e);}
    for(const error of await bankControls.start())startupWarning('素材包：'+error);
  });
  async function persist(...args){
    try{await remember(...args);return true;}
    catch(e){staleStorage=true;console.warn('衣柜存储',e);return false;}
  }
  function fileButton(button,picker,handler){
    let s;$(button).onclick=()=>{s=slot();$(picker).value='';$(picker).click();};
    $(picker).onchange=async()=>{const file=$(picker).files[0],target=s||slot();if(!file)return;try{await handler(target,file);}catch(e){fail(target,e);}};
  }
  const snapshot=it=>({
    ...(it.sourceId.startsWith('new-')?{sourceId:it.sourceId}:{}),
    values:it.values,nipStandRate:it.nipStandRate,faceValues:it.faceValues,expression:it.expression,clothingMode:it.clothingMode,clothingState:it.clothingState,renderSettings:it.renderSettings,
    makerEdits:it.makerEdits,hairSameSetting:it.hairSameSetting,eyesSameSetting:it.eyesSameSetting,
    suit:it.suit,partVisibility:it.partVisibility,coordinateRefs:it.coordinateRefs,
    keptHair:Object.fromEntries([...(it.coordinateHair||[])].map(([s,refs])=>[s,refs.map(({materialCoordinate,...d})=>({
      ...d,sourceCoordinate:coordinateKeys.get(materialCoordinate)
    }))]))
  });
  const sessionTimers=new WeakMap();
  function rememberSession(it){
    if(!it?.sourceId)return;
    clearTimeout(sessionTimers.get(it));
    sessionTimers.set(it,setTimeout(()=>saveSession(it.sourceId,snapshot(it)).catch(()=>{staleStorage=true;}),160));
  }
  function restoreState(it,state,coordinateFiles=coordinates){
    if(!state)return;
    for(const {i} of bodyFields)if(Number.isFinite(state.values?.[i]))it.values[i]=state.values[i];
    if(Number.isFinite(state.nipStandRate))it.nipStandRate=T.MathUtils.clamp(state.nipStandRate,0,1);
    if(Number.isInteger(state.suit)&&state.suit>=0&&state.suit<it.card?.coordinates.length)it.suit=state.suit;
    for(const {i} of faceFields)if(Number.isFinite(state.faceValues?.[i]))it.faceValues[i]=state.faceValues[i];
    const expr=state.expression||{};
    if(typeof expr.preset==='string'&&(expr.preset==='neutral'||expr.preset in expressionPresets))it.expression.preset=expr.preset;
    for(const key of ['blink','mouth','blush'])if(Number.isFinite(expr[key]))it.expression[key]=T.MathUtils.clamp(expr[key],0,1);
    it.expression.lookAt=expr.lookAt===true;
    it.clothingMode=state.clothingMode==='manual'?'manual':'auto';
    it.clothingState=it.clothingMode==='manual'&&['half','nude'].includes(state.clothingState)?state.clothingState:'full';
    for(const [k,v] of Object.entries(state.partVisibility||{}))if(/^(head|body|hair|wear|acc)\/\d+$/.test(k)&&typeof v==='boolean')it.partVisibility[k]=v;
    const render=state.renderSettings||{};
    if(Object.hasOwn(RENDER_STYLES,render.style))it.renderSettings.style=render.style;
    for(const key of ['toon','softFace','brows'])if(typeof render[key]==='boolean')it.renderSettings[key]=render[key];
    for(const key of ['shadow','warmth','gloss','rim','outline','bloom'])if(Number.isFinite(render[key]))it.renderSettings[key]=T.MathUtils.clamp(render[key],0,key==='outline'?4:1);
    if(/^#[0-9a-f]{6}$/i.test(render.outlineColor))it.renderSettings.outlineColor=render.outlineColor;
    if(Array.isArray(render.light)&&render.light.length===2&&render.light.every(Number.isFinite))it.renderSettings.light=render.light.map(v=>T.MathUtils.clamp(v,-1,1));
    if(['sky','warm','night'].includes(render.mood))it.renderSettings.mood=render.mood;
    if(['beach','studio','alpha'].includes(render.backdrop))it.renderSettings.backdrop=render.backdrop;
    for(const [s,key] of Object.entries(state.coordinateRefs||{})){
      const suit=Number(s),bytes=coordinateFiles.get(key);
      if(!bytes||!Number.isInteger(suit)||suit<0||suit>=it.card?.coordinates.length)continue;
      it.coordinateRefs[suit]=key;it.applyCoordinate?.(parsedCoordinate(key,bytes),suit,false);
    }
    for(const [s,refs] of Object.entries(state.keptHair||{})){
      const suit=Number(s);
      if(!Number.isInteger(suit)||suit<0||suit>=it.card?.coordinates.length||!Array.isArray(refs))continue;
      it.coordinateHair?.set(suit,refs.filter(d=>d?.kind==='acc'&&d.raw&&typeof d.k==='string'&&Number.isInteger(d.slot)).map(({sourceCoordinate,...d})=>({
        ...d,materialCoordinate:coordinateFiles.has(sourceCoordinate)?parsedCoordinate(sourceCoordinate,coordinateFiles.get(sourceCoordinate)):null
      })));
    }
    if(it.card){
      it.hairSameSetting=state.hairSameSetting!==false;it.eyesSameSetting=state.eyesSameSetting!==false;
      const edits=state.makerEdits||{},preview=makerPreview(it.card,edits,it.coordinateCards);
      it.makerEdits={...edits};
      it.title=preview.card.name;
      if(Object.hasOwn(edits,'Status.nipStandRate'))it.nipStandRate=preview.card.nipStandRate;
    }
  }
  function changedKeys(it){return new Map([...it.changes].map(([key,k])=>[key,library.get(k)]));}
  function gearAt(it,kind,i,rowsByKey=library){const k=slotKey(kind,i,it.suit);return rowsByKey.get(it.changes.get(k))||(kind==='hair'||!it.coordinateRefs[it.suit]?it.baseRows.get(k):null);}
  function makerPart(it,kind,i,suit=it.suit){
    if(kind==='hair')return 'hair.parts.'+i+'.';
    return 'coordinates.'+suit+'.'+(kind==='wear'?'clothes':'accessories')+'.parts.'+i+'.';
  }
  function makerOverrides(it,kind,i,suit=it.suit){
    const part=makerPart(it,kind,i,suit),sub='coordinates.'+suit+'.clothes.subPartsId.';
    return Object.keys(it.makerEdits).some(key=>key.startsWith(part)||kind==='wear'&&i===0&&key.startsWith(sub));
  }
  async function dress(it,{rowsByKey=library,modelLinks=bindings,modelFiles=models,images,detached=false}={}){
    const revision=++it.gearRevision,rows=[];if(!detached)it.repaint=draw;
    for(const kind of ['wear','hair'])for(let i=0;i<(kind==='wear'?9:4);i++){const r=gearAt(it,kind,i,rowsByKey);if(r&&!makerOverrides(it,kind,i))rows.push(r);}
    const accessorySlots=new Set([...it.baseRows.keys(),...it.changes.keys()].filter(k=>k.startsWith('acc/'+it.suit+'/')).map(k=>Number(k.split('/')[2])));
    for(const i of accessorySlots){const row=gearAt(it,'acc',i,rowsByKey);if(row&&!makerOverrides(it,'acc',i))rows.push(row);}
    if(await it.dress(rows,images)===false||revision!==it.gearRevision)return;
    for(const [k,g] of it.renderedGear){g.removeFromParent();dispose({object:g});}
    it.renderedGear.clear();
    if(it.card&&slot().current===it)resourceList(it);
    for(const row of rows){
      const link=modelLinks.get(row.asset),file=link&&modelFiles.get(link);if(!file||row.kind==='acc')continue;
      const obj=await loadWearable(file.bytes);
      if(revision!==it.gearRevision||(!detached&&!it.object.parent)){dispose({object:obj});return;}
      const key=row.kind+'/'+row.slot;for(const mesh of it.partsBySlot[key]||[])mesh.visible=false;
      it.renderedGear.set(key,fit(obj,row,it));
    }
    it.refreshVisibility?.();if(detached)return;
    if(slot().current===it)partPane(it);draw();
  }
  async function createFrom(bytes,c=readCard(bytes),getCatalog,sourceId){
    const hash=sourceId||await digest(bytes),rows=await inventory(c,hash);
    const images=new Map(),hashes=new WeakMap(),props=c.nativeMaterial?.props||[],tex=c.nativeMaterial?.tex||{};
    async function imageKey(bytes){if(!bytes)return null;if(hashes.has(bytes))return hashes.get(bytes);const key=await digest(bytes);hashes.set(bytes,key);images.set(key,bytes.slice());return key;}
    const wearSlots=['ct_top_parts_A','ct_clothesBot','ct_bra','ct_shorts','ct_gloves','ct_panst','ct_socks','ct_shoes_inner','ct_shoes_outer'];
    for(const r of rows){
      const maps={},type={acc:2,wear:1,hair:3}[r.kind];
      for(const p of props)if(p.ObjectType===type&&p.Slot===r.slot&&(r.kind==='hair'||p.CoordinateIndex===r.coord)&&p.Property==='MainTex'&&tex[p.TexID]){
        maps[p.MaterialName.toLowerCase()]=await imageKey(tex[p.TexID]);
      }
      const layer=r.kind==='wear'&&c.nativeMaterial?.clothes?.[r.coord]?.[wearSlots[r.slot]];
      const hidden=(c.nativeMaterial?.renderers||[]).filter(p=>p.ObjectType===type&&p.Slot===r.slot&&(r.kind==='hair'||p.CoordinateIndex===r.coord)&&p.Property===0&&String(p.Value)==='0').map(p=>p.RendererName.toLowerCase());
      const rims={};
      for(const prop of c.nativeMaterial?.floats||[]){
        if(prop.ObjectType!==type||prop.Slot!==r.slot||(r.kind!=='hair'&&prop.CoordinateIndex!==r.coord))continue;
        if(!['rimv','rimpower'].includes(prop.Property.toLowerCase())||!Number.isFinite(Number(prop.Value)))continue;
        const mat=prop.MaterialName.toLowerCase();(rims[mat]||={})[prop.Property.toLowerCase()]=Number(prop.Value);
      }
      if(Object.keys(maps).length||layer||hidden.length||Object.keys(rims).length){r.look={maps,hidden,...(Object.keys(rims).length?{rims}:{}),overlay:await imageKey(layer?.[0]),hide:!!layer?.[1]};
        r.key+=':'+await digest(new TextEncoder().encode(JSON.stringify(r.look)));}
    }
    const it=emptyActor(c,getCatalog,await prepareNative(c,getCatalog));it.sourceId=hash;it.rows=rows;it.paletteImages=[...images];
    for(const r of rows){
      r.source=c.name;r.nativeKey=nativeKey(c,r.kind,r.slot,r.coord);
      if(r.kind==='wear'&&r.slot===0&&[1,2].includes(r.id))r.subKeys=dependencies(c,r.coord).filter(d=>d.kind==='sub').map(d=>d.k);
      const name=r.kind==='acc'&&assetName(r.nativeKey,getCatalog);
      if(name)r.label=name+' · '+labelFor(c.game,'acc',r.slot);
      it.baseRows.set(slotKey(r.kind,r.slot,r.coord),r);
    }
    return it;
  }
  function activate(s,it){
    s.files=null;s.choices=[];s.choice=null;replace(s,it);refresh();
  }
  function resourceList(it){
    if(!it.card)return;
    const rows=it.nativeInfo?.refs||dependencies(it.card,it.suit);
    const n=it.nativeInfo;
    updateNotice(it);
    $('cardInfo').textContent=it.card.game+(it.native?` · ${n?.seen?.length||0} 个部件`+(n?.missing?.length?` · 缺 ${n.missing.length} 项`:''):' · 参数人台');
    const label={head:'头模',acc:'配件',wear:'穿搭',hair:'发型',sub:'校服部件'};
    $('resourceList').replaceChildren(...rows.map(r=>{const li=document.createElement('li');const name=assetName(r.k);
      li.classList.toggle('missing',!name&&r.required);li.classList.toggle('optional',!name&&!r.required);
      li.textContent=r.effect?'粒子特效暂不支持渲染：'+r.effect:label[r.kind]+' '+(r.slot+1)+' · '+(name||r.k)+(r.disabled?'（卡内设为隐藏）':name?'':r.required?'（缺资源）':'（缺资源，可选）');return li;}));
  }
  function missingParts(it){
    if(!it?.card)return [];
    const refs=it.nativeInfo?.refs||dependencies(it.card,it.suit);
    return refs.filter(r=>!r.effect&&(it.nativeInfo?.missing.includes(r.k)||!assetName(r.k)));
  }
  function missingReplacements(it,missing){
    const patch={};
    if(!it.native)return patch;
    for(const d of missing){
      const {k,kind,retained}=d;
      if(retained||!k.startsWith('base|')||assetName(k))continue;
      let i=d.slot;
      if(kind==='acc'){
        const accIndex=d.materialSlot??d.slot;
        if(!Number.isInteger(accIndex)||accIndex<0||accIndex>=20)continue;
        i=accIndex;
      }
      const sourceSlot=kind==='sub'?slotKey('wear',0,it.suit):slotKey(kind,i,it.suit);
      if(it.changes.has(sourceSlot))continue;
      const cat=Number(k.split('|')[1]);
      const key=kind==='head'?'face.headId':kind==='sub'?'coordinates.'+it.suit+'.clothes.subPartsId.'+i:
        makerPart(it,kind,i)+'id';
      const builtins=makerStyles(cat,it.card.sex,{builtin:true}).filter(row=>assetName(row.key));
      const preferred=femaleTemplateParts.find(([,category])=>category===cat)?.[3];
      const safe=row=>!makerConflicts(it.card,{[key]:row.id},it.coordinateCards).length;
      const row=(it.card.sex===1&&builtins.find(row=>row.id===preferred&&safe(row)))||builtins.find(safe);
      if(row)patch[key]=row.id;
    }
    return patch;
  }
  function updateNotice(it){
    const missing=missingParts(it);
    const effects=[...new Set(it.nativeInfo?.effects||[])];
    const messages=effects.map(name=>'粒子特效暂不支持渲染：'+name);
    if(missing.length){
      const labels=missing.map(({kind,slot:i})=>kind==='head'?'头部':kind==='sub'?'上装':labelFor(it.card.game,kind,i));
      messages.unshift('缺少部件：'+[...new Set(labels)].join('、')+'。');
    }
    $('missingNotice').hidden=!messages.length;$('missingText').textContent=messages.join(' ');
    $('missingImport').hidden=!missing.length;
    $('missingReplace').hidden=!missing.length||!Object.keys(missingReplacements(it,missing)).length;
  }
  $('missingReplace').onclick=()=>{
    const it=slot().current,patch=missingReplacements(it,missingParts(it)),keys=Object.keys(patch);
    if(keys.length)editMaker(it,patch,true,keys.some(key=>key.startsWith('hair.'))?' 头发更换会同步作用于全部穿搭。':'');
  };
  function partPane(it){
    for(const group of clothingBars){
      group.hidden=!it.native;
      for(const button of group.children)button.setAttribute('aria-pressed',String(button.dataset.state===
        (it.clothingMode==='auto'?'auto':it.clothingState)));
      group.title=clothingNames[it.clothingState]||'';
    }
    $('clearCoordinate').hidden=!it.coordinateRefs?.[it.suit];
    if(!it.native){$('nativeParts').replaceChildren();return;}
    const groups=[['wear','服装'],['hair','发型'],['acc','配件'],['base','角色基础']];
    const refs=it.nativeInfo?.refs||[];
    const nameOf=(kind,i)=>{
      if(kind==='body')return '基础身体';if(kind==='head')return '角色头部';
      const ref=refs.find(r=>(r.kind===kind||(r.kind==='sub'&&kind==='wear'&&i===0))&&r.slot===i);
      const item=ref&&assetName(ref.k);
      const slotLabel=labelFor(it.card.game,kind,i);
      return item?`${slotLabel} · ${item}`:slotLabel;
    };
    const keys=new Set([...Object.entries(it.partsBySlot||{}).filter(([,items])=>items.length).map(([k])=>k),...it.renderedGear?.keys()||[]]);
    const nodes=[];
    for(const [gk,gtitle] of groups){
      const items=[...keys].filter(k=>{
        const [kind]=k.split('/');
        return gk==='base'?(kind==='head'||kind==='body'):kind===gk;
      }).sort((a,b)=>Number(a.split('/')[1])-Number(b.split('/')[1]));
      if(!items.length)continue;
      const head=document.createElement('div');head.className='part-group-title';head.textContent=gtitle;nodes.push(head);
      for(const key of items){
        const [kind,i]=key.split('/'),l=document.createElement('label'),span=document.createElement('span'),check=document.createElement('input');
        l.className='part-row';span.textContent=nameOf(kind,Number(i));
        check.type='checkbox';check.checked=it.categoryVisible(key);
        check.onchange=()=>{
          it.setPartVisible(key,check.checked);rememberSession(it);partPane(it);draw();
        };
        l.append(span,check);nodes.push(l);
      }
    }
    for(const ref of refs)if(ref.effect){const line=document.createElement('p');line.textContent='粒子特效暂不支持渲染：'+ref.effect;nodes.push(line);}
    $('nativeParts').replaceChildren(...nodes);
  }
  const clothingNames={auto:'自动',full:'着衣',half:'半脱',nude:'全脱'};
  const clothingBars=[...document.querySelectorAll('.clothing-states')];
  function clothingContext({mode,bodySlot}){
    if(mode==='body')return bodySlot===1||bodySlot===2?'nude':'half';
    if(['suits','wear','hair','face','acc','profile'].includes(mode))return 'full';
  }
  function autoClothing(it,state){
    if(!it.native||it.clothingMode!=='auto'||!state)return;
    it.autoClothingState=state;
    if(it.clothingState===state)return;
    it.setClothingState(state);rememberSession(it);partPane(it);draw();
  }
  for(const group of clothingBars)for(const [state,label] of Object.entries(clothingNames)){
    const button=document.createElement('button');button.type='button';button.dataset.state=state;button.textContent=label;
    button.onclick=()=>{
      const it=slot().current;
      it.clothingMode=state==='auto'?'auto':'manual';
      const active=$('tabWardrobe').getAttribute('aria-selected')==='true';
      it.setClothingState(state==='auto'?(active?clothingContext(wardrobePane.context()):it.autoClothingState)||'full':state);
      rememberSession(it);partPane(it);draw();
    };
    group.append(button);
  }
  $('originalBtn').onclick=()=>{
    const on=$('originalBtn').getAttribute('aria-pressed')!=='true';
    $('originalBtn').setAttribute('aria-pressed',String(on));$('originalPair').hidden=!on;
    if(on)setCharacterExpanded(true);
  };
  $('alignBtn').onclick=()=>{
    const on=$('alignBtn').getAttribute('aria-pressed')!=='true';
    $('alignBtn').setAttribute('aria-pressed',String(on));$('originalOverlay').hidden=$('opacityRow').hidden=!on;
    if(on)setCharacterExpanded(true);
  };
  $('overlayOpacity').oninput=()=>$('originalOverlay').style.opacity=Number($('overlayOpacity').value)/100;
  $('overlayOpacity').oninput();

  $('faceCamera').onclick=()=>{const it=slot().current;const head=it.joints?.['头'];if(!head)return;
    const at=head.localToWorld(new T.Vector3(0,.092,.015)),d=it.object.getWorldScale(new T.Vector3()).y;
    controls.target.copy(at);camera.position.copy(at).add(new T.Vector3(.018,.03,.78*d));controls.update();draw(false,'camera');};
  $('saveMesh').onclick=async()=>{leaveWalk();const s=slot(),it=s.current;
    try{const bytes=await exportVisible(it);download(it.title+'_当前姿势.glb',bytes,'model/gltf-binary');tell(s,'已导出当前穿搭和姿势的 GLB。');}catch(e){fail(s,e);}};
  function renderStatus(it){
    if(!it.native)return '人台显示体型和配色。';
    const n=it.nativeInfo;return '原生模型 · '+n.seen.length+' 个部件实例'+(n.missing.length?' · '+n.missing.length+' 项缺少资源':'')+'。'+
      [...new Set(n.effects)].map(name=>' 粒子特效暂不支持渲染：'+name+'。').join('');
  }
  async function openCard(s,file,rev=++s.version,raw,builtin=false,sourceId,{fillFemaleTemplate=false}={}){
    leaveWalk(s);
    if(file.size>180*1024*1024)throw new Error('单张卡超过 180 MB');await ready;
    raw??=new Uint8Array(await file.arrayBuffer());if(rev!==s.version)return;
    const parsed=readCard(raw);let note='';
    try{
      const extra=!builtin&&['KK','KKS'].includes(parsed.game)?await matchLocal(raw):null;
      if(extra&&rev===s.version&&!(await registerBank(extra)).saved)note=' '+bankCacheWarning+'。';
    }catch(e){note=' 素材匹配失败：'+e.message;}
    if(rev!==s.version)return;
    const it=await createFrom(raw,parsed,undefined,sourceId);
    try{
      if(rev!==s.version)return;
      if(builtin&&!sourceId&&!it.native)throw new Error('缺少内置角色的原生模型资源');
      restoreState(it,sessions.get(it.sourceId));it.body(it.values);
      if(fillFemaleTemplate)for(const [key,cat,original,replacement] of femaleTemplateParts){
        if(!assetName('base|'+cat+'|'+original))it.makerEdits[key]=replacement;
      }
      await persist(it.rows,[],[],it.paletteImages);
      if(rev!==s.version)return;
      await dress(it,{detached:true});
      await it.texturesReady?.();
      if(rev!==s.version)return;
      it.repaint=draw;activate(s,it);
      tell(s,it.card.game+' · '+it.card.coordinates.length+' 套穿搭已登记。'+renderStatus(it)+
        (staleStorage?' 本地存储不可用，请导出工程。':'')+note+' '+startupNotes.join(' '),!!note||staleStorage||!!startupNotes.length);
    }finally{
      if(s.current!==it)dispose(it);
    }
  }
  function show(it){
    const active=!!it?.atelier;$('noBody').hidden=active;
    if(!it?.card)updateNotice(it);
    $('originalBtn').hidden=$('alignBtn').hidden=!it?.card;
    $('originalPair').hidden=!it?.card||$('originalBtn').getAttribute('aria-pressed')!=='true';
    $('originalOverlay').hidden=$('opacityRow').hidden=!it?.card||$('alignBtn').getAttribute('aria-pressed')!=='true';
    $('resourceDetails').hidden=!it?.card;$('faceCamera').disabled=!it?.joints?.['头'];$('nativeFace').hidden=!it?.native;
    $('noFace').hidden=!!(it?.native||it?.morphs?.length);
    $('bodySection').hidden=!active;$('suitBox').hidden=!it?.card;$('poseExtras').hidden=!active;
    $('quickSave').disabled=$('saveProject').disabled=!active;$('saveNative').disabled=!it?.card;$('cardStrip').hidden=!it?.card;
    if(it?.card){resourceList(it);
      if(!it.photoURL)it.photoURL=URL.createObjectURL(new Blob([it.card.png],{type:'image/png'}));
      $('cardPhoto').src=$('originalOverlay').src=$('originalPair').src=it.photoURL;
      $('cardName').textContent=it.title;
      $('suits').replaceChildren(...it.card.coordinates.map((_,i)=>new Option(suitNames(it.card.game)[i]||'穿搭 '+(i+1),i)));$('suits').value=it.suit;
      $('suitPills').replaceChildren(...Array.from($('suits').options,o=>{
        const b=document.createElement('button');b.textContent=o.text;b.setAttribute('aria-pressed',String(Number(o.value)===it.suit));b.onclick=()=>selectSuit(Number(o.value));return b;
      }));
    }
    if(active){
      showBody(it);
      if(!it.native)$('presets').replaceChildren(...poseNames.map(name=>{
        const b=document.createElement('button');b.textContent=name;
        b.setAttribute('aria-pressed',String(it.preset===name));b.onclick=()=>{it.setPose(name);manual(it);it.preset=name;refresh();};return b;
      }));
      $('shapeNipStand').closest('label').hidden=it.card?.sex!==1||!it.native||!it.card.supportsNipStand;
      $('handles').setAttribute('aria-pressed',String(showHandles));
    }
    showPoseLibrary(it);
    handles?.set(active&&showHandles&&!handlesSuspended);
    if(it.native){showFace(it);expressionPane(it);}
    partPane(it);wardrobePane();
  }
  const poseTabs=[$('pose3DTab'),$('poseWearTab')];
  const poseCategories=kks=>kks?['全部',...new Set(kksPoses.items.map(p=>p.category))]:
    ['全部',...new Set(poseWear.items.map(p=>p.series))];
  let poseMode=0,poseFilter='全部',poseActor;
  function posePreview(photo,alt){
    const img=document.createElement('img');img.src=photo;img.alt=alt;img.loading='lazy';return img;
  }
  function useLibraryPose(actor,p,partner=false){
    if(!actor.atelier)return;
    const q=partner?p.qB:p.q,positions=partner?p.offsetsB:p.offsets;
    const bones=Object.fromEntries(kksPoses.joints.map((joint,i)=>[joint,q[i]]));
    const offsets=actor.setPoseOffsets?Object.fromEntries(kksPoses.joints.map((joint,i)=>[joint,positions[i]])):null;
    applyPose(actor,{version:2,bones,offsets});actor.preset=p.name;actor.poseId=p.id;
  }
  const wearDialog=$('poseWearDetail'),online=$('poseWearOnline'),poseImage=$('poseWearPreview');
  const onlineLink=$('poseWearOriginal'),loadingImage=$('poseWearLoading');
  let poseViewRequest=0;
  wearDialog.addEventListener('close',()=>{if(!wearDialog.open)poseViewRequest++;});
  function referenceDetail(p){
    $('poseWearTitle').textContent=p.name;
    $('poseWearJapanese').textContent=p.ja+' · '+p.series;
    let view='diag';
    const onlineViews=new Map(p.views.map(([name,thumb,full])=>[name,{thumb,full}]));
    function swapImage(){
      const request=++poseViewRequest,[name]=POSE_VIEWS[view],ref=onlineViews.get(name);
      const offline=()=>{poseImage.src=posePreviewURL(p,view);poseImage.alt=p.name+' · '+name;};
      onlineLink.hidden=true;loadingImage.hidden=true;poseImage.hidden=false;
      if(!online.checked||!ref){offline();return;}
      poseImage.removeAttribute('src');poseImage.hidden=true;loadingImage.hidden=false;
      const candidate=new Image();
      candidate.referrerPolicy=poseImage.referrerPolicy='no-referrer';
      candidate.onload=()=>{
        if(request!==poseViewRequest)return;
        poseImage.src=candidate.src;poseImage.alt=p.ja+' · '+name;
        loadingImage.hidden=true;poseImage.hidden=false;
        onlineLink.href=new URL(ref.full,poseWear.base).href;onlineLink.hidden=false;
      };
      candidate.onerror=()=>{
        if(request!==poseViewRequest)return;
        loadingImage.hidden=true;poseImage.hidden=false;offline();
      };
      candidate.src=new URL(ref.thumb,poseWear.base).href;
    }
    const angles=Object.entries(POSE_VIEWS).map(([id,[name]])=>{
      const b=document.createElement('button');b.textContent=name;
      b.onclick=()=>{view=id;refreshView();};
      return [id,name,b];
    });
    function refreshView(){
      const visible=angles.filter(([,name])=>!online.checked||onlineViews.has(name));
      if(!visible.some(([id])=>id===view))view=visible[0]?.[0]||'diag';
      for(const [id,,b] of visible)b.setAttribute('aria-pressed',String(id===view));
      $('poseWearAngles').replaceChildren(...visible.map(([, ,b])=>b));swapImage();
    }
    online.checked=false;online.disabled=!p.views.length;online.onchange=refreshView;
    const apply=$('applyPoseWear'),both=$('applyPoseWearBoth');
    apply.disabled=!slot().current.atelier;
    both.hidden=!p.qB||!comparing();both.disabled=!slots.every(s=>s.current.atelier);
    apply.onclick=()=>{useLibraryPose(slot().current,p);wearDialog.close();refresh();};
    both.onclick=()=>{
      useLibraryPose(slots[0].current,p);useLibraryPose(slots[1].current,p,true);
      wearDialog.close();refresh();tell(slot(),'已为角色 A 和 B 应用搭档姿势。');
    };
    refreshView();wearDialog.showModal();
  }
  function renderPoseLibrary(){
    const ref=poseMode===1,it=slot().current,query=$('poseSearch').value.trim().toLowerCase();
    const items=(ref?poseWear.items:kksPoses.items).filter(p=>
      (poseFilter==='全部'||poseFilter===(ref?p.series:p.category))&&
      [p.name,p.ja,p.number,p.category,p.categoryJa,p.series,p.seriesJa,...(p.tags||[])].join(' ').toLowerCase().includes(query));
    const cards=items.map(p=>{
      const b=document.createElement('button'),name=document.createElement('strong');
      b.className='pose-tile';b.dataset.poseId=p.id;name.textContent=p.name;
      const img=posePreview(posePreviewURL(p,p.view||'diag'),p.name+' · 3D 姿势');
      b.append(img,name);
      b.disabled=ref?!it.atelier:!it.native;b.setAttribute('aria-pressed',String(it.poseId===p.id));
      b.onclick=()=>{
        useLibraryPose(slot().current,p);refresh();
        if(ref&&p.qB&&comparing())referenceDetail(p);
      };
      if(ref){
        const ja=document.createElement('small');ja.textContent=p.ja;b.append(ja);b.title=p.series+' · '+p.category;
        const wrapper=document.createElement('div'),detail=document.createElement('button');
        wrapper.className='pose-entry';detail.className='pose-angles';detail.textContent='5视角';
        detail.setAttribute('aria-label',p.name+' · 5视角');
        detail.onclick=e=>{e.stopPropagation();referenceDetail(p);};wrapper.append(b,detail);
        return wrapper;
      }else{
        b.title=p.tags.join(' · ');
      }
      return b;
    });
    if(!cards.length){const empty=document.createElement('p');empty.textContent='没有匹配的姿势。';cards.push(empty);}
    $(ref?'poseWearGrid':'kksPoseGrid').replaceChildren(...cards);
    $('poseFilters').replaceChildren(...poseCategories(!ref).map(category=>{
      const b=document.createElement('button');b.textContent=category;b.setAttribute('aria-pressed',String(category===poseFilter));
      b.onclick=()=>{poseFilter=category;renderPoseLibrary();};return b;
    }));
    poseActor=it;
  }
  function showPoseLibrary(it){
    if(poseActor!==it)renderPoseLibrary();
    else for(const b of $(poseMode===0?'kksPoseGrid':'poseWearGrid').querySelectorAll('[data-pose-id]')){
      b.setAttribute('aria-pressed',String(it.poseId===b.dataset.poseId));
    }
  }
  for(const [i,tab] of poseTabs.entries())tab.onclick=()=>{
    poseMode=i;poseFilter='全部';
    for(const [j,b] of poseTabs.entries()){
      b.setAttribute('aria-selected',String(j===i));$(b.getAttribute('aria-controls')).hidden=j!==i;
    }
    renderPoseLibrary();
  };
  $('poseSearch').oninput=renderPoseLibrary;
  $('pose3DTab').textContent='KKS 原版 3D ('+kksPoses.items.length+')';
  $('poseWearTab').textContent='PoseWear 全量 3D ('+poseWear.items.length+')';
  $('poseWearCredit').textContent=poseWear.credit+' · 离线合成姿势';

  function sliders(container,fields,prefix,groups,initial,apply){
    const nodes=new Map();
    for(const {i,name,group} of fields){
      if(!nodes.has(group)){
        if(groups){
          const box=document.createElement('details'),title=document.createElement('summary'),list=document.createElement('div');
          title.textContent=group;box.append(title,list);box.open=nodes.size===0;$(container).append(box);nodes.set(group,list);
        }else nodes.set(group,$(container));
      }
      const label=document.createElement('label'),title=document.createElement('span'),input=document.createElement('input'),out=document.createElement('output');
      label.className='bodyline';title.textContent=name;input.type='range';input.id=prefix+i;input.step=1;input.min=0;input.max=100;
      input.setAttribute('aria-label',name);out.id=prefix+'Val'+i;label.append(title,input,out);nodes.get(group).append(label);
      input.oninput=()=>{const it=slot().current;apply(it,i,Number(input.value)/100,group);out.textContent=input.value;draw();};
    }
    return it=>{
      for(const {i} of fields){
        const val=Math.round(initial(it,i)*100),input=$(prefix+i);
        input.min=Math.min(0,val);input.max=Math.max(100,val);input.value=val;$(prefix+'Val'+i).textContent=val;
      }
    };
  }
  const showBody=sliders('bodyFields',[...bodyFields,{i:'NipStand',name:'乳头挺立',group:'胸部'}],'shape',true,
    (it,i)=>i==='NipStand'?it.nipStandRate:it.values[i]??.5,(it,i,value,group)=>{
      if(it.native){it.autoClothingState=group==='胸部'?'nude':'half';autoClothing(it,it.autoClothingState);}
      if(i==='NipStand'){
        it.nipStandRate=value;it.makerEdits={...it.makerEdits,'Status.nipStandRate':value};
      }else it.values[i]=value;
      it.body(it.values);rememberSession(it);
    });
  const showFace=sliders('faceFields',faceFields,'face',true,(it,i)=>it.faceValues[i]??.5,(it,i,value)=>{
    it.faceValues[i]=value;it.setFaceShape?.(it.faceValues);rememberSession(it);
  });
  $('resetBody').onclick=()=>{const it=slot().current;for(const {i} of bodyFields)it.values[i]=it.card?.body.shapeValueBody[i]??.5;it.nipStandRate=it.card?.nipStandRate??0;delete it.makerEdits['Status.nipStandRate'];it.body(it.values);rememberSession(it);refresh();};
  $('resetFace').onclick=()=>{const it=slot().current;it.setFaceShape?.(it.card.face.shapeValueFace.slice());showFace(it);rememberSession(it);draw();};
  function setExpression(it,settings){it.setExpression?.(settings.preset??it.expression.preset,settings);rememberSession(it);expressionPane(it);draw();}
  const choices=[['neutral','默认表情'],['smile','自然微笑'],['laugh','开心大笑'],['wink','俏皮眨眼'],['shy','害羞红晕'],['surprise','惊讶张嘴'],['closed','温柔闭眼']];
  for(const [key,name] of choices){
    const b=document.createElement('button');b.textContent=name;b.dataset.expression=key;
    b.onclick=()=>setExpression(slot().current,{preset:key,blink:0,mouth:0,blush:0});$('expressions').append(b);
  }
  const expressionSliders=[['blink','眨眼'],['mouth','嘴型'],['blush','腮红']];
  function expressionPane(it){
    if(!it.native)return;
    for(const b of $('expressions').children)b.setAttribute('aria-pressed',String(it.expression.preset===b.dataset.expression));
    $('lookAt').checked=it.expression.lookAt;
    for(const [key] of expressionSliders){const input=$('expression'+key);input.value=it.expression[key]*100;input.nextElementSibling.textContent=Math.round(input.value)+'%';}
  }
  sliders('expressionFields',expressionSliders.map(([i,name])=>({i,name})),'expression',false,()=>0,(it,key,val)=>{
    it.setExpression?.(it.expression.preset,{[key]:val});rememberSession(it);
    queueMicrotask(()=>expressionPane(it));
  });
  $('lookAt').onchange=()=>setExpression(slot().current,{lookAt:$('lookAt').checked});
  function outfitTarget(s){return {it:s.current,suit:s.current.suit,rev:++s.version};}
  function isOutfitTarget(s,{it,suit,rev}){return s.current===it&&it.suit===suit&&s.version===rev;}
  function resetOutfitVisibility(it){it.partVisibility={};if(it.clothingMode==='auto')it.clothingState='full';}
  function captureHair(it){
    return $('keepHairAcc').checked&&it.nativeInfo?retainedHair(it.card,it.nativeInfo.refs,it.suit):[];
  }
  async function selectSuit(i){
    const s=slot(),it=s.current;
    if(i===it.suit){
      if(it.coordinateRefs[i])try{await applyCoordinate(s,null);}catch(e){fail(s,e);}
      return;
    }
    const rev=++s.version;
    it.coordinateHair?.set(i,captureHair(it));
    resetOutfitVisibility(it);it.suit=i;
    try{
      await dress(it);if(rev!==s.version)return;
      rememberSession(it);refresh();tell(s,renderStatus(it));
    }catch(e){if(rev===s.version)fail(s,e);}
  }
  const coordinateCache=new Map(),coordinateKeys=new WeakMap(),coordinatePhotos=new Map(),matchedCoordinates=new Set();
  function parsedCoordinate(key,bytes){
    if(!coordinateCache.has(key)){
      const card=readCoordinateCard(bytes);coordinateCache.set(key,card);coordinateKeys.set(card,key);
    }
    return coordinateCache.get(key);
  }
  async function applyCoordinate(s,key,target=outfitTarget(s)){
    const {it,suit,rev}=target;
    if(!it.native)throw new Error('请先打开已匹配原生部件的 KK / KKS 人物卡');
    let saved=true;
    if(key&&!matchedCoordinates.has(key)){
      const bank=await matchLocal(coordinates.get(key));
      if(!isOutfitTarget(s,target))return;
      if(bank)saved=(await registerBank(bank)).saved;
      if(saved)matchedCoordinates.add(key);
    }
    if(!isOutfitTarget(s,target))return;
    const coord=key?parsedCoordinate(key,coordinates.get(key)):null;
    it.coordinateHair.set(suit,coord?captureHair(it):[]);
    if(key)it.coordinateRefs[suit]=key;else delete it.coordinateRefs[suit];
    for(const change of it.changes.keys())if(change.startsWith('wear/'+suit+'/')||change.startsWith('acc/'+suit+'/'))it.changes.delete(change);
    for(const change of Object.keys(it.makerEdits))if(change.startsWith('coordinates.'+suit+'.'))delete it.makerEdits[change];
    resetOutfitVisibility(it);it.applyCoordinate(coord,suit,false);
    await dress(it);if(rev!==s.version)return;
    rememberSession(it);refresh();
    tell(s,(coord?'已应用服装卡「'+coord.name+'」。':'')+renderStatus(it)+(saved?'':' '+bankCacheWarning+'。'),!saved);
  }
  async function rememberCoordinates(s,cards,target){
    await persist([],[],[],[],[],cards);wardrobePane();
    if(target&&!isOutfitTarget(s,target))return;
    if(target?.it.native)await applyCoordinate(s,cards[0][0],target);
    else tell(s,'已导入 '+cards.length+' 张服装卡。');
  }
  async function importCoordinates(s,files,apply=false){
    const target=apply?outfitTarget(s):null;
    await ready;
    const cards=[];let problem;
    for(const f of files){
      if(!/\.png$/i.test(f.name||'card.png')||f.size>35e6)continue;
      const bytes=new Uint8Array(await f.arrayBuffer());
      try{const key=await digest(bytes);parsedCoordinate(key,bytes);cards.push([key,bytes]);}
      catch(e){problem=e;}
    }
    if(target&&!isOutfitTarget(s,target))return;
    if(!cards.length)throw problem||new Error('未找到可读取的服装卡 PNG');
    await rememberCoordinates(s,cards,target);
  }
  async function openPNG(s,file){
    const target=outfitTarget(s);
    try{
      if(file.size>180*1024*1024)throw new Error('单张卡超过 180 MB');
      const raw=new Uint8Array(await file.arrayBuffer());
      if(!isOutfitTarget(s,target))return;
      let card;
      try{card=readCoordinateCard(raw);}catch{return await openCard(s,file,target.rev,raw);}
      if(file.size>35e6)throw new Error('单张服装卡超过 35 MB');
      const key=await digest(raw);await ready;
      if(!isOutfitTarget(s,target))return;
      coordinateCache.set(key,card);coordinateKeys.set(card,key);
      await rememberCoordinates(s,[[key,raw]],target);
    }catch(e){if(s.version===target.rev)throw e;}
  }
  let coordTarget,autoDress=false;
  for(const [button,apply] of [['coordBtn',true],['coordImport',false]])$(button).onclick=()=>{
    coordTarget=slot();autoDress=apply;$('coordFile').value='';$('coordFile').click();
  };
  $('coordFile').onchange=()=>{
    const target=coordTarget||slot();
    if($('coordFile').files.length)importCoordinates(target,$('coordFile').files,autoDress).catch(e=>fail(target,e));
  };
  fileButton('cardBtn','cardFile',openPNG);
  $('coordFolderBtn').onclick=()=>{coordTarget=slot();$('coordFolder').value='';$('coordFolder').click();};
  $('coordFolder').onchange=()=>{const target=coordTarget||slot();importCoordinates(target,$('coordFolder').files).catch(e=>fail(target,e));};
  $('clearCoordinate').onclick=()=>applyCoordinate(slot(),null).catch(e=>fail(slot(),e));
  function suitTiles(grid,query){
    const it=slot().current;
    function tile(label,photo,active,apply){
      const button=document.createElement('button'),image=document.createElement('img'),name=document.createElement('span');
      button.type='button';button.title=label;button.setAttribute('aria-pressed',String(active));
      button.onclick=apply;image.loading='lazy';image.alt='';image.src=photo;
      name.textContent=label;button.append(image,name);grid.append(button);
    }
    if(it.card)for(const [i] of it.card.coordinates.entries()){
      const name=suitNames(it.card.game)[i]||'穿搭 '+(i+1);
      if(name.toLowerCase().includes(query))tile(name,it.photoURL,it.suit===i&&!it.coordinateRefs[i],()=>selectSuit(i));
    }
    for(const [key,bytes] of coordinates){
      try{
        const card=parsedCoordinate(key,bytes);if(!card.name.toLowerCase().includes(query))continue;
        if(!coordinatePhotos.has(key))coordinatePhotos.set(key,URL.createObjectURL(new Blob([card.png],{type:'image/png'})));
        tile(card.name,coordinatePhotos.get(key),it.coordinateRefs?.[it.suit]===key,()=>applyCoordinate(slot(),key).catch(e=>fail(slot(),e)));
      }catch(e){console.warn('服装卡',e.message);}
    }
    if(!grid.childElementCount){
      const empty=document.createElement('p');empty.className='notice';
      empty.textContent=query?'没有匹配的套装。':'打开人物卡或导入服装卡。';grid.append(empty);
    }
  }
  async function editMaker(it,patch,redraw,note=''){
    const s=slot();
    if(s.current!==it)return;
    try{
      const keys=Object.keys(patch).filter(key=>{
        const a=patch[key],b=it.makerEdits[key];
        return Array.isArray(a)?!Array.isArray(b)||a.some((value,i)=>value!==b[i]):a!==b;
      });
      if(!keys.length){rememberSession(it);if(redraw)wardrobePane();return;}
      const edits={...it.makerEdits,...patch};
      const preview=makerPreview(it.card,edits,it.coordinateCards);
      it.makerEdits=edits;
      if(keys.some(key=>key.startsWith('Parameter.'))){
        it.title=preview.card.name;$('modelName').textContent=$('cardName').textContent=it.title;
        $('tag'+(s.index===0?'A':'B')).textContent=(s.index===0?'A':'B')+' / '+it.title;
      }
      for(const key of keys){
        const match=/^coordinates\.(\d+)\.(clothes|accessories)\.parts\.(\d+)\.(id|type)$/.exec(key);
        if(match){
          const [,suit,group,index]=match,kind=group==='clothes'?'wear':'acc';
          it.partVisibility[kind+'/'+index]=true;
          if(kind==='acc')it.coordinateHair?.set(Number(suit),(it.coordinateHair.get(Number(suit))||[]).filter(row=>row.slot!==Number(index)));
        }
      }
      if(Object.hasOwn(patch,'Status.nipStandRate')){
        it.nipStandRate=patch['Status.nipStandRate'];it.body(it.values);showBody(it);draw();
      }
      rememberSession(it);
      if(redraw)wardrobePane();
      if(keys.some(key=>key!=='Status.nipStandRate'&&!key.startsWith('Parameter.'))){
        const next=it.gearRevision+1, pending=dress(it);
        try{
          await pending;await it.texturesReady?.();
        }catch(e){if(next===it.gearRevision)throw e;return;}
        if(s.current===it&&next===it.gearRevision){
          const slotChange=keys.some(key=>/\.(type|id|headId)$|\.subPartsId\./.test(key));
          if(redraw&&slotChange)wardrobePane();
          tell(s,renderStatus(it)+note);
        }
      }
    }catch(e){if(s.current===it)fail(s,e);}
  }
  const wardrobePane=setupMaker({actor:()=>slot().current,edit:editMaker,suits:suitTiles,report:e=>fail(slot(),e),
    onContextChange:context=>{const it=slot().current,state=clothingContext(context);if(state)it.autoClothingState=state;autoClothing(it,state);}});
  async function openBuiltin(s,bytes,name){
    const rev=++s.version;
    tell(s,'正在准备 '+name+'…');
    try{await openCard(s,new Blob([bytes],{type:'image/png'}),rev,bytes,true);}
    catch(e){if(rev===s.version)tell(s,name+' 加载失败：'+e.message+'。可从角色库重试。',true);}
  }
  const openKKS=s=>openBuiltin(s,kksCard,'KKS 晚霞');
  const openKK=s=>openBuiltin(s,kkCard,'KK 青瓷');
  const builtinEntries=[
    {id:'kks',name:'KKS 晚霞',meta:'内置 KKS 人物卡',bytes:kksCard,run:s=>openKKS(s)},
    {id:'kk',name:'KK 青瓷',meta:'内置 KK 人物卡',bytes:kkCard,run:s=>openKK(s)},
    {id:'proj',name:'青瓷试衣工程',meta:'内置角色工程 .mistpack',bytes:kkCard,run:s=>openProject(s,new Blob([starter]))},
  ];
  const builtinPhotoURLs=new Map(),scannedCards=[];
  function makeCharCard(imgSrc,title,meta,onClick){
    const b=document.createElement('button');b.type='button';b.className='char-card';
    const img=document.createElement('img');img.src=imgSrc;img.alt='';img.loading='lazy';
    const st=document.createElement('strong');st.textContent=title;
    const sm=document.createElement('small');sm.textContent=meta;
    b.append(img,st,sm);b.onclick=()=>{onClick();$('charLibraryDialog').close();};return b;
  }
  function renderCharLibrary(){
    const q=$('charLibSearch').value.trim().toLowerCase();
    const built=builtinEntries.filter(e=>!q||e.name.toLowerCase().includes(q)||e.meta.toLowerCase().includes(q)).map(e=>{
      if(!builtinPhotoURLs.has(e.id))builtinPhotoURLs.set(e.id,URL.createObjectURL(new Blob([e.bytes],{type:'image/png'})));
      return makeCharCard(builtinPhotoURLs.get(e.id),e.name,e.meta,()=>e.run(slot()).catch(err=>fail(slot(),err)));
    });
    $('builtinGrid').replaceChildren(...built);
    const filtered=scannedCards.filter(c=>!q||c.name.toLowerCase().includes(q)||c.path.toLowerCase().includes(q));
    $('builtinSection').hidden=!built.length;$('scannedSection').hidden=!filtered.length;
    $('charLibEmpty').hidden=!!(built.length||filtered.length);
    $('scannedTitle').textContent=`已扫描文件夹中的角色卡（${filtered.length} / ${scannedCards.length} 张）`;
    $('scannedGrid').replaceChildren(...filtered.map(c=>makeCharCard(c.url,c.name,`${c.game} · ${c.path}`,()=>openCard(slot(),c.file).catch(err=>fail(slot(),err)))));
  }
  $('openCharLibrary').onclick=()=>{renderCharLibrary();$('charLibStatus').textContent='';$('charLibraryDialog').showModal();};
  $('newCharacter').onclick=$('newCharacterFromLibrary').onclick=()=>$('newCharacterDialog').showModal();
  for(const [id,bytes] of [['newKKSFemale',kksFemale],['newKKSMale',kksMale]])$(id).onclick=()=>{
    $('newCharacterDialog').close();$('charLibraryDialog').close();
    const s=slot();openCard(s,new Blob([bytes]),++s.version,bytes,true,'new-'+crypto.randomUUID(),
      {fillFemaleTemplate:id==='newKKSFemale'}).catch(e=>fail(s,e));
  };
  $('closeCharLibrary').onclick=()=>$('charLibraryDialog').close();
  $('charLibSearch').oninput=renderCharLibrary;
  fileButton('charLibScan','charLibFolder',s=>scanFolder(s,Array.from($('charLibFolder').files),true));
  let scanRevision=0;
  async function scanFolder(s,files,fromLibrary=false){
    const revision=++scanRevision;await ready;
    if(revision!==scanRevision)return;
    const pngs=files.filter(f=>/\.png$/i.test(f.name)&&f.size>4096&&f.size<50e6);
    const report=(message,warn=false)=>{
      if(fromLibrary)$('charLibStatus').textContent=message;
      tell(s,message,warn);
    };
    report(`正在扫描 ${pngs.length} 个 PNG 文件…`);
    const foundChars=[],foundCoords=[];
    for(const f of pngs){
      try{
        const bytes=new Uint8Array(await f.arrayBuffer());
        try{
          const card=readCard(bytes);
          const url=URL.createObjectURL(new Blob([card.png],{type:'image/png'}));
          foundChars.push({name:card.name||f.name.replace(/\.png$/i,''),game:card.game,path:f.webkitRelativePath||f.name,url,file:f});
          continue;
        }catch{}
        try{
          const coord=readCoordinateCard(bytes),key=await digest(bytes);
          coordinateCache.set(key,coord);coordinateKeys.set(coord,key);foundCoords.push([key,bytes]);
        }catch{}
      }catch{}
    }
    if(foundCoords.length){await persist([],[],[],[],[],foundCoords);wardrobePane();}
    if(revision!==scanRevision){for(const card of foundChars)URL.revokeObjectURL(card.url);return;}
    for(const old of scannedCards)URL.revokeObjectURL(old.url);
    scannedCards.length=0;scannedCards.push(...foundChars);renderCharLibrary();
    if(foundChars.length){
      if(!fromLibrary&&!$('charLibraryDialog').open)$('charLibraryDialog').showModal();
      report(`扫描完成：检测到 ${foundChars.length} 张人物卡`+(foundCoords.length?`、${foundCoords.length} 张服装卡`:'')+'。');
      return;
    }
    if(foundCoords.length){report(`已导入 ${foundCoords.length} 张服装卡。`);return;}
    report('所选文件夹中未检测到 KK / KKS 人物卡或服装卡 PNG。',true);
  }
  async function registerBank(bytes){
    return bankControls.enqueue(async()=>{
      const result=await bankControls.register(bytes);await bankControls.rebuild();return result;
    });
  }
  async function reloadCurrent(s,old,version){
    if(!old.card||s.current!==old||s.version!==version)return;
    leaveWalk(s);
    const it=await createFrom(old.card.original,old.card,undefined,old.sourceId);
    try{
      if(s.current!==old||s.version!==version)return;
      leaveWalk(s);
      it.changes=new Map(old.changes);
      restoreState(it,snapshot(old));it.body(it.values);
      const pose=poseOf(old);if(!it.setPoseOffsets)delete pose.offsets;
      applyPose(it,pose);it.preset=old.preset;it.poseId=old.poseId;it.autoClothingState=old.autoClothingState;
      await dress(it,{detached:true});await it.texturesReady?.();
      if(s.current!==old||s.version!==version)return;
      it.repaint=draw;replace(s,it);tell(s,renderStatus(it));
    }finally{if(s.current!==it)dispose(it);}
  }
  async function refreshBanks(){
    const results=await Promise.allSettled(slots.map(s=>reloadCurrent(s,s.current,s.version)));
    refresh();
    for(const [i,result] of results.entries())if(result.status==='rejected')fail(slots[i],result.reason);
  }
  setupDesktop(async()=>{
    const s=slot(),old=s.current;if(!old.card)return '素材已登记。打开人物卡时会自动匹配。';
    if(!['KK','KKS'].includes(old.card.game))return '已登记素材。打开 KK / KKS 人物卡时会自动匹配。';
    const bytes=await matchLocal(old.card.original);
    if(!bytes)return '素材已登记。所选资源中未找到这张卡引用的部件。';
    const {count,saved}=await registerBank(bytes);await refreshBanks();
    const message='已匹配 '+count+' 项资源。'+(s.current.native?renderStatus(s.current):'')+(saved?'':' '+bankCacheWarning+'。');
    tell(s,message,!saved);return message;
  },tab=>{
    const it=slot().current;
    if(tab==='Wardrobe'){
      const state=clothingContext(wardrobePane.context())||'full';
      it.autoClothingState=state;autoClothing(it,state);
    }else if(tab==='Body'){
      it.autoClothingState='half';autoClothing(it,'half');
    }else{
      it.autoClothingState='full';autoClothing(it,'full');
    }
  });
  function compatible(it,r){return !it.card||r.standalone||r.game===it.card.game&&r.sex===it.card.sex;}
  function shelfItems(){
    const it=slot().current,[kind,n]=$('shelfSlot').value.split('/'),i=Number(n);
    const rows=[...library.values()].filter(r=>r.kind===kind&&(kind==='acc'||r.slot===i));
    const list=$('shelfList'),selected=list.value;list.replaceChildren(...rows.map(r=>new Option(r.label+' · '+(r.source||'本地')+(bindings.has(r.asset)||assetName(r.nativeKey)?' · 3D':''),r.key)));
    if(rows.some(r=>r.key===selected))list.value=selected;else if(rows.length)list.selectedIndex=0;
    $('shelfStats').textContent=new Set([...library.values()].map(r=>r.asset)).size+' 款 · '+library.size+' 个款式配色 · '+models.size+' 个模型 · '+new Set([...library.values()].map(r=>r.nativeKey).filter(k=>assetName(k))).size+' 款已匹配资源'+(staleStorage?' · 临时存储':'');
    shelfDetails();
  }
  function shelfDetails(){
    const it=slot().current,r=library.get($('shelfList').value);
    $('shelfDetails').textContent=r?(bindings.has(r.asset)?'已有独立 3D 模型':assetName(r.nativeKey)?'已匹配原生模型 · '+assetName(r.nativeKey):'仅有卡内参数，尚未关联 3D 模型')+(r.plugins?' · 含插件数据':''):'本部位尚无条目。';
    const shown=r&&it.native&&gearAt(it,r.kind,r.slot)?.key===r.key&&assetName(r.nativeKey);
    $('downloadAsset').disabled=!r||(!bindings.has(r.asset)&&!shown);
    const acc=$('shelfSlot').value==='acc/all';$('standaloneAsset').disabled=acc;$('backupShelf').disabled=!library.size;
    $('equip').disabled=!it.atelier||!r||!compatible(it,r);$('bindAsset').disabled=!r||acc;$('clearEquip').disabled=!it.atelier;
  }
  for(const k of ['wear','hair'])for(let i=0;i<(k==='wear'?9:4);i++)$('shelfSlot').append(new Option(labelFor('KK',k,i),k+'/'+i));
  $('shelfSlot').append(new Option('配件（含配件式头发、耳机）','acc/all'));
  $('openShelf').onclick=async()=>{await ready;shelfItems();$('shelfStatus').textContent='';$('closet').showModal();};
  $('closeShelf').onclick=()=>$('closet').close();$('shelfSlot').onchange=shelfItems;$('shelfList').onchange=shelfDetails;
  $('downloadAsset').onclick=async()=>{
    const row=library.get($('shelfList').value),model=row&&models.get(bindings.get(row.asset));
    try{if(model)download(model.name||row.label+'.glb',model.bytes,'model/gltf-binary');
      else if(row)download(row.label+'.glb',await exportVisible(slot().current,row.kind+'/'+row.slot),'model/gltf-binary');
    }catch(e){$('shelfStatus').textContent=e.message;}
  };
  $('backupShelf').onclick=async()=>{
    try{
      const rows=[...library.values()],portable=await portableIndexedAssets(rows.flatMap(row=>[row.nativeKey,...(row.subKeys||[])]));
      const bytes=packageProject({},null,rows,'mistlight-wardrobe',[],portable);
      download('雾灯衣柜.mistcloset',bytes,'application/zip');$('shelfStatus').textContent='已导出整个衣柜和关联模型。';}
    catch(e){$('shelfStatus').textContent=e.message;}
  };
  $('mergeShelf').onclick=()=>{$('shelfFile').value='';$('shelfFile').click();};
  $('shelfFile').onchange=async()=>{
    const file=$('shelfFile').files[0];if(!file)return;
    try{if(file.size>projectFileLimit)throw new Error('衣柜文件过大');
      const {rows,links,blobs,images,packs,cards}=await unpackProject(new Uint8Array(await file.arrayBuffer()),'mistlight-wardrobe');
      let banksSaved=true;
      for(const [,pack] of packs)banksSaved=(await registerBank(pack)).saved&&banksSaved;
      const saved=await persist(rows,links,blobs,images,[],cards)&&banksSaved;
      if(packs.length)await refreshBanks();else if(slot().current.atelier)await dress(slot().current);
      wardrobePane();shelfItems();
      $('shelfStatus').textContent='已合并 '+rows.length+' 个款式配色和 '+blobs.length+' 个模型。'+(saved?'':' '+bankCacheWarning+'。');}
    catch(e){$('shelfStatus').textContent=e.message;}
  };
  function put(it,row){
    if(row.kind==='acc'&&it.coordinateHair?.has(it.suit))it.coordinateHair.set(it.suit,it.coordinateHair.get(it.suit).filter(d=>d.slot!==row.slot));
    const k=slotKey(row.kind,row.slot,it.suit);
    clearMakerPart(it,row.kind,row.slot);
    if(!it.coordinateRefs[it.suit]&&it.baseRows.get(k)?.key===row.key)it.changes.delete(k);else it.changes.set(k,row.key);
  }
  function clearMakerPart(it,kind,index){
    const prefix=makerPart(it,kind,index),sub='coordinates.'+it.suit+'.clothes.subPartsId.';
    for(const key of Object.keys(it.makerEdits))if(key.startsWith(prefix)||kind==='wear'&&index===0&&key.startsWith(sub))delete it.makerEdits[key];
    rememberSession(it);
  }
  $('equip').onclick=async()=>{const it=slot().current,r=library.get($('shelfList').value);if(!r||!it.atelier||!compatible(it,r))return;
    put(it,r);try{await dress(it);wardrobePane();shelfDetails();$('shelfStatus').textContent='已试穿 '+r.label+(bindings.has(r.asset)||it.native&&assetName(r.nativeKey)?'。':'，已登记试穿参数。');}catch(e){$('shelfStatus').textContent=e.message;}};
  $('clearEquip').onclick=async()=>{const it=slot().current,[k,i]=$('shelfSlot').value.split('/'),index=k==='acc'?library.get($('shelfList').value)?.slot:Number(i);
    it.changes.delete(slotKey(k,index,it.suit));clearMakerPart(it,k,index);
    try{await dress(it);wardrobePane();shelfDetails();$('shelfStatus').textContent='已恢复此部位。';}
    catch(e){$('shelfStatus').textContent=e.message;}};
  let attach=null;
  function pickAsset(options){
    const s=slot();attach={...options,s,it:s.current,suit:s.current.suit};
    $('assetFile').value='';$('assetFile').click();
  }
  function startStandaloneImport(kind,slotNum,fromCloset){
    pickAsset({kind,slot:slotNum,fromCloset,standalone:true});
  }
  $('bindAsset').onclick=()=>pickAsset({row:library.get($('shelfList').value),fromCloset:true});
  $('standaloneAsset').onclick=()=>{
    const [kind,num]=$('shelfSlot').value.split('/');
    startStandaloneImport(kind,Number(num),true);
  };
  $('assetFile').onchange=async()=>{
    const f=$('assetFile').files[0],a=attach;attach=null;if(!f||!a)return;
    const report=(message,warn=false)=>{if(a.fromCloset)$('shelfStatus').textContent=message;else tell(a.s,message,warn);};
    try{const bytes=new Uint8Array(await f.arrayBuffer()),obj=await loadWearable(bytes);dispose({object:obj});
      const hash=await digest(bytes),key='local:'+a.kind+':'+a.slot+':'+hash;
      const r=a.standalone?{asset:key,key,kind:a.kind,slot:a.slot,standalone:true,label:f.name.replace(/\.glb$/i,''),source:'本地 GLB',color:null}:a.row;
      await persist([r],[[r.asset,hash]],[[hash,{name:f.name,bytes}]]);
      const {s,it,suit}=a;
      if(s.current===it&&it.atelier&&it.suit===suit){if(a.standalone)put(it,r);await dress(it);}
      if(a.fromCloset){shelfItems();$('shelfList').value=r.key;shelfDetails();}
      wardrobePane();report(staleStorage?'已临时导入，请打包当前角色。':'已保存模型。',staleStorage);
    }catch(e){report('导入失败：'+e.message,true);}
  };
  let cardPhotoState;
  const cardSave=$('cardSaveDialog'),saveStatus=$('cardSaveStatus');
  const pngBytes=canvas=>new Promise((resolve,reject)=>canvas.toBlob(async blob=>{
    if(!blob){reject(new Error('未能生成 PNG'));return;}
    try{resolve(new Uint8Array(await blob.arrayBuffer()));}catch(e){reject(e);}
  },'image/png'));
  function showCardPreview(bytes){
    if(cardPhotoState.url)URL.revokeObjectURL(cardPhotoState.url);
    cardPhotoState.url=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));
    $('cardSavePreview').src=cardPhotoState.url;
  }
  function framedCover(cover,state){
    if(!$('cardSaveFrame').checked)return cover;
    const output=document.createElement('canvas');output.width=252;output.height=352;
    const ink=output.getContext('2d');
    ink.fillStyle='#f2ead7';ink.fillRect(0,0,252,352);ink.drawImage(cover,7,7,238,338);
    ink.strokeStyle='#c4ad7d';ink.lineWidth=2;ink.strokeRect(5,5,242,342);
    const shade=ink.createLinearGradient(0,280,0,345);shade.addColorStop(0,'#18283c00');shade.addColorStop(1,'#18283ce8');
    ink.fillStyle=shade;ink.fillRect(7,280,238,65);
    ink.fillStyle='#f9eedb';ink.font='17px serif';ink.textAlign='center';
    ink.fillText(cardSaveName(state),126,326,218);
    return output;
  }
  function cardSaveName({it}){
    return [$('cardSaveLast').value,$('cardSaveFirst').value].filter(Boolean).join(' ')||it.title;
  }
  async function updateShot(state){
    if(!state.cover)return;
    const revision=++state.revision,cover=await pngBytes(framedCover(state.cover,state));
    if(cardPhotoState!==state||revision!==state.revision)return;
    showCardPreview(cover);
  }
  $('saveNative').onclick=()=>{
    leaveWalk();
    const s=slot(),it=s.current;if(!it.card)return;
    const {parameter}=makerPreview(it.card,it.makerEdits,it.coordinateCards).card;
    $('cardSaveLast').value=parameter.lastname??'';$('cardSaveFirst').value=parameter.firstname??'';
    cardPhotoState={s,it,parameter,revision:0};showCardPreview(it.card.coverPng);
    saveStatus.textContent='沿用原卡封面';cardSave.showModal();
  };
  $('cardUseOriginal').onclick=()=>{
    const state=cardPhotoState;state.revision++;
    state.cover=state.facePng=null;showCardPreview(state.it.card.coverPng);saveStatus.textContent='沿用原卡封面';
  };
  $('cardCapture').onclick=()=>{
    const state=cardPhotoState;
    state.capture=(async()=>{
      const cover=captureCardFrame(state.s),face=captureCardFrame(state.s,true);
      state.cover=cover;state.facePng=null;
      const [,bytes]=await Promise.all([updateShot(state),pngBytes(face)]);
      if(cardPhotoState===state&&state.cover===cover){state.facePng=bytes;saveStatus.textContent='已拍摄卡面与近照';}
    })().catch(e=>{if(cardPhotoState===state)saveStatus.textContent=e.message;});
  };
  for(const id of ['cardSaveLast','cardSaveFirst','cardSaveFrame'])$(id).oninput=()=>updateShot(cardPhotoState).catch(e=>{saveStatus.textContent=e.message;});
  cardSave.addEventListener('close',()=>{
    if(cardPhotoState&&!cardSave.open){URL.revokeObjectURL(cardPhotoState.url);$('cardSavePreview').removeAttribute('src');cardPhotoState=null;}
  });
  function pngEdits(it,onlySuit){
      const changes=changedKeys(it),edits={...it.makerEdits},outfits=new Map(it.coordinateCards),skipped=[];
      for(const [key,row] of changes){
        const [kind,suit]=key.split('/');
        if(onlySuit!==undefined&&(kind==='hair'||Number(suit)!==onlySuit)){changes.delete(key);continue;}
        if(row&&makerOverrides(it,row.kind,row.slot,Number(key.split('/')[1]))){changes.delete(key);continue;}
        if(!row||row.standalone||row.plugins||it.card.plugins){changes.delete(key);skipped.push(row?.label||key);}
      }
      if(onlySuit!==undefined)for(const key of Object.keys(edits))if(!key.startsWith('coordinates.'+onlySuit+'.'))delete edits[key];
      for(const [suit,coord] of outfits){
        if(onlySuit!==undefined&&suit!==onlySuit){outfits.delete(suit);continue;}
        if(!coord.plugins&&!it.card.links?.some(r=>r.Property?.startsWith('outfit'+suit+'.')))continue;
        outfits.delete(suit);skipped.push(coord.name);
        for(const key of Object.keys(edits))if(key.startsWith('coordinates.'+suit+'.'))delete edits[key];
      }
      for(const key of makerConflicts(it.card,edits,outfits)){delete edits[key];skipped.push(key);}
      if([...it.coordinateHair?.entries()||[]].some(([suit,rows])=>(onlySuit===undefined||onlySuit===suit)&&rows.length))skipped.push('换装保留的发型配件');
      return {changes,edits,outfits,skipped};
  }
  function captureNativeCamera(width,height){
    const {current:it,lastView:v}=slot();
    if(!it.native||!it.card)throw new Error('请先打开具备原生部件的 KK / KKS 人物卡。');
    if(!v)throw new Error('舞台尺寸不可用');
    const look=it.renderSettings;
    return {width,height,camera:{pos:camera.position.toArray(),target:controls.target.toArray(),
      fov:v.fov,near:v.near,far:v.far,rootScale:v.rootScale,rootPos:v.rootPos},
      light:[...look.light],mood:look.mood,backdrop:look.backdrop};
  }
  function captureNativeSnapshot(width,height){
    const view=captureNativeCamera(width,height),it=slot().current;
    const {changes,edits,outfits,skipped}=pngEdits(it);
    const bytes=exportCard(it.card,it.values,changes,{faceValues:it.faceValues,nipStandRate:it.nipStandRate,
      makerEdits:edits,coordinateCards:outfits});
    const {bones,offsets}=poseOf(it);
    const nativeParts=it.nativeInfo.refs.filter(d=>['wear','sub','hair','acc'].includes(d.kind)&&
      !it.renderedGear.has((d.kind==='sub'?'wear/0':d.kind+'/'+d.slot))).map(({kind,slot,k,raw})=>{
      const category=kind==='sub'?'wear/0':kind+'/'+slot;
      const fields=kind==='acc'?['parentKey','addMove','color']:kind==='hair'?['baseColor','startColor','endColor']:['colorInfo'];
      return {kind,slot,key:k,visible:it.categoryVisible(category),
        material:Object.fromEntries(fields.filter(field=>Object.hasOwn(raw,field)).map(field=>[field,raw[field]]))};
    });
    return {snapshot:{
      ...view,cardBase64:toBase64(bytes),suit:it.suit,clothingState:it.clothingState,
      partVisibility:{...it.partVisibility},pose:{bones,offsets},nativeParts,
      skinColorEdited:Object.hasOwn(it.makerEdits,'body.skinMainColor'),
      softFace:it.renderSettings.softFace,
      bankNames:bankControls.enabledNames()
    },skipped};
  }
  function confirmCardExport(skipped){
    return !skipped.length||window.confirm('以下试穿项目可保存在工程包：\n'+skipped.join('、')+'\n是否导出其余可写入的 PNG 修改？');
  }
  $('saveCharacterPng').onclick=async()=>{
    const state=cardPhotoState,{it,s,parameter}=state;
    try{
      const {changes,edits,outfits,skipped}=pngEdits(it);
      for(const [field,id] of [['lastname','cardSaveLast'],['firstname','cardSaveFirst']]){
        if($(id).value!==parameter[field])edits['Parameter.'+field]=$(id).value;
      }
      if(!confirmCardExport(skipped))return;
      await state.capture;
      const coverPng=state.cover?await pngBytes(framedCover(state.cover,state)):undefined;
      const bytes=exportCard(it.card,it.values,changes,{faceValues:it.faceValues,nipStandRate:it.nipStandRate,
        makerEdits:edits,coordinateCards:outfits,coverPng,facePng:state.facePng??undefined});
      download(cardSaveName(state)+'_'+it.card.game+'.png',bytes,'image/png');
      saveStatus.textContent='人物卡 PNG 已生成';tell(s,saveStatus.textContent);
    }catch(e){saveStatus.textContent=e.message;}
  };
  $('saveCoordinatePng').onclick=async()=>{
    const state=cardPhotoState,{it,s}=state,suit=it.suit;
    try{
      const {changes,edits,outfits,skipped}=pngEdits(it,suit);
      if(it.coordinateCards?.get(suit)?.plugins||it.card.links?.some(r=>r.Property?.startsWith('outfit'+suit+'.'))){
        throw new Error('当前套装依赖插件资源，请保存角色工程。');
      }
      if(!confirmCardExport(skipped))return;
      const name=it.coordinateCards?.get(suit)?.name||cardSaveName(state)+' · '+(suitNames(it.card.game)[suit]||'穿搭 '+(suit+1));
      const coverPng=await pngBytes(framedCover(captureCardFrame(s),state));
      const bytes=exportCoordinateCard(it.card,suit,changes,{name,coverPng,makerEdits:edits,coordinateCards:outfits});
      download(name+'_服装卡.png',bytes,'image/png');saveStatus.textContent='服装卡 PNG 已生成';tell(s,saveStatus.textContent);
    }catch(e){saveStatus.textContent=e.message;}
  };
  $('saveProject').onclick=async()=>{
    leaveWalk();
    const s=slot(),it=s.current;
    try{const used=new Map();
      for(const base of it.rows){const k=slotKey(base.kind,base.slot,base.coord);
        const r=library.get(it.changes.get(k))||library.get(base.key)||base;used.set(r.key,r);}
      for(const key of it.changes.values()){const r=library.get(key);if(!r)throw new Error('缺少已试穿的衣柜条目');used.set(key,r);}
      const state=structuredClone({name:it.title,values:it.values,suit:it.suit,equipped:[...it.changes],pose:poseOf(it),preset:it.preset,...snapshot(it)});
      const effective=makerPreview(it.card,state.makerEdits,it.coordinateCards);
      const refs=it.card?effective.card.coordinates.flatMap((_,suit)=>{
        const coord=effective.coordinates.get(suit);
        return [...projectDependencies(it.card,suit),...projectDependencies(effective.card,suit,coord),
          ...(it.coordinateHair?.get(suit)||[]).map(d=>d.k)];
      }):[];
      const rows=[...used.values()],portable=await portableIndexedAssets([...refs,...rows.flatMap(r=>[r.nativeKey,...(r.subKeys||[])])]);
      const bytes=packageProject(state,it.card?.original,rows,'mistlight',refs,portable);download(it.title+'.mistpack',bytes,'application/zip');tell(s,'已保存角色工程。下次可从「+ 打开 → 打开角色工程」继续编辑。');
    }catch(e){fail(s,e);}
  };
  async function openProject(s,f){
    leaveWalk(s);
    const rev=++s.version;await ready;if(f.size>projectFileLimit)throw new Error('工程包过大');
    const {state,rows,original,links,blobs,images,packs,cards}=await unpackProject(new Uint8Array(await f.arrayBuffer()));
    if(s.version!==rev)return;
    const staged=stageBanks(packs.filter(([hash])=>!banks.has(hash)));
    const sourceId=/^new-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(state.sourceId)?state.sourceId:undefined;
    const it=original?await createFrom(original,undefined,staged.getCatalog,sourceId):emptyActor();
    try{
      if(s.version!==rev)return;
      for(const {i} of bodyFields){const val=state.values?.[i];if(Number.isFinite(val))it.values[i]=val;}
      const local=new Map([...it.rows,...rows].map(r=>[r.key,r]));
      for(const [k,key] of state.equipped||[]){const r=local.get(key);if(!r||!compatible(it,r)||!(/^hair\/[0-3]$|^wear\/\d+\/[0-8]$|^acc\/\d+\/\d{1,4}$/.test(k)))throw new Error('工程穿搭记录无效');it.changes.set(k,key);}
      const paletteImages=[...(it.paletteImages||[]),...images];
      it.suit=0;restoreState(it,state,new Map([...coordinates,...cards]));it.body(it.values);applyPose(it,state.pose);
      it.preset=state.preset||'自定义';
      await dress(it,{rowsByKey:local,modelLinks:new Map([...bindings,...links]),modelFiles:new Map([...models,...blobs]),
        images:new Map([...palettes,...paletteImages]),detached:true});
      if(s.version!==rev)return;
      const imported=staged.commit().map(([hash,pack,source])=>{
        pack.keys=bankKeys(source);bankControls.addCached(hash,pack,source);return [hash,pack];
      });
      const saved=await persist([...it.rows,...rows],links,blobs,paletteImages,imported,cards);
      if(s.version!==rev)return;
      it.repaint=draw;activate(s,it);
      tell(s,'已恢复角色、体型、穿搭和姿势。'+(saved?'':' '+bankCacheWarning+'。')+' '+startupNotes.join(' '),!saved||!!startupNotes.length);
    }finally{if(s.current!==it)dispose(it);}
  }
  fileButton('openProject','projectFile',openProject);
  $('handles').onclick=()=>{showHandles=!showHandles;refresh();};
  handles=attachHandles($('stage'),()=>({actor:slot().current,rect:viewport()}),camera,controls,draw,it=>{manual(it);refresh();});
  $('mirror').onclick=()=>{
    const it=slot().current,old=poseOf(it),bones={},offsets=old.offsets&&{};
    for(const n of Object.keys(old.bones)){
      const peer=n.startsWith('左')?'右'+n.slice(1):n.startsWith('右')?'左'+n.slice(1):n;
      const [x,y,z,w]=old.bones[peer]||old.bones[n];bones[n]=[x,-y,-z,w];
      if(offsets&&old.offsets[peer]){
        const [dx,dy,dz]=old.offsets[peer];offsets[n]=[-dx,dy,dz];
      }
    }
    applyPose(it,{version:2,bones,offsets});refresh();
  };
  $('poseSave').onclick=()=>{const it=slot().current;download((it.preset||'自定义')+'.pose.json',JSON.stringify({format:'mistlight-pose',...poseOf(it)}),'application/json');};
  fileButton('poseOpen','poseFile',async(s,f)=>{
    if(!s.current.atelier||f.size>128000)throw new Error('请选择工作室姿势 JSON');
    const obj=JSON.parse(await f.text());
    if(obj.format!=='mistlight-pose'||![1,2].includes(obj.version))throw new Error('未知姿势文件');
    applyPose(s.current,obj.version===1?obj.bones:obj);refresh();
  });
  return {captureNativeSnapshot,captureNativeCamera,syncBanks:()=>bankControls.sync(),show,openCard,openKKS,openKK,openPNG,importCoordinates,scanFolder,rememberSession,update:()=>handles?.update(),
    suspendHandles(paused){handlesSuspended=paused;handles?.set(!paused&&showHandles&&slot().current.atelier);}};
}
