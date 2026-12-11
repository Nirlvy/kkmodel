import rig from './kks-poses.json';

export const POSE_VIEWS={
  front:['正面',0,6],diag:['斜侧',36,12],side:['侧面',84,6],high:['俯视',24,54],low:['仰视',18,-28]
};
const cache=new Map(),rad=Math.PI/180;
const add=(a,b)=>a.map((n,i)=>n+b[i]);
const sub=(a,b)=>a.map((n,i)=>n-b[i]);
const scale=(v,s)=>v.map(n=>n*s);
const dot=(a,b)=>a.reduce((n,x,i)=>n+x*b[i],0);
const cross=([x,y,z],[a,b,c])=>[y*c-z*b,z*a-x*c,x*b-y*a];
const unit=v=>scale(v,1/Math.hypot(...v));
function multiply([x,y,z,w],[a,b,c,d]){
  return [w*a+x*d+y*c-z*b,w*b-x*c+y*d+z*a,w*c+x*b-y*a+z*d,w*d-x*a-y*b-z*c];
}
function rotate([x,y,z,w],v){
  const axis=[x,y,z],t=scale(cross(axis,v),2);
  return add(add(v,scale(t,w)),cross(axis,t));
}
export function forwardPose(q,offsets){
  const points=[],rotations=[];
  for(const [i,parent] of rig.parents.entries()){
    const local=add(rig.bind[i],offsets[i]),rotation=unit(q[i]);
    points.push(parent<0?local:add(points[parent],rotate(rotations[parent],local)));
    rotations.push(parent<0?rotation:multiply(rotations[parent],rotation));
  }
  return {points,rotations};
}

const limbs=[
  [3,4,.060,.039],[4,5,.044,.026],[9,10,.060,.039],[10,11,.044,.026],
  [6,7,.093,.060],[7,8,.061,.034],[12,13,.093,.060],[13,14,.061,.034]
];
function figure(q,offsets,shift,palette){
  const {points,rotations}=forwardPose(q,offsets),parts=[];
  const at=(i,v=[0,0,0])=>add(add(points[i],shift),rotate(rotations[i],v));
  const limb=(a,b,r,s)=>parts.push({a,b,r,s,palette});
  for(const [a,b,r,s] of limbs)limb(at(a),at(b),r,s);
  limb(at(0,[0,-.105,0]),at(1,[0,-.02,0]),.123,.121);
  limb(at(1,[0,-.04,0]),at(1,[0,.16,0]),.131,.113);
  limb(at(1,[0,.137,0]),at(2,[0,.015,0]),.044,.047);
  for(const [hand,foot,sign] of [[5,8,-1],[11,14,1]]){
    limb(at(hand),at(hand,[sign*.080,-.006,0]),.033,.024);
    limb(at(foot,[0,-.028,-.035]),at(foot,[0,-.049,.11]),.049,.037);
  }
  parts.push({a:at(2,[0,.09,0]),b:at(2,[0,.20,0]),normal:rotate(rotations[2],[0,0,1]),r:.082,s:.079,palette,head:true});
  return parts;
}
function svgPreview(pose,yaw,pitch,pair){
  const u=yaw*rad,v=pitch*rad;
  const right=[Math.cos(u),0,-Math.sin(u)];
  const camera=[Math.sin(u)*Math.cos(v),Math.sin(v),Math.cos(u)*Math.cos(v)],up=cross(camera,right);
  const light=unit(add(add(scale(right,-.45),scale(up,.65)),scale(camera,.7)));
  const project=p=>{
    const depth=dot(p,camera),perspective=6/(6-depth);
    return [dot(p,right)*perspective,-dot(p,up)*perspective,depth];
  };
  const gap=pair ? .43 : 0;
  const parts=figure(pose.q,pose.offsets,[-gap,0,0],0);
  if(pair)parts.push(...figure(pose.qB,pose.offsetsB,[gap,0,0],1));
  const projected=parts.map(part=>({...part,pa:project(part.a),pb:project(part.b)}));
  const bounds=projected.reduce(([l,t,r,b],part)=>[
    Math.min(l,part.pa[0]-part.r,part.pb[0]-part.s),Math.min(t,part.pa[1]-part.r,part.pb[1]-part.s),
    Math.max(r,part.pa[0]+part.r,part.pb[0]+part.s),Math.max(b,part.pa[1]+part.r,part.pb[1]+part.s)
  ],[Infinity,Infinity,-Infinity,-Infinity]);
  const [left,top,rightEdge,bottom]=bounds,factor=Math.min(208/(rightEdge-left),166/(bottom-top));
  const xy=([x,y])=>[120+(x-(left+rightEdge)/2)*factor,92+(y-(top+bottom)/2)*factor];
  const rounded=n=>Number(n.toFixed(1));
  const point=xy=>xy.map(rounded).join(' ');
  const art=projected.sort((a,b)=>a.pa[2]+a.pb[2]-b.pa[2]-b.pb[2]).map(part=>{
    const a=xy(part.pa),b=xy(part.pb),axis=sub(b,a),length=Math.hypot(...axis);
    const normal=length>1?[-axis[1]/length,axis[0]/length]:[1,0];
    const r=part.r*factor,s=part.s*factor;
    const base=part.palette?25:200;
    const shade=Math.round(40+part.pa[2]*4+Math.abs(dot(light,unit(sub(part.b,part.a))))*14);
    const fill=`hsl(${base} 32% ${shade}%)`,edge=`hsl(${base} 31% ${shade-11}%)`;
    if(part.head){
      const center=scale(add(a,b),.5),tilt=Math.atan2(axis[1],axis[0])/rad+90;
      const face=xy(project(add(scale(add(part.a,part.b),.5),scale(part.normal,.064))));
      const visible=Math.max(0,dot(part.normal,camera));
      return `<ellipse cx="${rounded(center[0])}" cy="${rounded(center[1])}" rx="${rounded(r)}" ry="${rounded(r+length*.28)}" transform="rotate(${rounded(tilt)} ${point(center)})" fill="${fill}" stroke="${edge}" stroke-width="1"/><circle cx="${rounded(face[0])}" cy="${rounded(face[1])}" r="${rounded(r*.18)}" fill="#dbe9ee" opacity="${rounded(visible*.8)}"/>`;
    }
    const [a1,a2,b1,b2]=[add(a,scale(normal,r)),sub(a,scale(normal,r)),add(b,scale(normal,s)),sub(b,scale(normal,s))];
    const cap=rounded(r),tip=rounded(s);
    return `<path d="M${point(a1)}L${point(b1)}A${tip} ${tip} 0 0 0 ${point(b2)}L${point(a2)}A${cap} ${cap} 0 0 0 ${point(a1)}Z" fill="${fill}" stroke="${edge}" stroke-width="1"/><path d="M${point(add(a,scale(normal,r*.36)))}L${point(add(b,scale(normal,s*.36)))}" stroke="#fff" stroke-opacity=".17" stroke-width="${rounded(Math.max(1,tip*.5))}"/>`;
  }).join('');
  const ground=xy(project([0,0,pitch>25 ? .14 : 0]));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 192" stroke-linecap="round"><defs><linearGradient id="bg" x2="0" y2="1" gradientUnits="objectBoundingBox"><stop stop-color="#eaf2f3"/><stop offset="1" stop-color="#c4d6dd"/></linearGradient></defs><rect width="240" height="192" rx="10" fill="url(#bg)"/><ellipse cx="${rounded(ground[0])}" cy="${rounded(Math.min(181,ground[1]))}" rx="${pair?78:53}" ry="${rounded(4+Math.abs(Math.sin(v))*14)}" fill="#8ca7b4" opacity=".37"/>${art}</svg>`;
}

export function posePreviewURL(pose,view='diag',pair=!!pose.qB){
  const [,yaw,pitch]=typeof view==='string'?POSE_VIEWS[view]:[null,view.yaw,view.pitch];
  const key=pose.id+'/'+yaw+'/'+pitch+'/'+pair;
  if(!cache.has(key))cache.set(key,'data:image/svg+xml,'+encodeURIComponent(svgPreview(pose,yaw,pitch,pair)));
  return cache.get(key);
}
