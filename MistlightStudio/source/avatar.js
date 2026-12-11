import * as T from 'three';
import {bodyFields} from './cards.js';
const V=(x,y,z)=>new T.Vector3(x,y,z);
const material=color=>new T.MeshStandardMaterial({color,roughness:.83,side:T.DoubleSide});
function shade(arr,fallback){return Array.isArray(arr)&&arr.length>=3?new T.Color().setRGB(...arr.slice(0,3).map(x=>T.MathUtils.clamp(x,0,1)),T.SRGBColorSpace):new T.Color(fallback);}
function group(parent,x=0,y=0,z=0){const g=new T.Group();parent.add(g);g.position.set(x,y,z);return g;}
function shape(p,mat,geo,x,y,z){const o=new T.Mesh(geo,mat);o.castShadow=true;p.add(o);o.position.set(x,y,z);return o;}
function oval(p,m,x,y,z,a,b,c){const o=shape(p,m,new T.SphereGeometry(1,24,20),x,y,z);o.scale.set(a,b,c);return o;}
function surface(p,m,rings){
  const a=[],idx=[],n=48;
  for(const [i,[y,w,d,fold=0]] of rings.entries())for(let j=0;j<n;j++){
    const t=j*Math.PI*2/n,r=1+fold*Math.cos(12*t);a.push(w*r*Math.sin(t),y,d*r*Math.cos(t));
    if(i<rings.length-1){const k=i*n+j,l=i*n+(j+1)%n;idx.push(k,l,k+n,l,l+n,k+n);}
  }
  const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(a,3));g.setIndex(idx);g.computeVertexNormals();return shape(p,m,g,0,0,0);
}
function line(p,m,pts,w){const curve=new T.CatmullRomCurve3(pts.map(a=>V(...a)));return shape(p,m,new T.TubeGeometry(curve,16,w,7,false),0,0,0);}
export function makeEmptySlot(){
  return {object:new T.Group(),bones:[],rest:new Map(),clips:[],empty:true,title:'空槽位'};
}

export function makeNativeRig(card,anchors){
  const object=new T.Group(),figure=group(object),bones=[],joints={},rest=new Map();
  for(const [name,position] of Object.entries(anchors)){
    const part=name.slice(1);
    const parent={'胸':'腰','头':'胸','肩':'胸','肘':name[0]+'肩','腕':name[0]+'肘',
      '髋':'腰','膝':name[0]+'髋','踝':name[0]+'膝'}[part||name];
    const joint=group(joints[parent]||figure);
    joint.name=name;joint.position.copy(position);
    if(parent)joint.position.sub(anchors[parent]);
    bones.push(joint);joints[name]=joint;
  }
  return {object,figure,bones,joints,rest,atelier:true,demo:false,format:'atelier',clips:[],title:card.name};
}

export const poseNames=['自然','挥手','歪头','坐姿 · 双手后撑','坐姿 · 单膝托腮','坐姿 · 斜伸双腿','站姿 · 回望','蹲姿','站姿 · 叉腰','站姿 · 侧步','站姿 · 双手相握'];
const PRESETS={
  '站姿 · 叉腰':{'左肩':[7,0,23],'右肩':[7,0,-23],'左肘':[-28,4,-52],'右肘':[-28,-4,52],'胸':[0,-7,-4]},
  '站姿 · 侧步':{'左髋':[-10,0,17],'左膝':[13,0,0],'右髋':[4,0,-5],'胸':[0,6,-6],'头':[2,-9,4]},
  '站姿 · 双手相握':{'左肩':[20,0,-17],'右肩':[20,0,17],'左肘':[-22,0,-23],'右肘':[-22,0,23],'头':[5,0,-6]},
  '自然':{},'挥手':{'右肩':[0,0,-123],'右肘':[-20,0,-23],'头':[0,8,-6]},'歪头':{'头':[1,-12,15],'左肩':[0,0,12]},
  '坐姿 · 双手后撑':{'左髋':[-82,0,10],'右髋':[-82,0,-10],'左膝':[60,0,0],'右膝':[60,0,0],'胸':[-13,0,0],'左肩':[28,0,19],'右肩':[28,0,-19],'头':[8,0,0]},
  '坐姿 · 单膝托腮':{'左髋':[-111,0,8],'左膝':[122,0,0],'右髋':[-66,13,-32],'右膝':[93,0,0],'左肩':[-35,0,6],'左肘':[-104,0,2],'胸':[13,0,-5],'头':[12,0,12]},
  '坐姿 · 斜伸双腿':{'左髋':[-76,-17,10],'右髋':[-73,-13,-3],'左膝':[17,0,0],'右膝':[9,0,0],'胸':[-8,-8,-3],'左肩':[-4,0,40],'左肘':[-32,0,-85],'右肩':[-4,0,-38],'右肘':[-32,0,80]},
  '站姿 · 回望':{'腰':[0,14,0],'胸':[0,25,-4],'头':[2,36,5],'右髋':[-8,0,-4],'右膝':[15,0,0]},
  '蹲姿':{'左髋':[-90,-5,10],'右髋':[-90,5,-10],'左膝':[127,0,0],'右膝':[127,0,0],'左踝':[-35,0,0],'右踝':[-35,0,0],'胸':[24,0,0],'左肩':[-43,0,10],'右肩':[-43,0,-10],'左肘':[-31,0,0],'右肘':[-31,0,0]}
};
export function makeAtelier(card){
  const root=new T.Group(),figure=group(root),bones=[],joints={},rest=new Map(),mounts={},hair=[],partsBySlot={};
  function joint(parent,name,x,y,z){const g=group(parent,x,y,z);g.name=name;joints[name]=g;bones.push(g);return g;}
  const skin=material(shade(card?.body.skinMainColor,'#ffddc9')),hairMat=material('#59617a'),topMat=material('#497376'),bottomMat=material('#414a64');
  const trim=material('#eee2c6'),shoe=material('#554857'),ink=material('#393449'),socks=material('#58526a'),scarf=material('#be8175');
  const hips=joint(figure,'腰',0,1.04,0),chest=joint(hips,'胸',0,.31,0);
  const waist=group(hips),chestShell=group(chest),head=joint(chest,'头',0,.54,0);
  // Independent, fully clothed fitting mannequin. Its meshes are original studio assets.
  surface(waist,topMat,[[-.13,.237,.159],[.02,.213,.145],[.19,.161,.126],[.29,.175,.133],[.38,.202,.145]]);
  const skirt=surface(waist,bottomMat,[[-.34,.334,.231,.045],[-.30,.324,.225,.04],[.09,.211,.151,.018],[.14,.197,.142]]);
  surface(waist,trim,[[-.344,.335,.232,.045],[-.326,.333,.231,.043]]);
  surface(chestShell,topMat,[[-.09,.173,.131],[.10,.211,.151],[.19,.242,.159],[.25,.24,.14],[.30,.124,.101]]);
  oval(chest,skin,0,.37,0,.082,.137,.081);
  const lining=material('#e8ddcb');
  surface(chest,lining,[[-.14,.149,.110],[.01,.161,.116],[.15,.183,.126],[.22,.202,.123],[.29,.106,.081]]);
  surface(hips,lining,[[-.04,.165,.124],[.06,.172,.125],[.18,.146,.113],[.23,.148,.113]]);

  for(const s of [-1,1]){const c=oval(chestShell,trim,s*.072,.248,.103,.083,.026,.038);c.rotation.z=s*.58;}
  oval(chestShell,scarf,0,.218,.148,.037,.031,.025);
  line(chestShell,scarf,[[0,.216,.153],[.018,.159,.168],[.043,.105,.16]],.014);
  const headGeo=group(head);oval(headGeo,skin,0,0,0,.245,.276,.217);
  const iris=material(shade(card?.face?.pupil?.[0]?.baseColor,'#625a89')),white=material('#fff6ed'),pink=material('#deafa8');
  for(const s of [-1,1]){
    oval(headGeo,skin,s*.239,-.012,0,.035,.055,.029);
    const eye=group(headGeo,s*.091,-.015,.198);eye.rotation.y=.33*s;
    oval(eye,white,0,0,0,.061,.044,.017);oval(eye,iris,0,0,.013,.034,.042,.009);
    oval(eye,ink,0,.004,.020,.018,.029,.005);oval(eye,white,-.01,.018,.027,.008,.008,.003);
    line(eye,ink,[[-.055,.012,.012],[-.028,.038,.018],[.018,.04,.02],[.055,.016,.014]],.007);
    oval(headGeo,pink,s*.155,-.065,.167,.033,.008,.008);
  }
  line(headGeo,ink,[[-.031,-.101,.196],[0,-.108,.202],[.032,-.099,.196]],.005);
  const hairGroups=Array.from({length:4},()=>group(headGeo));
  oval(hairGroups[0],hairMat,0,.075,-.051,.256,.254,.207);
  for(let i=0;i<11;i++){const a=1.06+i*(Math.PI*2-2.12)/10;
    oval(hairGroups[0],hairMat,.216*Math.sin(a),-.06,.155*Math.cos(a)-.043,.069,.205,.061);}
  for(let i=-3;i<=3;i++){const x=i*.054,y=.14+.014*Math.abs(i),z=.172-.72*x*x;const lock=oval(hairGroups[1],hairMat,x,y,z,.052,.119,.045);lock.rotation.z=-.23;}
  for(const s of [-1,1])oval(hairGroups[2],hairMat,s*.214,-.036,.06,.042,.175,.065);
  oval(hairGroups[3],hairMat,0,-.09,-.205,.068,.202,.066);
  const legShell=[],armShell=[],feet=[];
  const garmentObjs=[[chestShell,waist.children[0]], [skirt, waist.children[2]]];
  for(const s of [-1,1]){
    const side=s===1?'左':'右',thigh=joint(hips,side+'髋',s*.117,-.06,0);
    const thighSkin=oval(thigh,skin,0,-.226,0,.106,.254,.109);legShell.push(thighSkin);
    const knee=joint(thigh,side+'膝',0,-.452,0);
    oval(knee,socks,0,-.181,0,.071,.214,.073);
    const foot=joint(knee,side+'踝',0,-.38,0);
    oval(foot,shoe,0,-.037,.047,.078,.068,.128);feet.push(foot);
    const arm=joint(chest,side+'肩',s*.218,.197,0);arm.rotation.z=s*.125;
    oval(arm,skin,-s*.020,-.009,0,.061,.067,.063);
    armShell.push(oval(arm,skin,0,-.126,0,.063,.152,.067));
    const sleeve=oval(arm,topMat,0,-.105,0,.080,.151,.084);armShell.push(sleeve);garmentObjs[0].push(sleeve);
    const elbow=joint(arm,side+'肘',0,-.252,0);oval(elbow,skin,0,-.099,0,.049,.134,.055);
    const hand=joint(elbow,side+'腕',0,-.211,0);oval(hand,skin,0,-.028,.002,.045,.064,.029);
  }
  for(const b of bones)rest.set(b,b.quaternion.clone());
  for(let i=0;i<4;i++){
    mounts['hair/'+i]=group(head);partsBySlot['hair/'+i]=[hairGroups[i]];
    // Assign independent materials so fringe and back colour do not overwrite each other.
    const m=hairMat.clone();hairGroups[i].traverse(o=>{if(o.isMesh)o.material=m;});hair.push(m);
  }
  for(let i=0;i<9;i++){mounts['wear/'+i]=group([chest,hips,chest,hips,chest,hips,hips,hips,hips][i]);partsBySlot['wear/'+i]=garmentObjs[i]||[];}
  function ground(soleY){
    if(soleY!==undefined){figure.position.y=-soleY*figure.scale.y;return;}
    root.updateWorldMatrix(true,true);const inv=root.matrixWorld.clone().invert();
    let lowest=Infinity;
    for(const f of feet){for(const tip of [V(0,-.105,0),V(0,-.077,.15)])lowest=Math.min(lowest,tip.applyMatrix4(f.matrixWorld).applyMatrix4(inv).y);}
    if(Number.isFinite(lowest))figure.position.y-=lowest;
  }
  function body(values){
    const v=(i,amount)=>1+(T.MathUtils.clamp(Number(values[i]??.5),-.5,1.5)-.5)*amount;
    figure.scale.y=v(0,.48);head.scale.setScalar(v(1,.68));
    for(const [s,n] of [[1,'左'],[-1,'右']])joints[n+'肩'].position.x=s*.218*v(37,.69);
    chestShell.scale.x=v(16,.67);waist.scale.x=v(18,.64);
    skirt.scale.x=v(24,.60)/waist.scale.x;waist.children[2].scale.x=skirt.scale.x;
    legShell.forEach(o=>o.scale.x=.106*v(28,.60));armShell.forEach((o,i)=>o.scale.x=(i%2?.080:.063)*v(39,.68));
    mounts['wear/0'].scale.x=chestShell.scale.x;mounts['wear/1'].scale.x=v(24,.60);ground();
  }
  function setPose(name){
    for(const b of bones)b.quaternion.copy(rest.get(b));
    for(const [n,angles] of Object.entries(PRESETS[name]||{})){
      const q=new T.Quaternion().setFromEuler(new T.Euler(...angles.map(x=>T.MathUtils.degToRad(x))));joints[n].quaternion.multiply(q);
    }ground();
  }
  function dress(items){
    const colors=[topMat,bottomMat,null,null,null,null,socks,shoe,shoe];
    topMat.color.set('#497376');bottomMat.color.set('#414a64');socks.color.set('#58526a');shoe.color.set('#554857');
    for(const m of hair)m.color.set('#59617a');
    for(const row of items){
      if(!row)continue;
      if(row.kind==='hair'){hair[row.slot]?.color.copy(shade(row.color,'#59617a'));}
      else if(row.kind==='wear'&&colors[row.slot])colors[row.slot].color.copy(shade(row.color,'#497376'));
    }
  }
  body(card?.body.shapeValueBody||{});setPose('自然');
  return {object:root,figure,bones,rest,joints,mounts,partsBySlot,ground,body,setPose,dress,atelier:true,demo:false,format:'atelier',clips:[],title:card?.name||'试衣人台'};
}
