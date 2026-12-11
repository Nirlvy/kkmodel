import * as T from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';

const {clamp,lerp,smoothstep}=T.MathUtils;
const TAU=2*Math.PI;
const rect=(x0,x1,z0,z1)=>({x0,x1,z0,z1});
const inside=(r,x,z)=>x>=r.x0&&x<=r.x1&&z>=r.z0&&z<=r.z1;
const coast={
  x:21,z:20,water:-.28,limit:1.045,
  ripples:[[.065,3,.7],[.039,5,-.3]]
};
const coastScale=a=>1+coast.ripples.reduce((sum,[amp,k,phase])=>sum+amp*Math.sin(k*a+phase),0);
function coastRadius(x,z){
  const nx=x/coast.x,nz=z/coast.z;
  return Math.hypot(nx,nz)/coastScale(Math.atan2(nz,nx));
}
function terrainHeight(x,z){
  const relief=.10*Math.sin(.37*x)*Math.cos(.29*z)+.11*Math.sin(z*.31)**2+.05*Math.sin(x*.56+z*.48)**2;
  const r=coastRadius(x,z);
  return relief*(1-smoothstep(r,.75,1.07))-.70*smoothstep(r,.77,1.13);
}
function makeSurface(bounds,low,high,axis,title){
  const start=axis==='x'?bounds.x0:bounds.z1,end=axis==='x'?bounds.x1:bounds.z0;
  return {...bounds,title,axis,low,high,height(x,z){
    const t=clamp(((axis==='x'?x:z)-start)/(end-start),0,1);
    return lerp(typeof low==='function'?low(x,z):low,high,t);
  }};
}
const center={title:'中心沙滩广场',plazaRadius:3.15,regionRadius:7.5};
const grove={...rect(-18,-5,5,16),title:'椰林遮阳区'};
const pierTitle='海景栈桥',terraceTitle='观景露台';
const pier={
  ramp:makeSurface(rect(-1.65,1.65,-16,-11.6),(x)=>terrainHeight(x,-11.6)+.018,.85,'z',pierTitle),
  deck:makeSurface(rect(-1.65,1.65,-21.1,-16),.85,.85,'z',pierTitle),
  end:makeSurface(rect(-2.55,2.55,-24.1,-21.1),.85,.85,'z',pierTitle),
};
const terrace={
  ramp:makeSurface(rect(8,13.25,-1.8,1.8),(_,z)=>terrainHeight(8,z)+.02,1.1,'x',terraceTitle),
  top:makeSurface(rect(13.25,19.1,-3.8,4.4),1.1,1.1,'x',terraceTitle),
  lamps:[[16.9,-3.22],[16.9,3.82]]
};
const palms=[[-11,7.1,.31],[-14.9,8.2,.33],[-9.1,12.6,.27],[-14.2,13.4,.3],[-6.7,14.6,.26]];
const umbrellas=[[-8.05,8.9,'#ed7568'],[-12.25,11.2,'#4998bc']];
const rocks=[[-17.4,6.8,.66],[-18.8,4.7,.49],[-16.5,9.4,.45],[-9.8,16,.62],[-7.8,17.6,.46],
  [5.3,17.35,.65],[6.5,17.05,.34],[16.9,-8.4,.68],[18.1,-7.25,.49]];
const pierRails=[
  ...[-1.65,1.65].flatMap(x=>[[x,-11.25,x,pier.ramp.z0,pier.ramp],[x,pier.deck.z1,x,pier.deck.z0,pier.deck]]),
  ...[-1,1].flatMap(s=>[[s*1.65,pier.end.z1,s*2.55,pier.end.z1,pier.end],
    [s*2.55,pier.end.z1,s*2.55,pier.end.z0,pier.end]]),
  [-2.55,pier.end.z0,2.55,pier.end.z0,pier.end]
];
const railRuns=pierRails.map(([ax,az,bx,bz,s])=>{
  const height=(x,z)=>s.height(clamp(x,s.x0,s.x1),clamp(z,s.z0,s.z1));
  const at=(t,h)=>{const x=lerp(ax,bx,t),z=lerp(az,bz,t);return [x,height(x,z)+h,z];};
  const count=Math.ceil(Math.hypot(bx-ax,bz-az)/1.23);
  return {ax,az,bx,bz,height,at,posts:Array.from({length:count+1},(_,i)=>at(i/count,.34))};
});
const railBeams=[[.38,.073],[.72,.125]];
const lampShaft={bottom:.091,top:.052,height:1.86,center:.98};
const stoneEdges=[
  [terrace.top.x0,terrace.top.z0,terrace.top.x0,terrace.ramp.z0],
  [terrace.top.x0,terrace.ramp.z1,terrace.top.x0,terrace.top.z1],
  [terrace.top.x0,terrace.top.z0,terrace.top.x1,terrace.top.z0],
  [terrace.top.x0,terrace.top.z1,terrace.top.x1,terrace.top.z1],
  [terrace.top.x1,terrace.top.z0,terrace.top.x1,terrace.top.z1],
  [terrace.ramp.x0,terrace.ramp.z0,terrace.ramp.x1,terrace.ramp.z0,terrace.ramp],
  [terrace.ramp.x0,terrace.ramp.z1,terrace.ramp.x1,terrace.ramp.z1,terrace.ramp]
];
const furniture=[
  [18.05,-1.52,.48,1.03],[18.05,2.15,.48,1.03],
  ...umbrellas.map(([x,z])=>[x+.69,z+.46,.37,.78])
];
const benchSeat=.402+.068/2;
const benchBacks=furniture.slice(0,2).flatMap(([x,z])=>[.63,.82].map(h=>[x+.25,terrace.top.high+h,z]));
const benchBackSize=[.07,.115,1.76];
const benchSurfaces=furniture.slice(0,2).map(([x,z])=>({
  ...rect(x-.236,x+.236,z-.88,z+.88),title:terraceTitle,height:()=>terrace.top.high+benchSeat
}));
const surfaces=[...Object.values(pier),terrace.ramp,terrace.top,...benchSurfaces];
export const islandLayout={coast,center,grove,pier,terrace,palms,umbrellas,rocks,furniture,spawn:[0,0]};
export function coastPoint(angle,scale=1){
  const r=coastScale(angle)*scale;
  return [coast.x*r*Math.cos(angle),coast.z*r*Math.sin(angle)];
}

export function sampleSupport(x,z,footY,stepHeight=.45){
  const maxHeight=footY+stepHeight;
  const sand=terrainHeight(x,z);
  const region=sand<coast.water+.022?'浅水海岸':inside(grove,x,z)?grove.title:
    Math.hypot(x,z)<=center.regionRadius?center.title:'阳光沙滩';
  let support=sand<=maxHeight?{height:sand,region}:null;
  for(const surface of surfaces){
    if(!inside(surface,x,z))continue;
    const height=surface.height(x,z);
    if(height<=maxHeight&&(!support||height>=support.height)){
      support={height,region:surface.title,slope:surface===pier.ramp||surface===terrace.ramp};
    }
  }
  return support;
}

function edgeBox(ax,az,bx,bz,pad,height,low,high){
  return {...rect(Math.min(ax,bx)-pad,Math.max(ax,bx)+pad,Math.min(az,bz)-pad,Math.max(az,bz)+pad),height,low,high};
}
function solidBox(x,y,z,w,h,d){
  return edgeBox(x-w/2,z-d/2,x+w/2,z+d/2,0,()=>y,h/2,h/2);
}
const umbrellaLift=.65;
const umbrellaPole=2.18+umbrellaLift;
const circles=[
  ...rocks.map(([x,z,r])=>[x,z,r,r*.9]),
  ...palms.map(([x,z,r])=>[x,z,r,4]),
  ...terrace.lamps.map(([x,z])=>[x,z,.2,3.5,terrace.top.high]),
  ...umbrellas.map(([x,z])=>[x,z,.085,umbrellaPole])
];
const boxes=[
  ...railRuns.map(({ax,az,bx,bz,height})=>edgeBox(ax,az,bx,bz,.079,height,.1,2.55)),
  ...stoneEdges.map(([ax,az,bx,bz,s=terrace.top])=>edgeBox(ax,az,bx,bz,.045,
    (x,z)=>s.height(clamp(x,s.x0,s.x1),clamp(z,s.z0,s.z1)),1.65,s===terrace.ramp?-.15:0)),
  ...benchSurfaces.map(b=>edgeBox(b.x0,b.z0,b.x1,b.z1,0,()=>terrace.top.high,.04,benchSeat)),
  ...benchBacks.map(center=>solidBox(...center,...benchBackSize)),
  ...furniture.slice(2).map(([x,z,hx,hz])=>edgeBox(x-hx,z-hz,x+hx,z+hz,0,terrainHeight,.04,.58))
];
export function resolveCollisions(x,z,y,radius=.34){
  const gap=.0001;
  for(let pass=0;pass<4;pass++){
    for(const [cx,cz,r,h,base=terrainHeight(cx,cz)] of circles){
      if(y>=base+h-.015||y+1.45<=base)continue;
      const dx=x-cx,dz=z-cz,d=Math.hypot(dx,dz),dist=r+radius+gap;
      if(d>=dist)continue;
      x=cx+(d?dx/d:1)*dist;z=cz+(d?dz/d:0)*dist;
    }
    for(const b of boxes){
      const cx=clamp(x,b.x0,b.x1),cz=clamp(z,b.z0,b.z1),top=b.height(cx,cz);
      if(y>=top+b.high||y+1.45<=top-b.low)continue;
      const dx=x-cx,dz=z-cz,d=Math.hypot(dx,dz);
      if(d>=radius)continue;
      if(d){
        x=cx+dx/d*(radius+gap);z=cz+dz/d*(radius+gap);
      }else{
        const nearest=Math.min(x-b.x0,b.x1-x,z-b.z0,b.z1-z);
        if(nearest===x-b.x0)x=b.x0-radius-gap;
        else if(nearest===b.x1-x)x=b.x1+radius+gap;
        else if(nearest===z-b.z0)z=b.z0-radius-gap;
        else z=b.z1+radius+gap;
      }
    }
    const r=coastRadius(x,z),limit=coast.limit-radius/Math.min(coast.x,coast.z);
    const onPier=[pier.deck,pier.end].some(b=>inside(b,x,z));
    if(r>limit&&!onPier){x*=limit/r;z*=limit/r;}
  }
  return {x,z};
}

const umbrellaBases=umbrellas.map(([x,z])=>[x,z,terrainHeight(x,z)]);
const canopySides=12,sector=TAU/canopySides;
const canopyProfile=[[0,2.47+umbrellaLift],[1.05,2.18+umbrellaLift],[1.43,1.98+umbrellaLift]];
const canopies=umbrellaBases.map(([x,z,y])=>Array.from({length:canopySides},(_,j)=>{
  const a=j*sector,b=(j+1)*sector;
  const edge=(angle,r,h)=>new T.Vector3(x+r*Math.cos(angle),y+h,z+r*Math.sin(angle));
  const top=edge(0,...canopyProfile[0]),m=edge(a,...canopyProfile[1]),n=edge(b,...canopyProfile[1]);
  const p=edge(a,...canopyProfile[2]),q=edge(b,...canopyProfile[2]);
  return [top,n,m,m,n,p,n,q,p];
}));
function canopyRadius(dx,dz){
  const angle=Math.atan2(dz,dx),mid=(Math.floor(angle/sector)+.5)*sector;
  return Math.hypot(dx,dz)*Math.cos(angle-mid)/Math.cos(sector/2);
}
const [peak,ring,rim]=canopyProfile;
const headRadius=.24,headRadiusAlongSide=headRadius/Math.cos(sector/2);
function canopyHeight(r){
  return r<=ring[0]?lerp(peak[1],ring[1],r/ring[0]):lerp(ring[1],rim[1],clamp((r-ring[0])/(rim[0]-ring[0]),0,1));
}
export function sampleCeiling(x,z,footY){
  let ceiling=Infinity;
  for(const [cx,cz,base] of umbrellaBases){
    const r=canopyRadius(x-cx,z-cz);
    if(r-headRadiusAlongSide>rim[0])continue;
    // The canopy falls toward each polygon edge. Include the lowest point over the head disk.
    const y=base+canopyHeight(Math.min(rim[0],r+headRadiusAlongSide));
    if(y>=footY)ceiling=Math.min(ceiling,y);
  }
  return ceiling;
}
const trunks=palms.map(([x,z,r],i)=>({
  x,z,r,base:terrainHeight(x,z),height:3.75+(i%3)*.42,lean:i%2===0?1:-1
}));
const trunkAt=({x,z,height,base,lean},t)=>[x+lean*(.72*t*t+.19*t),base+t*height,z-.38*t*t];

const cameraBoxes=[
  ...railRuns.flatMap(({ax,az,bx,bz,height,posts})=>[
    ...railBeams.map(([h,w])=>edgeBox(ax,az,bx,bz,w/2,(x,z)=>height(x,z)+h,w/2,w/2)),
    ...posts.flatMap(([x,y,z])=>[solidBox(x,y,z,.153,.78,.153),solidBox(x,y+.414,z,.175,.062,.175)])
  ]),
  ...terrace.lamps.flatMap(([x,z])=>[solidBox(x,terrace.top.high+.09,z,.39,.18,.39),
    solidBox(x,terrace.top.high+1.87,z,.33,.085,.33)]),
  ...benchBacks.map(center=>solidBox(...center,...benchBackSize))
];
const cameraShafts=[
  ...terrace.lamps.map(([x,z])=>({x,z,base:terrace.top.high+lampShaft.center-lampShaft.height/2,...lampShaft})),
  ...umbrellaBases.map(([x,z,base])=>({x,z,base,height:umbrellaPole,bottom:.067,top:.045}))
];
function shaftClearance(shaft,x,y,z){
  const h=y-shaft.base;
  const r=lerp(shaft.bottom,shaft.top,clamp(h/shaft.height,0,1));
  return Math.hypot(Math.max(0,Math.hypot(x-shaft.x,z-shaft.z)-r),Math.max(0,-h,h-shaft.height));
}

// The outer clearance band starts retracting the lens before it grazes an edge.
// The inner band protects the near plane, even while the orbit is moving.
export function clipCamera(target,desiredPos){
  const dx=desiredPos.x-target.x,dy=desiredPos.y-target.y,dz=desiredPos.z-target.z;
  const distance=Math.hypot(dx,dy,dz),steps=Math.max(1,Math.ceil(distance/.08)),pad=.22,soft=.60,minSafeDist=.85;
  const shafts=cameraShafts.filter(shaft=>{
    if(shaftClearance(shaft,target.x,target.y,target.z)>=minSafeDist+pad)return true;
    // A hit beside the actor must not retract the camera, including through its soft clearance band.
    const end=distance>minSafeDist?minSafeDist/distance:1;
    const samples=Math.ceil(end*steps);
    for(let i=0;i<=samples;i++){
      const t=i/samples*end;
      if(shaftClearance(shaft,target.x+dx*t,target.y+dy*t,target.z+dz*t)<=pad)return false;
    }
    return true;
  });
  let reach=distance;
  function clearance(x,y,z){
    let gap=y-Math.max(coast.water,terrainHeight(x,z));
    for(const s of surfaces){
      const u=clamp(x,s.x0,s.x1),v=clamp(z,s.z0,s.z1);
      if(Math.abs(x-u)>soft||Math.abs(z-v)>soft)continue;
      const top=s.height(u,v),below=s.title===pierTitle?top-.135-y:0;
      gap=Math.min(gap,Math.hypot(x-u,z-v,Math.max(y-top,below,0)));
    }
    for(const b of cameraBoxes){
      const u=clamp(x,b.x0,b.x1),v=clamp(z,b.z0,b.z1);
      if(Math.abs(x-u)>soft||Math.abs(z-v)>soft)continue;
      const base=b.height(u,v);
      gap=Math.min(gap,Math.hypot(x-u,z-v,Math.max(y-base-b.high,base-b.low-y,0)));
    }
    for(const shaft of shafts)gap=Math.min(gap,shaftClearance(shaft,x,y,z));
    for(const [cx,cz,base] of umbrellaBases){
      if(Math.abs(x-cx)>rim[0]+soft||Math.abs(z-cz)>rim[0]+soft)continue;
      const h=y-base,r=canopyRadius(x-cx,z-cz);
      gap=Math.min(gap,Math.hypot(Math.max(r-rim[0],0),.86*(h-canopyHeight(r))));
    }
    for(const trunk of trunks){
      const t=clamp((y-trunk.base)/trunk.height,0,1);
      const [cx,cy,cz]=trunkAt(trunk,t);
      gap=Math.min(gap,Math.hypot(Math.max(0,Math.hypot(x-cx,z-cz)-trunk.r*(.76-.42*t)),y-cy));
    }
    return gap;
  }
  for(let i=1;i<=steps;i++){
    const t=i/steps;
    const gap=clearance(target.x+dx*t,target.y+dy*t,target.z+dz*t);
    const safe=distance*(i-1)/steps;
    if(gap<=pad)return Math.max(minSafeDist,Math.min(reach,safe));
    if(gap<soft)reach=Math.min(reach,lerp(distance,safe,1-smoothstep(gap,pad,soft)));
  }
  return Math.max(minSafeDist,reach);
}

const palette={
  sky:['#cceff1','#629fd8','#fff2c5','#246ca5','#66d7cd','#e5ffec','#111d33',0],
  warm:['#ffd4a7','#897eb0','#ffb27b','#525c9e','#78b7bd','#ffe8d0','#624962',0],
  night:['#7086a8','#182948','#becfff','#223357','#437d91','#b8d6ec','#24334a',1]
};
const worldVertex=`
  varying vec3 world;
  void main(){
    world=(modelMatrix*vec4(position,1.)).xyz;
    gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
  }
`;
const skyFragment=`
  varying vec3 world;
  uniform vec3 horizon,zenith,sun,lightDir;
  uniform float night;
  void main(){
    vec3 d=normalize(world-cameraPosition);
    float altitude=max(0.,d.y);
    vec3 rgb=mix(horizon,zenith,pow(altitude,.55));
    float glow=max(dot(d,lightDir),0.);
    rgb=mix(rgb,sun,pow(glow,10.)*.36+pow(glow,1360.)*.63);
    vec2 grid=vec2(atan(d.z,d.x),d.y)*vec2(180.,260.);
    float seed=fract(sin(dot(floor(grid),vec2(127.1,311.7)))*43758.5453);
    rgb+=night*smoothstep(.99,1.,seed)*(1.-smoothstep(.015,.17,length(fract(grid)-.5)))*smoothstep(.04,.3,altitude);
    gl_FragColor=vec4(rgb,1.);
    #include <colorspace_fragment>
  }
`;
const seaFragment=`
  varying vec3 world;
  uniform vec3 deep,shallows,foam,horizon,sun,lightDir;
  uniform float time;
  void main(){
    vec2 p=world.xz, n=p/vec2(${coast.x.toFixed(1)},${coast.z.toFixed(1)});
    float angle=atan(n.y,n.x);
    float radius=length(n)/(1.${coast.ripples.map(([amp,k,phase])=>`+${amp}*sin(${k.toFixed(1)}*angle+(${phase}))`).join('')});
    float w=sin(p.x*1.03+p.y*1.8+time*1.8)+sin(p.x*1.95-p.y*.72-time*1.47);
    float ripple=sin(p.x*2.27+p.y*3.7+time*2.0+w*.49);
    float tide=radius-.94+.009*sin(angle*15.+time*1.3);
    vec3 color=mix(deep,shallows,exp(-max(0.,tide)*4.7))*(1.+w*.055+ripple*.036);
    vec3 normal=normalize(vec3(w*.049,1.,ripple*.058));
    float reflection=pow(max(0.,dot(reflect(-lightDir,normal),normalize(cameraPosition-world))),54.);
    color+=sun*reflection*.48;
    float edge=1.-smoothstep(.003,.018,abs(tide+.013));
    float lace=pow(.5+.5*sin(tide*153.-time*1.5+w*.46),6.)*exp(-max(0.,tide)*20.);
    color=mix(color,foam,clamp(edge*.68+lace*.34,0.,.85));
    gl_FragColor=vec4(mix(color,horizon,smoothstep(21.,102.,length(world-cameraPosition))),1.);
    #include <colorspace_fragment>
  }
`;

export function createPlaygroundMap(scene){
  const root=new T.Group();root.name='雾灯海湾小岛';
  const ownedGeometries=new Set(),ownedMaterials=new Set(),batches=new Map(),crowns=[],lamps=[];
  const sightlineGroups=[],sightline=new T.Ray(),onRay=new T.Vector3(),onAxis=new T.Vector3();
  const ghostOpacity=.14;
  let bulbGlow=.08;
  const geometry=g=>{ownedGeometries.add(g);return g;};
  const material=m=>{ownedMaterials.add(m);return m;};
  const matte=(color,options)=>material(new T.MeshStandardMaterial({color,roughness:.92,...options}));
  function sightlineGroup(name,x,y,z,bounds){
    const node=new T.Group();node.name=name;node.position.set(x,y,z);root.add(node);
    const capsules=bounds.map(([bottom,top,radius])=>({
      start:new T.Vector3(x,y+bottom,z),end:new T.Vector3(x,y+top,z),radius
    }));
    const group={node,capsules,opacity:1};sightlineGroups.push(group);return group;
  }
  function setSightlineOpacity(group,opacity){
    if(group.opacity===opacity)return;
    group.opacity=opacity;
    const faded=opacity<1;
    for(const mesh of group.node.children){
      const mat=mesh.material;
      if(mat.transparent!==faded){
        mat.transparent=faded;mat.depthWrite=!faded;mat.needsUpdate=true;
        if(mat!==group.bulb)mesh.castShadow=!faded;
      }
      mat.opacity=opacity;
    }
    if(group.bulb)group.bulb.emissiveIntensity=bulbGlow*opacity;
  }
  function updateSightlineFade(targetPos,camPos,dt){
    sightline.origin.copy(targetPos);sightline.direction.subVectors(camPos,targetPos);
    const lengthSq=sightline.direction.lengthSq();
    sightline.direction.normalize();
    for(const group of sightlineGroups){
      let gap=Infinity;
      for(const {start,end,radius} of group.capsules){
        sightline.distanceSqToSegment(start,end,onRay,onAxis);
        if(onRay.distanceToSquared(targetPos)>lengthSq){
          onRay.copy(camPos);onAxis.set(start.x,clamp(camPos.y,start.y,end.y),start.z);
        }
        gap=Math.min(gap,onRay.distanceTo(onAxis)-radius);
      }
      // Fade in the clearance band before the mesh reaches the face, and ease back to opaque.
      const opacity=lerp(ghostOpacity,1,smoothstep(gap,.10,.28));
      setSightlineOpacity(group,Math.min(opacity,group.opacity+3*dt));
    }
  }
  const uniforms=Object.fromEntries(['horizon','zenith','sun','deep','shallows','foam'].map(key=>[key,{value:new T.Color()}]));
  uniforms.time={value:0};uniforms.night={value:0};uniforms.lightDir={value:new T.Vector3()};
  const shader=(g,fragmentShader,options)=>{
    const mesh=new T.Mesh(geometry(g),material(new T.ShaderMaterial({uniforms,vertexShader:worldVertex,fragmentShader,toneMapped:false,...options})));
    root.add(mesh);return mesh;
  };
  const sky=shader(new T.SphereGeometry(124,36,20),skyFragment,{side:T.BackSide,depthWrite:false});
  sky.renderOrder=-10;sky.frustumCulled=false;
  shader(new T.PlaneGeometry(242,242).rotateX(-Math.PI/2).translate(0,coast.water,0),seaFragment);
  const fog=new T.Fog('#cceff1',25,78),previousFog=scene.fog;

  const sand=matte('#ffffff',{vertexColors:true});
  const terrain=new T.PlaneGeometry(48,48,136,136).rotateX(-Math.PI/2);
  const pos=terrain.attributes.position,colors=[];
  const dry=new T.Color('#eed9aa'),dune=new T.Color('#fff0c8'),wet=new T.Color('#a5bb9f'),color=new T.Color();
  for(let i=0;i<pos.count;i++){
    const x=pos.getX(i),z=pos.getZ(i),h=terrainHeight(x,z),r=coastRadius(x,z);
    pos.setY(i,h);
    color.copy(dry).lerp(dune,.5+.5*Math.sin(x*.31+z*.27)*Math.cos(z*.39))
      .lerp(wet,smoothstep(r,.79,1.025)*.85);
    colors.push(color.r,color.g,color.b);
  }
  terrain.setAttribute('color',new T.Float32BufferAttribute(colors,3));terrain.computeVertexNormals();
  const ground=new T.Mesh(geometry(terrain),sand);ground.receiveShadow=true;root.add(ground);

  function batch(g,mat,cast=true,parent=root){
    const key=mat.id+':'+cast;
    if(!batches.has(key))batches.set(key,{mat,cast,parent,parts:[]});
    g.deleteAttribute('uv');
    batches.get(key).parts.push(g.index?g.toNonIndexed():g);
    if(g.index)g.dispose();
  }
  const box=(x,y,z,w,h,d,mat,angle=0,cast=true)=>batch(new T.BoxGeometry(w,h,d)
    .rotateY(angle).translate(x,y,z),mat,cast);
  function beam([ax,ay,az],[bx,by,bz],width,mat){
    const delta=new T.Vector3(bx-ax,by-ay,bz-az);
    const rotation=new T.Quaternion().setFromUnitVectors(new T.Vector3(0,1,0),delta.clone().normalize());
    batch(new T.BoxGeometry(width,delta.length(),width)
      .applyQuaternion(rotation).translate((ax+bx)/2,(ay+by)/2,(az+bz)/2),mat);
  }
  function patch(s,x0,x1,z0,z1,mat,depth=.1){
    const g=new T.BoxGeometry(1,depth,1);
    const p=g.attributes.position;
    for(let i=0;i<p.count;i++){
      const x=lerp(x0,x1,p.getX(i)+.5),z=lerp(z0,z1,p.getZ(i)+.5);
      p.setXYZ(i,x,p.getY(i)-depth*.5+s.height(x,z),z);
    }
    g.computeVertexNormals();batch(g,mat,false);
  }
  const stone=[matte('#b2aa96'),matte('#c4b8a1'),matte('#ada99c'),matte('#d5c7af')];
  const timber=[matte('#aa6e43'),matte('#ba7e50'),matte('#c58c5a'),matte('#945d3c')];
  const coal=matte('#435c60'),cream=matte('#f4e3c2'),metal=matte('#38535c');
  const seaGlass=matte('#659995'),coral=matte('#ba735f');

  // Low stone mosaic conforms to the same height field used for walking.
  const mosaicMaterials=new Map();
  const mosaic=(inner,outer,start,length,mat,pattern=false)=>{
    const g=new T.RingGeometry(inner,outer,Math.max(4,Math.ceil(length*25)),Math.ceil((outer-inner)/.14),start,length).rotateX(-Math.PI/2);
    const p=g.attributes.position;
    for(let k=0;k<p.count;k++)p.setY(k,terrainHeight(p.getX(k),p.getZ(k))+.002);
    if(!mosaicMaterials.has(mat))mosaicMaterials.set(mat,new Map());
    const materials=mosaicMaterials.get(mat);
    if(!materials.has(pattern))materials.set(pattern,material(Object.assign(mat.clone(),{
      polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:pattern?-4:-2
    })));
    g.computeVertexNormals();batch(g,materials.get(pattern),false);
  };
  const radius=center.plazaRadius;
  mosaic(0,radius,0,TAU,stone[2]);
  for(let i=0;i<24;i++){
    const a=i*TAU/24;
    mosaic(radius-.37,radius-.075,a+.018,TAU/24-.036,stone[i%2?3:0],true);
    mosaic(.32,2.08,a+.031,TAU/24-.062,i%6===0?coral:i%3===0?seaGlass:stone[1],true);
  }
  mosaic(.19,.32,0,TAU,cream,true);

  for(const s of Object.values(pier)){
    const count=Math.ceil((s.z1-s.z0)/.28);
    for(let i=0;i<count;i++){
      const z0=lerp(s.z0,s.z1,i/count),z1=lerp(s.z0,s.z1,(i+1)/count);
      patch(s,s.x0,s.x1,z0+.008,z1-.008,timber[i%7===0?0:1+i%2],.135);
    }
    for(let z=s.z0+.28;z<s.z1-.2;z+=1.74)for(const x of [s.x0+.24,s.x1-.24]){
      const top=s.height(x,z)-.12;
      box(x,(top-1.24)/2,z,.19,top+1.24,.21,timber[3]);
    }
  }
  for(const {at,posts} of railRuns){
    for(const [h,w] of railBeams)beam(at(0,h),at(1,h),w,timber[h>.5?0:3]);
    for(const [x,y,z] of posts){
      box(x,y,z,.153,.78,.153,timber[3]);
      box(x,y+.414,z,.175,.062,.175,cream);
    }
  }
  for(const s of [terrace.ramp,terrace.top]){
    patch({...s,height:(x,z)=>s.height(x,z)-.024},s.x0,s.x1,s.z0,s.z1,stone[0],.18);
    const nx=Math.ceil((s.x1-s.x0)/.68),nz=Math.ceil((s.z1-s.z0)/.76);
    for(let i=0;i<nx;i++)for(let j=0;j<nz;j++){
      const x0=lerp(s.x0,s.x1,i/nx),x1=lerp(s.x0,s.x1,(i+1)/nx);
      const z0=lerp(s.z0,s.z1,j/nz),z1=lerp(s.z0,s.z1,(j+1)/nz);
      patch(s,x0+.013,x1-.013,z0+.013,z1-.013,stone[(i+3*j)%stone.length],.16);
    }
  }
  for(const [ax,az,bx,bz,s=terrace.top] of stoneEdges){
    const length=Math.hypot(bx-ax,bz-az),n=Math.ceil(length/.72),angle=az===bz?Math.PI/2:0;
    for(let i=0;i<n;i++){
      const t=(i+.5)/n,x=lerp(ax,bx,t),z=lerp(az,bz,t),top=s.height(x,z),bottom=terrainHeight(x,z)-.06;
      const height=top-bottom;if(height<.05)continue;
      for(let layer=0;layer<3;layer++)box(x,bottom+height*(layer+.5)/3,z,.19,height/3,length/n+.002,stone[(i+layer)%3],angle);
    }
  }
  for(const [x,z] of terrace.lamps){
    const y=terrace.top.high;
    const shaftHalf=lampShaft.height/2;
    const group=sightlineGroup('露台灯柱',x,y,z,[
      [0,.18,Math.hypot(.195,.195)],
      [lampShaft.center-shaftHalf,lampShaft.center+shaftHalf,lampShaft.bottom],
      [1.8275,1.9125,Math.hypot(.165,.165)],
      [2.03,2.03,.178],[2.18,2.33,.247]
    ]);
    const trim=material(metal.clone());
    batch(new T.BoxGeometry(.39,.18,.39).translate(0,.09,0),material(stone[0].clone()),true,group.node);
    batch(new T.CylinderGeometry(lampShaft.top,lampShaft.bottom,lampShaft.height,8).translate(0,lampShaft.center,0),trim,true,group.node);
    batch(new T.BoxGeometry(.33,.085,.33).translate(0,1.87,0),trim,true,group.node);
    const bulb=matte('#ffe5a8',{emissive:'#ffb35a',emissiveIntensity:0});
    const ball=new T.Mesh(geometry(new T.IcosahedronGeometry(.178,2)),bulb);ball.position.y=2.03;group.node.add(ball);
    batch(new T.ConeGeometry(.247,.15,6).translate(0,2.255,0),trim,true,group.node);
    const lamp=new T.PointLight('#ffae63',0,6.5,2);lamp.position.set(x,y+2.03,z);root.add(lamp);
    group.bulb=bulb;lamps.push({lamp,group});
  }
  for(const [x,z] of furniture.slice(0,2)){
    const y=terrace.top.high;
    for(const dz of [-.69,.69]){
      box(x,y+.19,z+dz,.42,.38,.12,metal);
      box(x+.22,y+.58,z+dz,.085,.48,.085,metal);
    }
    for(let i=0;i<4;i++)box(x+(i-1.5)*.122,y+benchSeat-.034,z,.106,.068,1.76,timber[i%2+1]);
  }
  for(const center of benchBacks)box(...center,...benchBackSize,timber[0]);
  const bark=[matte('#8f7452'),matte('#a68a61')];
  const leaves=[matte('#4e9672',{side:T.DoubleSide}),matte('#69aa77',{side:T.DoubleSide}),matte('#99bb73',{side:T.DoubleSide})];
  for(const [i,trunk] of trunks.entries()){
    const {r}=trunk,at=t=>trunkAt(trunk,t);
    for(let j=0;j<9;j++){
      const a=new T.Vector3(...at(j/9)),b=new T.Vector3(...at((j+1)/9)),delta=b.clone().sub(a);
      const q=new T.Quaternion().setFromUnitVectors(new T.Vector3(0,1,0),delta.clone().normalize());
      const width=t=>r*(.76-.42*t);
      batch(new T.CylinderGeometry(width((j+1)/9),width(j/9),delta.length()+.026,7)
        .applyQuaternion(q).translate(...a.lerp(b,.5).toArray()),bark[j%4===0?0:1]);
    }
    const crown=new T.Group();crown.position.set(...at(1));root.add(crown);crowns.push(crown);
    const byColor=leaves.map(()=>[]);
    for(let j=0;j<10;j++){
      const a=j*TAU/10+i*.44,length=1.57+(j%3)*.26;
      const verts=[];
      const pt=(t,wide)=>[t*length,Math.sin(t*3.1)*(.61+(j%4)*.11)-t*t*.48-Math.abs(wide)*.25,wide];
      for(let k=0;k<7;k++){
        const t=k/7,u=(k+1)/7,wide=t=>.31*Math.sin(t*Math.PI)**.74;
        for(const side of [-1,1])verts.push(...pt(t,0),...pt(t,side*wide(t)),...pt(u,side*wide(u)),
          ...pt(t,0),...pt(u,side*wide(u)),...pt(u,0));
      }
      const leaf=new T.BufferGeometry();leaf.setAttribute('position',new T.Float32BufferAttribute(verts,3));
      leaf.computeVertexNormals();leaf.rotateY(a);byColor[j%3].push(leaf);
    }
    for(const [i,parts] of byColor.entries()){
      const mesh=new T.Mesh(geometry(mergeGeometries(parts)),leaves[i]);
      mesh.castShadow=true;crown.add(mesh);parts.forEach(g=>g.dispose());
    }
  }
  for(const [i,[x,z,tint]] of umbrellas.entries()){
    const y=terrainHeight(x,z),cloth=matte(tint,{side:T.DoubleSide});
    const group=sightlineGroup('遮阳伞杆',x,y,z,[[0,umbrellaPole,.067]]);
    batch(new T.CylinderGeometry(.045,.067,umbrellaPole,8).translate(0,umbrellaPole/2,0),material(cream.clone()),true,group.node);
    for(const [j,panel] of canopies[i].entries()){
      const g=new T.BufferGeometry();
      g.setAttribute('position',new T.Float32BufferAttribute(panel.flatMap(p=>p.toArray()),3));
      g.computeVertexNormals();batch(g,j%2?cream:cloth);
    }
    const [cx,cz]=furniture[i+2],cy=terrainHeight(cx,cz);
    for(const dz of [-.58,.58])box(cx,cy+.13,cz+dz,.61,.26,.074,timber[0]);
    box(cx,cy+.28,cz+.22,.58,.08,.94,cloth);
    const back=new T.BoxGeometry(.58,.08,.64).rotateX(.53).translate(cx,cy+.452,cz-.48);
    batch(back,cloth);
  }
  for(const [i,[x,z,r]] of rocks.entries()){
    batch(new T.DodecahedronGeometry(r,0).scale(1.12,.74,.93).rotateY(i*1.33)
      .translate(x,terrainHeight(x,z)+r*.3,z),stone[i%3]);
  }
  for(const {mat,cast,parent,parts} of batches.values()){
    const mesh=new T.Mesh(geometry(mergeGeometries(parts)),mat);
    mesh.castShadow=cast;mesh.receiveShadow=true;parent.add(mesh);parts.forEach(g=>g.dispose());
  }
  const moodLights=[.65,2.9,14];
  let current;
  scene.add(root);scene.fog=fog;
  return {root,sampleSupport,sampleCeiling,resolveCollisions,clipCamera,updateSightlineFade,update(time,lightDir,mood){
    if(current!==mood){
      current=mood;
      const colors=palette[mood]||palette.sky;
      for(const [i,key] of ['horizon','zenith','sun','deep','shallows','foam'].entries())uniforms[key].value.set(colors[i]);
      fog.color.set(colors[6]).lerp(uniforms.horizon.value,.80);
      uniforms.night.value=colors[7];
      const level=mood==='night'?2:mood==='warm'?1:0;
      bulbGlow=[.08,1.55,2.8][level];
      for(const {lamp,group} of lamps){lamp.intensity=moodLights[level];group.bulb.emissiveIntensity=bulbGlow*group.opacity;}
    }
    uniforms.time.value=time;
    uniforms.lightDir.value.copy(lightDir);
    for(const [i,crown] of crowns.entries()){
      crown.rotation.x=.042*Math.sin(time*1.52+i*1.61);crown.rotation.z=.06*Math.sin(time*1.83+i*.85);
    }
  },dispose(){
    for(const group of sightlineGroups)setSightlineOpacity(group,1);
    root.removeFromParent();scene.fog=previousFog;
    for(const g of ownedGeometries)g.dispose();
    for(const m of ownedMaterials)m.dispose();
  }};
}
