import * as T from 'three';

const unityToStage=new T.Matrix4();
const angle=(a,b)=>T.MathUtils.euclideanModulo(b-a+180,360)-180;
const direct={
  spine02:['spine02','spine02_aid_berry'],waist01:['waist01','berry'],
  shoulder02:['shoulder'],arm01:['arm02'],arm02:['arm02'],arm03:['arm03_blend01'],
  forearm01:['farm01'],forearm02:['farm02_blend01','farm03'],wrist:['farm03'],hand:['farm03'],
};
function shapeBinding(name){
  const part=name.toLowerCase().replace(/^cf_[sj]_/,''),side=part.match(/_([lr])$/)?.[1].toUpperCase();
  if(part.startsWith('sk_'))return [part];
  if(!name.toLowerCase().startsWith('cf_s_'))return [];
  const stem=side?part.slice(0,-2):part;
  if(/^(thigh0[123]|leg0[12])$/.test(stem))return [stem+'_'+side+(stem==='thigh02'?'_blend01':'')];
  return direct[stem]||[stem];
}

function bustRole(name){
  const m=name.toLowerCase().match(/^cf_[sj]_(bust0[123]|bnip015|bnip025|bnip0[12])_([lr])$/);
  return m?{role:m[1],side:m[2].toUpperCase()}:null;
}
function composeTRS(px,py,pz,rx,ry,rz,sx,sy,sz){
  const q=new T.Quaternion().setFromEuler(new T.Euler(
    T.MathUtils.degToRad(rx),T.MathUtils.degToRad(ry),T.MathUtils.degToRad(rz),'YXZ'
  ));
  return new T.Matrix4().compose(new T.Vector3(px,py,pz),q,new T.Vector3(sx,sy,sz));
}
function buildBustRest(){
  const W0=composeTRS(0,1.3204,-0.0168,0,0,0,1,1,1),out={};
  for(const side of ['L','R']){
    const sgn=side==='L'?-1:1;
    const W1=W0.clone().multiply(composeTRS(sgn*0.0576,0.0027,0.0455,-6,sgn*21.04,0,1,1,1));
    const W2=W1.clone().multiply(composeTRS(0,0,0.029,0,0,0,1,1,1));
    const W3=W2.clone().multiply(composeTRS(0,0,0.026,0,0,0,1,1,1));
    const W4=W3.clone().multiply(composeTRS(0,0,0.010,0,0,0,1,1,1));
    out[side]={
      bust01:W1.clone().invert(),
      bust02:W2.clone().invert(),
      bust03:W3.clone().invert(),
      bnip01:W4.clone().invert(),
      bnip015:W4.clone().multiply(composeTRS(0,0,0.0025,0,0,0,1,1,1)).invert(),
      bnip02:W4.clone().multiply(composeTRS(0,0,0.007,0,0,0,1,1,1)).invert(),
      bnip025:W4.clone().multiply(composeTRS(0,0,0.005,0,0,0,1,1,1)).invert(),
    };
  }
  return out;
}
const BUST_REST_INV=buildBustRest();

function buildBustChain(curves,values){
  const evalCurve=name=>curves.has(name)?curves.evaluate(name,values):[0,0,0,0,0,0,1,1,1];
  const d0a=evalCurve('cf_a_bust00_aid03_sz'),d0b=evalCurve('cf_a_bust00_aid02_sz');
  const W0=composeTRS(0,1.3204,-0.0168+d0a[2]+d0b[2],0,0,0,1,1,1);
  const b1s=evalCurve('cf_a_bust01_size'),b2s=evalCurve('cf_a_bust02_size'),b3s=evalCurve('cf_a_bust03_size');
  const b1sh=evalCurve('cf_a_bust01_shape1'),b2sh=evalCurve('cf_a_bust02_shape1'),b3sh=evalCurve('cf_a_bust03_shape1');
  const bty=evalCurve('cf_a_bust_ty'),btz=evalCurve('cf_a_bust_tz'),brx=evalCurve('cf_a_bust_rx');
  const blry=evalCurve('cf_a_bust_L_ry'),dnip=evalCurve('cf_a_d_bnip01_size');
  const n1s=evalCurve('cf_a_bnip01_size'),n1=evalCurve('cf_a_bnip01');
  const n15s=evalCurve('cf_a_bnip015_size'),n2s=evalCurve('cf_a_bnip02_size'),n2=evalCurve('cf_a_bnip02');
  // The intermediate bone sits halfway from the shared root to the tip.
  const midScale=[6,7,8].map(j=>T.MathUtils.lerp(1,n2s[j]*n2[j],.5));
  const out={};
  for(const side of ['L','R']){
    const sgn=side==='L'?-1:1,m=side==='R'?-1:1;
    const tx=evalCurve('cf_a_bust_'+side+'_tx'),ry=side==='L'?blry:evalCurve('cf_a_bust_R_ry');
    const L1=composeTRS(
      sgn*0.0576+tx[0]+b1sh[0]*m,
      0.0027+b1s[1]+bty[1],
      0.0455+b1s[2]+bty[2]+btz[2]+brx[2]+blry[2]+b1sh[2],
      -6+b1s[3]+brx[3],
      sgn*21.04+b1s[4]*m+ry[4]+b1sh[4]*m,
      b1sh[5]*m,
      b1s[6]*btz[6]*b1sh[6],b1s[7]*btz[7]*b1sh[7],b1s[8]*btz[8]*b1sh[8]
    );
    const L2=composeTRS(
      b2sh[0]*m,b2s[1],0.029+b2s[2]+b2sh[2],
      b2s[3],b2sh[4]*m,0,
      b2s[6]*b2sh[6],b2s[7]*b2sh[7],b2s[8]*b2sh[8]
    );
    const L3=composeTRS(
      0,b3s[1]+b3sh[1],0.026+b3s[2]+b3sh[2],
      b3s[3],0,0,
      b3s[6]*b3sh[6],b3s[7]*b3sh[7],b3s[8]*b3sh[8]
    );
    const L4=composeTRS(0,0,0.010,0,0,0,dnip[6],dnip[7],dnip[8]);
    const W1=W0.clone().multiply(L1);
    const W2=W1.clone().multiply(L2);
    const W3=W2.clone().multiply(L3);
    const W4=W3.clone().multiply(L4);
    const inv=BUST_REST_INV[side];
    const pack=W=>({matrix:W,normal:new T.Matrix3().getNormalMatrix(W)});
    out[side]={
      bust01:pack(W1.clone().multiply(inv.bust01)),
      bust02:pack(W2.clone().multiply(inv.bust02)),
      bust03:pack(W3.clone().multiply(inv.bust03)),
      bnip01:pack(W4.clone().multiply(composeTRS(n1[0]*m,0,n1s[2]+n1[2],0,0,0,n1s[6]*n1[6],n1s[7]*n1[7],n1s[8]*n1[8])).multiply(inv.bnip01)),
      bnip015:pack(W4.clone().multiply(composeTRS(0,0,0.0025+n15s[2],0,0,0,n15s[6],n15s[7],n15s[8])).multiply(inv.bnip015)),
      bnip02:pack(W4.clone().multiply(composeTRS(0,0,0.007+n2s[2]+n2[2],0,0,0,n2s[6]*n2[6],n2s[7]*n2[7],n2s[8]*n2[8])).multiply(inv.bnip02)),
      bnip025:pack(W4.clone().multiply(composeTRS(0,0,0.005+.5*(n2s[2]+n2[2]),0,0,0,...midScale)).multiply(inv.bnip025)),
    };
  }
  return out;
}

export function bodyCurves(table){
  const curves=new Map();
  for(const [name,record] of Object.entries(table||{})){
    const samples=new Float32Array(record.v.slice().buffer);
    const rows=record.rows;
    const last=samples.length/9-1;
    const sample=(value,j)=>{
      const x=T.MathUtils.clamp(value,0,1)*last,lo=Math.floor(x),hi=Math.min(last,lo+1),f=x-lo;
      const a=samples[lo*9+j],b=samples[hi*9+j];
      return j>=3&&j<6?a+angle(a,b)*f:T.MathUtils.lerp(a,b,f);
    };
    curves.set(name,{rows,sample});
  }
  function evaluate(name,values){
    const entry=curves.get(name);if(!entry)return [0,0,0,0,0,0,1,1,1];
    const {rows,sample}=entry,cur=[0,0,0,0,0,0,1,1,1];
    for(const [i,channels] of rows){
      const value=Number.isFinite(values[i])?values[i]:.5;if(value===.5)continue;
      for(const j of channels){
        const neutral=sample(.5,j),x=sample(value,j);
        if(j>=6){if(Math.abs(neutral)>1e-7)cur[j]*=x/neutral;}
        else cur[j]+=j>=3?angle(neutral,x):x-neutral;
      }
    }
    return cur;
  }
  return {evaluate,has:name=>curves.has(name),available:curves.size>0};
}

function shapeLocal(name,curves,values,sampled){
  const local=new T.Matrix4(),sign=/^cf_s_siri_r$/i.test(name)?-1:1;
  for(const part of shapeBinding(name)){
    const key='cf_a_'+part;if(!curves.has(key))continue;
    if(!sampled.has(key))sampled.set(key,curves.evaluate(key,values));
    const [x,y,z,rx,ry,rz,sx,sy,sz]=sampled.get(key);
    local.multiply(composeTRS(x*sign,y,z,rx,ry*sign,rz*sign,sx,sy,sz));
  }
  return local;
}

export function effectiveBodyValues(card,values,nipStandRate){
  const effective={...values};
  if(card.sex===0)effective[0]=card.exType===0 ? .6 : 1;
  else effective[13]=T.MathUtils.lerp(values[13]??.5,1,nipStandRate??0);
  return effective;
}

export function shapedBodyParent(name,rest,curves,values,sex){
  const bust=sex===1&&bustRole(name);
  if(bust&&curves.available)return buildBustChain(curves,values)[bust.side][bust.role].matrix.multiply(rest);
  return rest.clone().multiply(shapeLocal(name,curves,values,new Map()));
}

export function bindBodyShape(geometry,mesh,curves,sex){
  if(!mesh.shapeIndices||!mesh.shapeBones||!curves.available)return null;
  let hasBust=false;
  const binds=mesh.shapeBones.map(([name,raw])=>{
    const bust=sex===1&&bustRole(name);
    if(!bust&&!shapeBinding(name).some(n=>curves.has('cf_a_'+n)))return null;
    const rest=new T.Matrix4().fromArray(raw).transpose().premultiply(unityToStage);
    if(bust){
      hasBust=true;
      const frame=rest.clone().multiply(BUST_REST_INV[bust.side][bust.role]);
      return {bust,frame,frameInverse:frame.clone().invert()};
    }
    return {name,rest,inverse:rest.clone().invert()};
  });
  if(!binds.some(Boolean))return null;
  const position=geometry.attributes.position,normal=geometry.attributes.normal;
  const initial=position.array.slice(),initialNormals=normal.array.slice();
  const indices=new Uint16Array(mesh.shapeIndices.slice().buffer),weights=geometry.attributes.skinWeight.array;
  const p=new T.Vector3(),n=new T.Vector3(),sumP=new T.Vector3(),sumN=new T.Vector3(),tmp=new T.Vector3();
  return values=>{
    const sampled=new Map(),bustChain=hasBust?buildBustChain(curves,values):null;
    const transforms=binds.map(bind=>{
      if(!bind)return null;
      if(bind.bust){
        const matrix=bind.frame.clone().multiply(bustChain[bind.bust.side][bind.bust.role].matrix).multiply(bind.frameInverse);
        return {matrix,normal:new T.Matrix3().getNormalMatrix(matrix)};
      }
      const {name,rest,inverse}=bind,local=shapeLocal(name,curves,values,sampled);
      const matrix=rest.clone().multiply(local).multiply(inverse);
      return {matrix,normal:new T.Matrix3().getNormalMatrix(matrix)};
    });
    for(let i=0;i<position.count;i++){
      p.fromArray(initial,3*i);n.fromArray(initialNormals,3*i);sumP.set(0,0,0);sumN.set(0,0,0);let used=0;
      for(let j=0;j<4;j++){
        const k=4*i+j,w=weights[k],t=transforms[indices[k]];if(!w||!t)continue;
        sumP.addScaledVector(tmp.copy(p).applyMatrix4(t.matrix),w);
        sumN.addScaledVector(tmp.copy(n).applyMatrix3(t.normal),w);used+=w;
      }
      sumP.addScaledVector(p,1-used);sumN.addScaledVector(n,1-used).normalize();
      position.setXYZ(i,sumP.x,sumP.y,sumP.z);normal.setXYZ(i,sumN.x,sumN.y,sumN.z);
    }
    position.needsUpdate=normal.needsUpdate=true;geometry.boundingBox=geometry.boundingSphere=null;
  };
}
