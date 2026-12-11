import * as T from 'three';

const v = (x,y,z) => new T.Vector3(x,y,z);
const mat = color => new T.MeshStandardMaterial({color,roughness:.79,metalness:.015,side:T.DoubleSide});
function group(parent,x=0,y=0,z=0) {
  const g=new T.Group(); parent.add(g); g.position.set(x,y,z); return g;
}
function mesh(p,geo,m,x=0,y=0,z=0) {
  const o=new T.Mesh(geo,m); o.position.set(x,y,z); p.add(o); return o;
}
function oval(p,m,x,y,z,a,b,c,tilt=0) {
  const o=mesh(p,new T.SphereGeometry(1,36,26),m,x,y,z); o.scale.set(a,b,c); o.rotation.z=tilt; return o;
}
// Closed, variable-width locks follow a centerline. The wide side lies across the face.
function lock(p,m,points,widths,depth=.55) {
  const curve=new T.CatmullRomCurve3(points.map(s=>v(...s)));
  const pos=[],idx=[],n=20,k=12;
  for(let i=0;i<=n;i++){
    const t=i/n,c=curve.getPoint(t),tan=curve.getTangent(t);
    let side=v(0,0,1).cross(tan);
    if(side.lengthSq()<.01) side=v(1,0,0);
    side.normalize(); const front=tan.clone().cross(side).normalize();
    const f=t*(widths.length-1),j=Math.min(widths.length-2,Math.floor(f));
    const radius=Math.max(.001,T.MathUtils.lerp(widths[j],widths[j+1],f-j));
    for(let a=0;a<k;a++){
      const angle=2*Math.PI*a/k;
      const q=c.clone().addScaledVector(side,radius*Math.cos(angle)).addScaledVector(front,radius*depth*Math.sin(angle));
      pos.push(q.x,q.y,q.z);
      if(i<n){const b=i*k+a,h=i*k+(a+1)%k;idx.push(b,h,b+k,h,h+k,b+k);}
    }
  }
  const geo=new T.BufferGeometry();geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));geo.setIndex(idx);geo.computeVertexNormals(); return mesh(p,geo,m);
}
function seam(p,m,pts,r=.012){return mesh(p,new T.TubeGeometry(new T.CatmullRomCurve3(pts.map(s=>v(...s))),20,r,8,false),m);}
function garment(p,m,rings,folds=0) {
  const pos=[],idx=[],n=80;
  for(let i=0;i<rings.length;i++){
    const [y,w,d,f=0]=rings[i];
    for(let j=0;j<n;j++){
      const a=j/n*Math.PI*2, wave=1+f*Math.cos(folds*a);
      pos.push(w*wave*Math.sin(a),y,d*wave*Math.cos(a));
      if(i+1<rings.length){const b=i*n+j,c=i*n+(j+1)%n;idx.push(b,c,b+n,c,c+n,b+n);}
    }
  }
  const geo=new T.BufferGeometry();geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));geo.setIndex(idx);geo.computeVertexNormals();return mesh(p,geo,m);
}
function faceEye(){
  const c=document.createElement('canvas'); c.width=200;c.height=224;const a=c.getContext('2d');
  a.fillStyle='#231c39';a.beginPath();a.ellipse(100,115,80,90,0,0,7);a.fill();
  let g=a.createLinearGradient(0,45,0,195);
  g.addColorStop(0,'#2d2149');g.addColorStop(.5,'#5a5188');g.addColorStop(.82,'#a9a1e2');g.addColorStop(1,'#d8d1ff');
  a.fillStyle=g;a.beginPath();a.ellipse(100,119,70,78,0,0,7);a.fill();
  a.fillStyle='#312744';a.beginPath();a.ellipse(101,105,29,45,0,0,7);a.fill();
  for(const [x,y,r] of [[73,68,19],[134,125,8],[92,171,4]]){a.fillStyle='white';a.beginPath();a.arc(x,y,r,0,7);a.fill();}
  const tex=new T.CanvasTexture(c);tex.colorSpace=T.SRGBColorSpace;
  return new T.MeshBasicMaterial({map:tex,transparent:true,depthWrite:false,side:T.DoubleSide});
}
function ear(p,x,sg,hair,inner){
  const shape=new T.Shape();shape.moveTo(-.22,0);shape.quadraticCurveTo(-.14,.23,.15,.52);shape.quadraticCurveTo(.24,.24,.22,-.02);shape.quadraticCurveTo(0,-.11,-.22,0);
  const g=group(p,x,.38,-.015);g.scale.x=sg;g.rotation.z=sg*-.08;
  mesh(g,new T.ExtrudeGeometry(shape,{depth:.09,bevelEnabled:true,bevelSegments:3,steps:1,bevelSize:.035,bevelThickness:.026,curveSegments:20}),hair);
  const child=mesh(g,new T.ShapeGeometry(shape),inner,.028,.045,.121);child.scale.set(.66,.7,1);
}
export function makeDemo(variant=0){
  const root=new T.Group(), bones=[], rest=new Map();
  const rig=(p,name,x,y,z)=>{const b=group(p,x,y,z);b.name=name;bones.push(b);return b;};
  const skin=mat('#ffe0d0'),blush=mat('#f4b9ba'),hair=mat('#e1dce9'),light=mat('#f4edf0'),shadow=mat('#bbb5d1'),ink=mat('#372f4e'),pink=mat('#d5a9bc'),gold=mat('#efbf74'),lining=mat('#f5dfc2'),sock=mat('#39354d'),shoe=mat('#493e58'),sole=mat('#28273c');
  const coat=mat('#465766'),capeMat=mat('#718c91'),ribbon=mat('#c17676'),dress=mat('#495064');
  const body=rig(root,'腰',0,1.03,0);
  const top=rig(body,'胸',0,.24,0);
  for(const sign of [-1,1]){
    const leg=rig(body,sign===1?'左腿':'右腿',sign*.163,-.09,0);
    oval(leg,sock,0,-.26,0,.106,.34,.10);
    oval(leg,shoe,0,-.66,.025,.121,.19,.143);
    oval(leg,shoe,0,-.765,.079,.125,.1,.192);
    oval(leg,sole,0,-.825,.083,.126,.041,.189);
    garment(leg,lining,[[-.585,.119,.138],[-.55,.115,.135]]);
    oval(leg,gold,0,-.652,.168,.025,.025,.015);
  }
  const torso=garment(top,coat,[[-.33,.27,.19],[-.10,.235,.178],[.16,.27,.174],[.27,.24,.155],[.33,.13,.115]]);
  garment(body,dress,[[-.30,.392,.27,.035],[-.25,.385,.263,.04],[.04,.25,.172,.019],[.12,.225,.157,0]],14);
  garment(body,lining,[[-.302,.393,.271,.035],[-.273,.39,.269,.037]],14);
  const mantle=garment(top,capeMat,[[.025,.362,.235],[.075,.345,.222],[.235,.287,.18],[.324,.151,.14]]);
  garment(top,lining,[[.023,.365,.238],[.044,.362,.237]]);
  for(const sign of [-1,1]){
    const arm=rig(top,sign===1?'左肩':'右肩',sign*.245,.205,0);
    arm.rotation.z=sign*.12;
    oval(arm,coat,sign*.038,-.165,0,.119,.235,.12,sign*.07);
    const elbow=rig(arm,sign===1?'左肘':'右肘',sign*.055,-.308,.005);
    oval(elbow,coat,0,-.07,0,.112,.165,.115);
    oval(elbow,lining,0,-.17,.004,.114,.056,.115);
    oval(elbow,skin,0,-.242,.012,.081,.091,.084);
  }
  for(const s of [-1,1]){
    oval(top,ribbon,s*.064,.21,.181,.077,.041,.034,s*.4);
    lock(top,ribbon,[[s*.015,.21,.18],[s*.032,.13,.211],[s*.069,.055,.232]],[.022,.037,0],.35);
  }
  oval(top,gold,0,.206,.217,.032,.035,.019);
  const neck=rig(top,'头',0,.64,.016);
  oval(neck,skin,0,0,0,.465,.452,.391);
  oval(neck,hair,0,.11,-.101,.512,.46,.39);
  const eyes=group(neck);const eyeMat=faceEye();
  for(const s of [-1,1]){
    const e=group(eyes,s*.169,-.046,.356);e.rotation.y=s*.33;
    oval(e,mat('#fff2ed'),0,0,-.011,.103,.11,.029);
    mesh(e,new T.PlaneGeometry(.206,.225),eyeMat,0,-.005,.019);
    seam(e,ink,[[-.086,.044,.025],[-.047,.076,.029],[.012,.09,.03],[.07,.066,.024],[.091,.046,.023]],.013);
    oval(neck,blush,s*.28,-.135,.287,.059,.018,.014,s*.12);
    seam(neck,shadow,[[s*.095,.12,.383],[s*.157,.142,.369],[s*.223,.127,.336]],.014);
  }
  seam(neck,ink,[[-.047,-.19,.348],[-.022,-.20,.355],[0,-.193,.356],[.021,-.201,.355],[.047,-.188,.348]],.008);
  oval(neck,skin,0,-.107,.382,.026,.024,.02);
  for(const s of [-1,1]) ear(neck,s*.32,s,light,pink);
  // Rear locks fan out from the crown, leaving the face open.
  for(let j=0;j<=12;j++){
    const a=.96+(Math.PI*2-1.92)*j/12, x=Math.sin(a),z=Math.cos(a),end=-.49+.065*Math.cos(j*2.3);
    lock(neck,[hair,shadow,light][j%3],[[x*.30,.32,z*.23-.065],[x*.457,.11,z*.35-.065],[x*.468,-.22,z*.34-.06],[x*.455,end,z*.344-.005]],[.063,.147,.125,.001],.64);
  }
  for(const s of [-1,1]){
    lock(neck,light,[[s*.24,.39,.15],[s*.405,.20,.22],[s*.439,-.08,.24],[s*.414,-.379,.224],[s*.337,-.49,.217]],[.074,.127,.102,.08,0]);
    lock(neck,hair,[[s*.34,.3,.16],[s*.479,.02,.125],[s*.505,-.28,.161],[s*.542,-.38,.157]],[.06,.115,.07,0]);
  }
  for(const [i,x] of [-.345,-.225,-.105,.025,.158,.285,.361].entries()){
    const z=.394-.75*x*x, tip=[.055,.109,.075,.107,.045,.109,.04][i];
    lock(neck,i%3===0?hair:light,[[x*.53,.427,.085],[x*.82,.34,.255],[x,.208,z-.02],[x-.051,tip,z+.011]],[.045,.118,.100,0],.52);
  }
  // Small enameled pin and two crossed hairpins sit above the left temple.
  for(const y of [.158,.206]) seam(neck,gold,[[.339,y+.036,.285],[.391,y-.013,.249]],.011);
  const hood=oval(top,capeMat,0,.294,-.117,.269,.124,.193);
  const collar=oval(top,lining,0,.315,0,.173,.043,.157);
  const beret=group(neck,.035,.465,-.024);
  oval(beret,capeMat,0,.018,0,.437,.119,.331,.1);
  oval(beret,gold,-.06,.133,.003,.033,.044,.032,-.28);
  for(const b of bones) rest.set(b,b.quaternion.clone());
  function outfit(index){
    index=Number(index);beret.visible=index===1;
    coat.color.set(index?'#584c70':'#465766');capeMat.color.set(index?'#ab8aab':'#718c91');
    ribbon.color.set(index?'#788ea5':'#bf7573'); dress.color.set(index?'#584761':'#495064');
  }
  function setPose(type){
    for(const b of bones)b.quaternion.copy(rest.get(b));
    const by=n=>bones.find(b=>b.name===n);
    if(type==='挥手'){by('右肩').rotation.z=-2.03;by('右肘').rotation.z=-.53;by('头').rotation.z=-.105;by('左肩').rotation.z=.23;}
    if(type==='歪头'){by('头').rotation.z=.23;by('头').rotation.y=-.13;by('左肩').rotation.z=.32;by('右腿').rotation.x=-.14;}
  }
  outfit(variant);setPose(variant?'歪头':'自然');
  return {object:root,bones,outfit,setPose,rest,demo:true,title:variant?'雾铃 · 莓紫':'雾铃 · 青瓷',outfits:['青瓷斗篷','莓紫贝雷帽'],initialPose:variant?'歪头':'自然',initialOutfit:variant};
}
