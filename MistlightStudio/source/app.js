import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {MMDLoader} from 'three/addons/loaders/MMDLoader.js';
import {makeEmptySlot} from './avatar.js';
import {setupEditor} from './editor.js';
import {createBeachScene} from './beach-scene.js';
import {createPostPipeline} from './postprocess.js';
import {renderDefaults,RENDER_STYLES} from './native.js';
import {setDrawerExpanded} from './desktop.js';
import {setupPlugins} from './plugins.js';
import {canWalk,createCharacterController} from './character-controller.js';

const $=id=>document.getElementById(id);
const option=(label,value)=>new Option(label,String(value));
function button(parent,label,handler){const item=document.createElement('button');item.textContent=label;item.onclick=handler;parent.appendChild(item);return item;}
function status(s,warn=false){$('status').textContent=s;$('status').classList.toggle('warn',warn);}
function setCharacterExpanded(on){
  const toggle=$('toggleCharacter');
  $('characterCard').hidden=!on;
  toggle.setAttribute('aria-expanded',String(on));
  toggle.textContent=on?'收起卡':'展开卡';
}
const stage=$('stage'),canvas=$('stageCanvas'),guide=$('guide');
$('help').onclick=()=>guide.showModal();$('closeHelp').onclick=()=>guide.close();
const slots=[],axes=['x','y','z'];let active=0,compare=false,rotating=false,last=0;
document.addEventListener('visibilitychange',()=>{last=0;});
let renderer,cam,controls,editor,post,walk,plugins,cameraDirty=true;
let nativeCoverage={active:false},nativeChanged;
function newSlot(index){
  const scene=new T.Scene();
  const ambient=new T.HemisphereLight('#fffbf0','#d6c5ce',1.68);scene.add(ambient);
  const key=new T.DirectionalLight('#ffe4d0',2.06);key.position.set(3,6,5);
  key.castShadow=true;key.shadow.mapSize.set(2048,2048);key.shadow.bias=-.0008;key.shadow.normalBias=.022;key.shadow.radius=4.5;
  Object.assign(key.shadow.camera,{left:-1.35,right:1.35,top:2.45,bottom:-.25,near:.5,far:14});
  key.target.position.set(0,1.05,0);scene.add(key);scene.add(key.target);
  const rim=new T.DirectionalLight('#e6eaff',2);rim.position.set(-3,4,-3);scene.add(rim);
  const fill=new T.DirectionalLight('#f3edff',.5);fill.position.set(-3,2,4);scene.add(fill);
  const beach=new T.Group();scene.add(beach);
  const environment=createBeachScene(beach);
  const contactShadow=beach.children.at(-1);
  const root=new T.Group();scene.add(root);
  const s={index,scene,key,ambient,rim,fill,beach,environment,contactShadow,root,current:null,version:0,files:null,choices:[],choice:null,message:'',warn:false};
  slots.push(s); replace(s,makeEmptySlot());return s;
}
function disposeModel(item){
  if(!item)return;item.releaseNative?.();
  item.gearRevision=(item.gearRevision||0)+1;if(item.photoURL)URL.revokeObjectURL(item.photoURL);
  if(item.mixer){item.mixer.stopAllAction();item.mixer.uncacheRoot(item.object);}
  const geos=new Set(),mats=new Set(),tex=new Set(),skeletons=new Set();
  item.object.traverse(o=>{if(o.geometry)geos.add(o.geometry);if(o.skeleton)skeletons.add(o.skeleton);for(const m of [].concat(o.material||[]))mats.add(m);});
  for(const m of mats){
    for(const x of Object.values(m))if(x?.isTexture)tex.add(x);
    for(const u of Object.values(m.uniforms||{}))if(u?.value?.isTexture)tex.add(u.value);
    m.dispose();
  }
  for(const x of tex){x.dispose();if(x.image?.close)x.image.close();}
  for(const g of geos)g.dispose();for(const s of skeletons)s.dispose();
}
function replace(s,item){
  leaveWalk(s);
  if(s.current){s.root.remove(s.current.object);disposeModel(s.current);}
  s.current=item;const r=s.root;r.scale.setScalar(1);r.position.set(0,0,0);r.add(item.object);
  let hasMesh=false;item.object.traverse(o=>{if(o.isMesh)hasMesh=true;});
  if(hasMesh){
    r.updateMatrixWorld(true);
    const box=new T.Box3().setFromObject(item.object,true),size=box.getSize(new T.Vector3()),mid=box.getCenter(new T.Vector3());
    const factor=item.native?1.31:item.atelier?1.07:2.36/Math.max(size.y,size.x*.53,size.z*.48,.001);
    r.scale.setScalar(factor);
    if(!item.atelier)r.position.set(-mid.x*factor,-box.min.y*factor,-mid.z*factor);
  }
  item.offsets??=new Map();item.boneIndex=0;item.morphIndex=0;item.outfitIndex=item.initialOutfit??0;item.preset??=item.initialPose||'自然';item.clipIndex=0;
  item.poseBase??=new Map(item.bones.map(b=>[b,b.quaternion.clone()]));
  s.message=item.empty?'':item.atelier?'可直接调体型、摆姿势，或打开 KK / KKS 原始人物卡。':item.demo?'拖动角色旋转视角，也可以选一个关节试着摆姿势。':'模型已载入。';s.warn=false;
}
function settings(s=slots[active]){return s.current.renderSettings??={...renderDefaults};}
function refreshRender(){
  const s=settings(),native=!!slots[active].current.updateRender;document.documentElement.dataset.mood=s.mood;
  $('stageFrame').classList.toggle('checker',s.backdrop==='alpha');
  $('toonToggle').disabled=!native;
  $('toonToggle').setAttribute('aria-pressed',String(s.toon));
  const st=RENDER_STYLES[s.style]||RENDER_STYLES.kks;
  $('renderJump').textContent=s.toon?(st.name.split(' · ')[0]+' ▾'):'无光照 ▾';
  for(const b of $('renderStyles').children){b.disabled=!native;b.setAttribute('aria-pressed',String(b.dataset.style===(s.style||'kks')));}
  for(const b of $('lights').children)b.setAttribute('aria-pressed',String(b.dataset.mood===s.mood));
  for(const b of $('backdrops').children)b.setAttribute('aria-pressed',String(b.dataset.mode===s.backdrop));
  for(const b of $('outlineColors').children){b.disabled=!native;b.setAttribute('aria-pressed',String(b.dataset.color===s.outlineColor));}
  for(const input of $('renderFields').querySelectorAll('input')){
    const key=input.dataset.key;
    input.disabled=key==='bloom'?compare||s.backdrop==='alpha':!native;
    input.value=s[key];input.nextElementSibling.textContent=Number(input.value).toFixed(2);
  }
  for(const key of ['softFace','brows']){$(key).disabled=!native;$(key).checked=s[key];}
  $('lightDot').style.left=(s.light[0]+1)*50+'%';$('lightDot').style.top=(1-s.light[1])*50+'%';
}
function editRender(change){
  Object.assign(settings(),change);refreshRender();editor?.rememberSession(slots[active].current);
  draw(false,Object.hasOwn(change,'softFace')?'scene':'camera');
}
function home(){controls.target.set(0,1.16,0);cam.position.set(.10,1.48,4.62);controls.update();}
function updateWalkButton(){
  const button=$('walkModeBtn'),available=canWalk(slots[active].current);
  button.disabled=compare||!available;
  button.title=compare?$('walkCompareNotice').textContent:
    available?'在雾灯海湾小岛漫步，退出自动恢复原姿势与镜头':'请先打开支持关节编辑的人物卡';
  if(compare)button.setAttribute('aria-describedby','walkCompareNotice');
  else button.removeAttribute('aria-describedby');
}
function setWalking(on){
  if(on===!!walk.session)return;
  if(on){
    const s=slots[active];
    if(compare||!canWalk(s.current))return;
    editor.suspendHandles(true);
    walk.enter(s);
    const shadow=s.key.shadow.camera;
    walk.session.studio={drawerExpanded:!$('drawer').hidden,beachVisible:s.beach.visible,
      keyPos:s.key.position.clone(),keyTarget:s.key.target.position.clone(),
      intensities:[s.key,s.ambient,s.rim,s.fill].map(light=>light.intensity),
      bounds:{left:shadow.left,right:shadow.right,top:shadow.top,bottom:shadow.bottom,near:shadow.near,far:shadow.far}};
    s.beach.visible=false;
    Object.assign(shadow,{left:-18,right:18,top:18,bottom:-18,near:.45,far:64});
    shadow.updateProjectionMatrix();
    setDrawerExpanded(false);
  }else{
    const {slot:s,studio}=walk.session,shadow=s.key.shadow.camera;
    walk.exit();
    s.beach.visible=studio.beachVisible;s.key.position.copy(studio.keyPos);s.key.target.position.copy(studio.keyTarget);
    for(const [i,light] of [s.key,s.ambient,s.rim,s.fill].entries())light.intensity=studio.intensities[i];
    Object.assign(shadow,studio.bounds);shadow.updateProjectionMatrix();
    setDrawerExpanded(studio.drawerExpanded);editor.suspendHandles(false);
  }
  $('stageFrame').classList.toggle('walking',on);
  $('walkHud').hidden=!on;$('walkModeBtn').setAttribute('aria-pressed',String(on));
  for(const id of ['poseJump','renderJump','originalBtn','alignBtn'])$(id).disabled=on;
  plugins.setSuspended(on);
  draw(false,false);
}
function leaveWalk(slot){
  if(walk?.session&&(!slot||walk.session.slot===slot))setWalking(false);
}
const walkLight=new T.Vector3(),shadowRight=new T.Vector3(),shadowUp=new T.Vector3();
function renderWalk(width,height,p,capture){
  const {slot:s,node,map,it}=walk.session,state=settings(s);
  cam.aspect=width/height;cam.fov=Number($('fov').value);cam.updateProjectionMatrix();
  const [x,y]=state.light;
  walkLight.set(x,Math.max(.41,(y+1)*.47),.68-.35*Math.abs(x)).normalize();
  const shadow=s.key.shadow,at=s.key.target.position;
  at.set(node.position.x-2.5,1,node.position.z+3);
  shadowRight.set(walkLight.z,0,-walkLight.x).normalize();
  shadowUp.crossVectors(walkLight,shadowRight);
  for(const [axis,texel] of [[shadowRight,(shadow.camera.right-shadow.camera.left)/shadow.mapSize.x],
    [shadowUp,(shadow.camera.top-shadow.camera.bottom)/shadow.mapSize.y]]){
    const position=at.dot(axis);
    at.addScaledVector(axis,Math.round(position/texel)*texel-position);
  }
  s.key.position.copy(at).addScaledVector(walkLight,32);
  const warm=state.mood==='warm',night=state.mood==='night';
  s.key.color.set(warm?'#ffd0a5':night?'#a6c3ff':'#fff3db');
  s.key.intensity=night?.78:warm?2.3:2.65;s.ambient.intensity=night?.66:1.3;
  s.rim.intensity=night?.23:.46;s.fill.intensity=night?.19:.29;
  map.update(last*.001,walkLight,state.mood);
  it.updateRender?.(cam,walkLight,width*p,height*p);
  renderer.setViewport(0,0,width,height);renderer.setScissorTest(false);
  renderer.setClearAlpha(capture?0:1);
  renderer.toneMapping=T.ACESFilmicToneMapping;
  const visible=map.root.visible;
  if(capture)map.root.visible=false;
  try{renderer.render(s.scene,cam);}
  finally{map.root.visible=visible;}
  if(!capture)walk.paint();
}
function renderSlot(s,lens,x,width,height,backdrop,split=false,cut=0){
  const p=renderer.getPixelRatio(),state=settings(s);
  const light=new T.Vector3(state.light[0],Math.max(.08,(state.light[1]+1)*.47),.68-.35*Math.abs(state.light[0])).normalize();
  s.key.position.set(0,1.05,0).addScaledVector(light,6);
  s.key.color.set(state.mood==='warm'?'#ffd9ac':state.mood==='night'?'#c1daff':'#fff0de');
  s.environment.update(last*.001,light,state.mood,backdrop);
  renderer.setViewport(x,0,width,height);
  s.current.updateRender?.(lens,light,width*p,height*p);
  renderer.toneMapping=s.current.native?T.NoToneMapping:T.ACESFilmicToneMapping;
  const render=(left,span)=>{
    renderer.setScissor(left,0,span,height);
    post(s.scene,lens,{width,height,split:split||cut>0,transparent:backdrop==='alpha',strength:state.bloom});
  };
  if(cut>0){
    const visible=s.root.visible,shadowVisible=s.contactShadow.visible;
    s.root.visible=s.contactShadow.visible=false;
    try{render(x,cut);}
    finally{s.root.visible=visible;s.contactShadow.visible=shadowVisible;}
  }
  if(cut<width)render(x+cut,width-cut);
}
function draw(capture=false,changed='scene',useOverlay=!capture){
  const w=canvas.clientWidth,h=canvas.clientHeight;if(w<2||h<2)return;
  const p=renderer.getPixelRatio();
  if(canvas.width!==Math.floor(w*p)||canvas.height!==Math.floor(h*p))renderer.setSize(w,h,false);
  if(walk.session){renderWalk(w,h,p,capture);return;}
  const count=compare?2:1;
  cam.updateMatrixWorld(true);
  for(let i=0;i<count;i++){
    const x=Math.floor(w*i/count),width=Math.floor(w*(i+1)/count)-x,s=slots[i],state=settings(s);
    const backdrop=capture?'alpha':state.backdrop;
    cam.aspect=width/h;cam.fov=Number($('fov').value);
    if(compare&&cam.aspect<.67)cam.fov=T.MathUtils.radToDeg(2*Math.atan(Math.tan(T.MathUtils.degToRad(cam.fov/2))*.67/cam.aspect));
    cam.updateProjectionMatrix();
    s.lastView={x,width,height:h,fullW:w,fullH:h,fov:cam.fov,near:cam.near,far:cam.far,
      rootScale:s.root.scale.x,rootPos:s.root.position.toArray()};
    const {active:covered,slot,cutFrac,beachAlpha}=nativeCoverage;
    const cut=useOverlay&&covered&&beachAlpha&&backdrop==='beach'&&slot===i
      ?cutFrac>=.999?width:Math.round(width*cutFrac):0;
    renderer.setScissorTest(compare||cut>0);
    renderSlot(s,cam,x,width,h,backdrop,compare,cut);
  }
  if(!capture){
    editor?.update();
    if(changed)nativeChanged?.(changed);
  }
}
function captureCardFrame(s,closeup=false){
  const output=document.createElement('canvas');output.width=closeup?240:252;output.height=closeup?320:352;
  const ink=output.getContext('2d'),aspect=output.width/output.height;
  if(closeup){
    const w=canvas.clientWidth,h=canvas.clientHeight,head=s.current.joints['头'];
    const at=head.localToWorld(new T.Vector3(0,.085,.02));
    const lens=new T.PerspectiveCamera(32,aspect,.08,180);
    const facing=new T.Vector3(.06,.04,1).applyQuaternion(head.getWorldQuaternion(new T.Quaternion()));
    lens.position.copy(at).addScaledVector(facing,.56*head.getWorldScale(new T.Vector3()).y);
    lens.lookAt(at);lens.updateMatrixWorld(true);
    try{
      renderer.setSize(output.width,output.height,false);renderer.setScissorTest(false);
      renderSlot(s,lens,0,output.width,output.height,settings(s).backdrop);
      ink.drawImage(canvas,0,0,output.width,output.height);
    }finally{renderer.setSize(w,h,false);draw(false,false);}
  }else{
    draw(false,false,false);
    const count=compare?2:1,width=canvas.width/count,height=canvas.height;
    const cropHeight=Math.min(height,width/aspect),cropWidth=cropHeight*aspect;
    ink.drawImage(canvas,width*s.index+(width-cropWidth)/2,(height-cropHeight)/2,cropWidth,cropHeight,0,0,output.width,output.height);
    if(nativeCoverage.active)draw(false,false);
  }
  return output;
}
function frame(time){
  requestAnimationFrame(frame);const elapsed=last?(time-last)/1000:0;last=time;
  if(walk.session){walk.update(elapsed);draw(false,false);return;}
  const dt=Math.min(.08,elapsed);
  const moving=controls.update(dt);
  let playing=false;
  for(const s of slots)if(s.current?.playing){s.current.mixer.update(dt);playing=true;}
  if(playing||moving||cameraDirty||slots.slice(0,compare?2:1).some(s=>settings(s).backdrop==='beach')){
    draw(false,playing?'scene':(moving||cameraDirty)&&'camera');cameraDirty=false;
  }
}
function applyBone(item,b,values){
  item.offsets.set(b,values);
  const e=new T.Euler(...axes.map((_,i)=>T.MathUtils.degToRad(values[i])),'XYZ');
  b.quaternion.copy(item.poseBase.get(b)).multiply(new T.Quaternion().setFromEuler(e));
  item.updateSkirt?.();
  item.preset='自定义';
  for(const preset of $('presets').children)preset.setAttribute('aria-pressed',String(preset.textContent===item.preset));
  draw();
}
function showAxes(){
  const item=slots[active].current,b=item.bones[item.boneIndex],v=item.offsets.get(b)||[0,0,0];
  axes.forEach((k,i)=>{$('axis'+k).value=v[i];$('axis'+k).disabled=!b||!!item.playing;$('out'+k).textContent=v[i]+'°';});
}
function refresh(){
  const s=slots[active],it=s.current;refreshRender();
  updateWalkButton();
  $('slotNav').hidden=!compare;
  for(const [i,name] of ['A','B'].entries()){
    const button=$('slot'+name);
    button.setAttribute('aria-pressed',String(active===i));
    button.textContent=active===i?'正在编辑 '+name:'切换到 '+name;
  }
  $('tagB').hidden=!compare;stage.classList.toggle('split',compare);
  stage.dataset.slot=String(active);
  $('compare').setAttribute('aria-pressed',String(compare));$('modelName').textContent=it.title;
  $('tagA').textContent='A / '+slots[0].current.title;$('tagB').textContent='B / '+slots[1].current.title;
  $('modelFiles').hidden=s.choices.length<2;
  $('modelChoice').replaceChildren(...s.choices.map((f,i)=>option(f.webkitRelativePath||f.name,i)));
  if(s.choice)$('modelChoice').value=s.choices.indexOf(s.choice);
  const outfits=$('demoOutfits');outfits.closest('.section').hidden=!it.demo;outfits.replaceChildren();
  if(it.demo){it.outfits.forEach((name,i)=>{const b=button(outfits,name,()=>{it.outfit(i);it.outfitIndex=i;refresh();});b.setAttribute('aria-pressed',String(it.outfitIndex===i));});}
  $('partDetails').hidden=!it.parts?.length;$('parts').replaceChildren();
  for(const part of it.parts||[]){const l=document.createElement('label'),c=document.createElement('input');c.type='checkbox';c.checked=part.obj.visible;c.onchange=()=>{part.obj.visible=c.checked;draw();};l.append(c,document.createTextNode(part.name));$('parts').appendChild(l);}
  $('morphs').hidden=!it.morphs?.length;
  $('morphChoice').replaceChildren(...(it.morphs||[]).map((m,i)=>option(m.name,i)));
  $('morphChoice').value=it.morphIndex;showMorph();
  $('motionControls').hidden=!it.clips?.length && it.format!=='PMX';
  $('vmdButton').hidden=it.format!=='PMX';
  $('clipRow').hidden=!it.clips?.length;
  $('clip').replaceChildren(...(it.clips||[]).map((c,i)=>option(c.name||'动作 '+(i+1),i)));
  $('clip').value=it.clipIndex;
  $('playClip').textContent=it.playing?'停止动作':'播放动作';
  $('playClip').setAttribute('aria-pressed',String(!!it.playing));$('morphAmt').disabled=!!it.playing;
  $('presets').replaceChildren();if(it.demo){for(const name of ['自然','挥手','歪头']){
    const b=button($('presets'),name,()=>{it.setPose(name);it.preset=name;it.offsets.clear();it.poseBase=new Map(it.bones.map(b=>[b,b.quaternion.clone()]));refresh();});b.setAttribute('aria-pressed',String(it.preset===name));}}
  filterBones(it);
  $('boneCount').textContent=it.bones.length+' 个';
  $('resetPose').disabled=!it.bones.length;showAxes();editor?.show(it);status(s.message,s.warn);draw();
}
function filterBones(it){
  const q=$('boneSearch').value.trim().toLowerCase(),list=$('bone');
  const options=it.bones.map((b,i)=>option(b.name||'关节 '+(i+1),i)).filter(o=>!q||o.text.toLowerCase().includes(q));
  list.replaceChildren(...(options.length?options:[option(it.bones.length?'无匹配关节':'模型没有可编辑骨骼',-1)]));
  list.disabled=!options.length;
  if(!options.some(o=>Number(o.value)===it.boneIndex))it.boneIndex=options.length?Number(options[0].value):-1;
  list.value=it.boneIndex;showAxes();
}
function showMorph(){
  const it=slots[active].current,m=it.morphs?.[it.morphIndex];if(!m)return;
  const val=Math.round(100*m.targets[0][0].morphTargetInfluences[m.targets[0][1]]);$('morphAmt').value=val;$('morphVal').textContent=val+'%';
}
function inspect(object,title,format,clips){
  const bones=[],seen=new Set(),parts=[],materials=new Set(),morphs=new Map();
  object.traverse(o=>{
    if(o.isBone&&!seen.has(o)){seen.add(o);bones.push(o);}
    if(!o.isMesh)return;
    if(format==='PMX'){for(const m of [].concat(o.material||[])){if(materials.has(m))continue;materials.add(m);parts.push({obj:m,name:m.name||'材质 '+(parts.length+1)});}}
    else parts.push({obj:o,name:o.name||'部件 '+(parts.length+1)});
    for(const [name,index] of Object.entries(o.morphTargetDictionary||{})){if(!morphs.has(name))morphs.set(name,[]);morphs.get(name).push([o,index]);}
  });
  const box=new T.Box3().setFromObject(object,true);
  if(box.isEmpty()||!Number.isFinite(box.min.x+box.min.y+box.min.z+box.max.x+box.max.y+box.max.z))throw new Error('模型没有可显示的几何体');
  return {object,bones,parts,format,clips,mixer:clips.length||format==='PMX'?new T.AnimationMixer(object):null,morphs:[...morphs].map(([name,targets])=>({name,targets})),rest:new Map(bones.map(b=>[b,b.quaternion.clone()])),title};
}
function normalize(path){
  let raw=path;try{raw=decodeURIComponent(path);}catch{}
  const parts=[];for(const part of raw.replaceAll('\\','/').split('/')){if(part==='..')parts.pop();else if(part&&part!=='.')parts.push(part);}
  return parts.join('/').toLowerCase();
}
const pixel='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==';
async function readModel(file,files){
  const manager=new T.LoadingManager(), urls=new Map(), paths=new Map(), names=new Map(), missing=new Set();
  for(const f of files){paths.set(normalize(f.webkitRelativePath||f.name),f);const k=normalize(f.name);names.set(k,names.has(k)?null:f);}
  const path=normalize(file.webkitRelativePath||file.name),dir=path.includes('/')?path.slice(0,path.lastIndexOf('/')+1):'';
  const localBlob=u=>[...urls.values()].includes(u);
  manager.setURLModifier(raw=>{
    if(raw.startsWith('data:')||raw.startsWith('blob:'))return raw;
    const k=normalize(raw),f=paths.get(k)||paths.get(normalize(dir+raw))||names.get(k.split('/').pop());
    if(!f){missing.add(k);return pixel;}
    if(!urls.has(f))urls.set(f,URL.createObjectURL(f));return urls.get(f);
  });
  manager.onError=url=>{const f=[...urls].find(([,u])=>u===url)?.[0];if(f)missing.add(f.name);else if(!localBlob(url))missing.add('无法解码的贴图');};
  let resolveDone;const done=new Promise(r=>{resolveDone=r;});manager.onLoad=resolveDone;manager.itemStart('local-import');
  let object,format,clips=[];
  try{
    const buffer=await file.arrayBuffer();
    if(/\.(pmx|pmd)$/i.test(file.name)){
      format='PMX';
      const pmd=/\.pmd$/i.test(file.name),header=new DataView(buffer);
      if(pmd){
        if(buffer.byteLength<7||header.getUint16(0)!==0x506d||header.getUint8(2)!==0x64)throw new Error('文件不是有效的 PMD 模型');
      }else{
        if(buffer.byteLength<17||header.getUint32(0)!==0x504d5820)throw new Error('文件不是有效的 PMX 模型');
        if(Math.abs(header.getFloat32(4,true)-2)>0.0001)throw new Error('请使用 PMX 2.0 导出，或转成 GLB');
      }
      const loader=new MMDLoader(manager),parser=loader._getParser(),data=pmd?parser.parsePmd(buffer,true):parser.parsePmx(buffer,true);
      object=loader.meshBuilder.build(data,dir,undefined,()=>{});
      // An empty attribute array enables the GPU morph shader without a target count.
      for(const [key,targets] of Object.entries(object.geometry.morphAttributes)){
        if(!targets.length)delete object.geometry.morphAttributes[key];
      }
      object.morphTargetDictionary??={};
      // MMD's camera looks from +Z. The parser converts from MMD left-handed space.
    }else{
      format=/\.gltf$/i.test(file.name)?'GLTF':'GLB';const gltf=await new GLTFLoader(manager).parseAsync(buffer,'');object=gltf.scene;clips=gltf.animations;
    }
    const item=inspect(object,file.name,format,clips);
    manager.itemEnd('local-import');await done;
    return {item,missing:[...missing]};
  }catch(e){manager.itemEnd('local-import');await done;if(object)disposeModel({object});throw e;}
  finally{for(const u of urls.values())URL.revokeObjectURL(u);}
}
async function loadFile(s,file,files,choices){
  if(!file)return;leaveWalk(s);s.files=files;s.choices=choices;s.choice=file;const version=++s.version;s.message='正在读取 '+file.name+'…';s.warn=false;if(s.index===active)status(s.message);
  try{
    const {item,missing}=await readModel(file,files);
    if(version!==s.version){disposeModel(item);return;}
    replace(s,item);s.files=files;s.choices=choices;s.choice=file;
    s.warn=!!missing.length;
    s.message=missing.length?'已载入，缺失或无法读取的贴图：'+missing.slice(0,3).join('、')+(missing.length>3?' 等 '+missing.length+' 项':''):'已载入 '+file.name+' · '+item.bones.length+' 个关节 · '+item.parts.length+' 个可切换部件';
  }catch(e){if(version!==s.version)return;s.message='打开失败：'+(e.message||String(e));s.warn=true;}
  refresh();
}
function choose(files,index){
  const s=slots[index],all=Array.from(files);if(!all.length)return;
  const choices=all.filter(f=>/\.(glb|gltf|pmx|pmd)$/i.test(f.name)).sort((a,b)=>(a.webkitRelativePath||a.name).localeCompare(b.webkitRelativePath||b.name));
  if(choices.length){loadFile(s,choices[0],all,choices);return;}
  if(all.length===1&&/\.png$/i.test(all[0].name)&&editor){editor.openPNG(s,all[0]).catch(e=>{s.message=e.message;s.warn=true;refresh();});return;}
  if(editor)editor.scanFolder(s,all).catch(e=>status(e.message,true));
}
function init(){
  renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true,stencil:true,preserveDrawingBuffer:true});
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));renderer.setScissorTest(true);
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1;post=createPostPipeline(renderer);
  cam=new T.PerspectiveCamera(35,1,.08,180);controls=new OrbitControls(cam,canvas);
  controls.enableDamping=true;controls.minDistance=.65;controls.maxDistance=12;controls.maxPolarAngle=Math.PI*.9;
  controls.autoRotateSpeed=.85;home();newSlot(0);newSlot(1);
  walk=createCharacterController(canvas,cam,controls);
  $('walkModeBtn').onclick=()=>setWalking(!walk.session);
  $('walkReset').onclick=()=>walk.reset();
  $('walkExit').onclick=()=>{leaveWalk();$('walkModeBtn').focus();};
  for(const k of axes){
    const l=document.createElement('label');l.className='range';const t=document.createElement('span');t.textContent=k.toUpperCase();
    const input=document.createElement('input');input.id='axis'+k;input.type='range';input.min=-180;input.max=180;input.step=1;input.setAttribute('aria-label',k.toUpperCase()+' 轴角度');
    const out=document.createElement('output');out.id='out'+k;l.append(t,input,out);$('axes').appendChild(l);
    input.oninput=()=>{const it=slots[active].current,b=it.bones[it.boneIndex];if(!b||input.disabled)return;const vals=axes.map(a=>Number($('axis'+a).value));applyBone(it,b,vals);showAxes();};
  }
  const entries=[['shadow','阴影阈值',0,1],['warmth','阴影暖度',0,1],['gloss','发丝光环',0,1],
    ['rim','边缘光',0,1],['outline','描边宽度',0,4],['bloom','Bloom',0,1]];
  for(const [key,label,min,max] of entries){
    const row=document.createElement('label'),title=document.createElement('span'),input=document.createElement('input'),out=document.createElement('output');
    row.className='range';title.textContent=label;input.type='range';input.min=min;input.max=max;input.step=.01;input.dataset.key=key;
    input.oninput=()=>editRender({[key]:Number(input.value)});
    row.append(title,input,out);$('renderFields').append(row);
  }
  for(const [style,info] of Object.entries(RENDER_STYLES)){
    const b=button($('renderStyles'),info.name,()=>editRender({style,bloom:info.bloom}));b.dataset.style=style;
  }
  for(const [mood,label] of [['sky','蓝天'],['warm','晚霞'],['night','星夜']]){
    const b=button($('lights'),label,()=>editRender({mood}));b.dataset.mood=mood;
  }
  for(const [color,label] of [[renderDefaults.outlineColor,'默认'],['#271e35','深紫'],['#282a31','石墨'],['#573641','暖棕'],['#1f4149','蓝绿']]){
    const b=button($('outlineColors'),'',()=>editRender({outlineColor:color}));b.className='swatch';b.dataset.color=color;
    b.style.setProperty('--sw',color);b.setAttribute('aria-label',label);b.title=label;
  }
  for(const key of ['softFace','brows'])$(key).onchange=()=>editRender({[key]:$(key).checked});
  $('toonToggle').onclick=()=>editRender({toon:!settings().toon});
  for(const b of $('backdrops').children)b.onclick=()=>editRender({backdrop:b.dataset.mode});
  const pad=$('lightPad'),light=(x,y)=>editRender({light:[T.MathUtils.clamp(x,-1,1),T.MathUtils.clamp(y,-1,1)]});
  function point(e){const r=pad.getBoundingClientRect();light(2*(e.clientX-r.left)/r.width-1,1-2*(e.clientY-r.top)/r.height);}
  pad.onpointerdown=e=>{pad.setPointerCapture(e.pointerId);point(e);};pad.onpointermove=e=>{if(pad.hasPointerCapture(e.pointerId))point(e);};
  pad.onkeydown=e=>{
    const offset={ArrowUp:[0,.08],ArrowDown:[0,-.08],ArrowLeft:[-.08,0],ArrowRight:[.08,0]}[e.key];
    if(offset){e.preventDefault();light(settings().light[0]+offset[0],settings().light[1]+offset[1]);}
  };
  $('fov').oninput=()=>{$('fovValue').textContent=$('fov').value+'°';draw(false,'camera');};
  $('toggleCharacter').onclick=()=>setCharacterExpanded($('characterCard').hidden);
  $('quickSave').onclick=()=>$('saveProject').click();
  document.addEventListener('click',e=>{
    if(e.target.closest('label,input[type="checkbox"]'))return;
    for(const menu of document.querySelectorAll('details.pop[open]'))if(!menu.contains(e.target)||e.target.closest('button'))menu.open=false;
  });
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||e.defaultPrevented)return;
    if(e.repeat){e.preventDefault();return;}
    const dialog=document.activeElement?.closest('dialog[open]')||[...document.querySelectorAll('dialog[open]')].at(-1);
    if(dialog){
      if(dialog.requestClose){e.preventDefault();dialog.requestClose();}
      return;
    }
    const menus=[...document.querySelectorAll('details.pop[open]')];
    if(!menus.length){
      if(walk.session){e.preventDefault();leaveWalk();$('walkModeBtn').focus();}
      return;
    }
    const focused=menus.find(menu=>menu.contains(document.activeElement))||menus.at(-1);
    focused.open=false;
    e.preventDefault();focused.querySelector('summary').focus();
  });
  $('compare').onclick=()=>{
    leaveWalk();
    compare=!compare;
    if(compare){
      if(window.innerWidth<=880)setDrawerExpanded(false);
      const second=slots[1];
      if(second.current.empty&&second.version===0)editor.openKK(second).catch(console.error);
    }else active=0;
    refresh();
  };
  $('slotA').onclick=()=>{active=0;refresh();};$('slotB').onclick=()=>{active=1;refresh();};
  $('boneSearch').oninput=()=>filterBones(slots[active].current);
  $('bone').onchange=()=>{slots[active].current.boneIndex=Number($('bone').value);showAxes();};
  $('morphChoice').onchange=()=>{slots[active].current.morphIndex=Number($('morphChoice').value);showMorph();};
  $('morphAmt').oninput=()=>{const it=slots[active].current,m=it.morphs[it.morphIndex];for(const [o,i] of m.targets)o.morphTargetInfluences[i]=Number($('morphAmt').value)/100;showMorph();draw();};
  $('clip').onchange=()=>{const it=slots[active].current;it.mixer.stopAllAction();it.playing=false;it.clipIndex=Number($('clip').value);refresh();};
  $('playClip').onclick=()=>{const it=slots[active].current;if(!it.clips?.length)return;if(it.playing){it.mixer.stopAllAction();it.playing=false;}else{it.mixer.clipAction(it.clips[it.clipIndex]).reset().play();it.playing=true;}refresh();};
  let vmdTarget=null;
  $('vmdButton').onclick=()=>{vmdTarget=slots[active];$('vmd').value='';$('vmd').click();};
  $('vmd').onchange=async()=>{const s=vmdTarget,file=$('vmd').files[0],it=s?.current;if(!file||it?.format!=='PMX')return;
    try{const bytes=await file.arrayBuffer();if(s.current!==it)return;
      const loader=new MMDLoader(), data=loader._getParser().parseVmd(bytes,true), clip=loader.animationBuilder.build(data,it.object);
      if(!clip.tracks.length)throw new Error('此 VMD 的骨骼或表情名与角色不匹配');
      it.mixer.stopAllAction();it.playing=false;clip.name=file.name;it.clipIndex=it.clips.push(clip)-1;s.message='动作已载入，点「播放动作」预览。';s.warn=false;
    }catch(e){s.message='动作未载入：'+(e.message||String(e));s.warn=true;}refresh();};
  $('resetPose').onclick=()=>{const it=slots[active].current;if(it.playing){it.mixer.stopAllAction();it.playing=false;}for(const [b,q] of it.rest)b.quaternion.copy(q);if(it.setPoseOffsets)it.setPoseOffsets(null);else it.ground?.();it.poseId=null;it.preset='自然';it.offsets.clear();it.poseBase=new Map(it.bones.map(b=>[b,b.quaternion.clone()]));refresh();};
  $('turn').onclick=()=>{rotating=!rotating;controls.autoRotate=rotating;$('turn').setAttribute('aria-pressed',String(rotating));};
  function fixedCamera(view){
    rotating=false;controls.autoRotate=false;$('turn').setAttribute('aria-pressed','false');home();
    if(view==='side')cam.position.set(4.62,1.48,0);if(view==='back')cam.position.set(0,1.48,-4.62);
    controls.update();draw(false,'camera');
  }
  $('homeCam').onclick=()=>fixedCamera('front');$('sideCam').onclick=()=>fixedCamera('side');$('backCam').onclick=()=>fixedCamera('back');
  let target=0;
  for(const [id,input] of [['importModel','glb'],['importDir','folder']]){
    $(id).onclick=()=>{target=active;$(input).value='';$(input).click();};$(input).onchange=()=>choose($(input).files,target);
  }
  $('modelChoice').onchange=()=>{const s=slots[active];loadFile(s,s.choices[Number($('modelChoice').value)],s.files,s.choices);};
  stage.ondragover=e=>{e.preventDefault();};stage.ondrop=e=>{e.preventDefault();choose(e.dataTransfer.files,active);};
  $('shot').onclick=()=>{
    const p=renderer.getPixelRatio();renderer.setPixelRatio(2);
    try{
      draw(true);canvas.toBlob(blob=>{
        if(!blob){status('未能生成画面',true);return;}
        const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;
        a.download='雾灯-'+(compare?'角色对照':slots[active].current.title)+'-透明.png';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
      },'image/png');
    }finally{renderer.setPixelRatio(p);draw(false,false);}
  };
  $('shotQuick').onclick=()=>$('shot').click();
  editor=setupEditor({slot:()=>slots[active],slots,comparing:()=>compare,captureCardFrame,replace,refresh,draw,camera:cam,controls,dispose:disposeModel,setCharacterExpanded,leaveWalk,
    viewport:()=>{const r=stage.getBoundingClientRect(),w=r.width/(compare?2:1);return {x:r.x+w*active,y:r.y,width:w,height:r.height};}});
  plugins=setupPlugins({capture:editor.captureNativeSnapshot,captureCamera:editor.captureNativeCamera,onConnect:editor.syncBanks,
    viewport:()=>({...slots[active].lastView,slot:active}),
    watch:handler=>{nativeChanged=handler;},
    setCoverage:coverage=>{
      const keys=Object.keys(coverage);
      if(keys.length===Object.keys(nativeCoverage).length&&keys.every(key=>coverage[key]===nativeCoverage[key]))return;
      nativeCoverage=coverage;draw(false,false);
    }});
  controls.addEventListener('change',()=>{cameraDirty=true;});new ResizeObserver(()=>draw(false,'camera')).observe(canvas);refresh();requestAnimationFrame(frame);
  editor.openKKS(slots[0]).catch(console.error);
}
try{init();}catch(e){console.error(e);$('webglerr').hidden=false;status('3D 预览未启动：'+e.message,true);}
