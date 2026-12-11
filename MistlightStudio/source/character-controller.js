import * as T from 'three';
import {coastPoint,createPlaygroundMap,islandLayout} from './playground-map.js';

const {clamp,damp,lerp,smoothstep}=T.MathUtils;
const $=id=>document.getElementById(id);
const sides=['左','右'];
const limbs=['肩','肘','腕','髋','膝','踝'];
const jointNames=['腰','胸','头',...sides.flatMap(side=>limbs.map(limb=>side+limb))];
const inputKeys=new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','ShiftLeft','ShiftRight','Space','KeyR']);
const editable='input,textarea,select,[contenteditable]:not([contenteditable="false"]),dialog[open]';
const movementBlocked=(target=document.activeElement)=>target?.closest?.(editable)||document.querySelector('dialog[open]');
const jumpBlocked='button,a,summary,[role="button"],'+editable;
const xAxis=new T.Vector3(1,0,0);
const zAxis=new T.Vector3(0,0,1);
const up=new T.Vector3(0,1,0);
const turnStepTime=.30;
const angleDelta=(angle,target)=>Math.atan2(Math.sin(target-angle),Math.cos(target-angle));
const turnTowards=(angle,target,dt)=>angle+angleDelta(angle,target)*(1-Math.exp(-18*dt));

export function canWalk(it){
  return !!it?.figure&&!!it.ground&&jointNames.every(name=>it.rest.has(it.joints?.[name]));
}

function createGait(it){
  const delta=new T.Quaternion(),rotation=new T.Euler(),waist=it.joints['腰'];
  const armSign=it.native?-1:1,soleDepth=it.native?.084:.105;
  const legs=sides.map(side=>{
    const hip=it.joints[side+'髋'],knee=it.joints[side+'膝'],foot=it.joints[side+'踝'];
    const shoulder=it.joints[side+'肩'],elbow=it.joints[side+'肘'],hand=it.joints[side+'腕'];
    const hipRest=it.rest.get(hip),kneeRest=it.rest.get(knee),footRest=it.rest.get(foot);
    const shoulderRest=it.rest.get(shoulder),elbowRest=it.rest.get(elbow),handRest=it.rest.get(hand);
    const upperRest=knee.position.clone().applyQuaternion(hipRest).normalize();
    const lowerRest=foot.position.clone().applyQuaternion(kneeRest).normalize();
    const armAxis=xAxis.clone().applyQuaternion(shoulderRest.clone().invert());
    const wristAxis=armAxis.clone().applyQuaternion(elbowRest.clone().invert());
    return {side,hip,knee,foot,shoulder,elbow,hand,hipRest,kneeRest,footRest,shoulderRest,elbowRest,handRest,
      upperRest,lowerRest,armAxis,wristAxis,a:knee.position.length(),b:foot.position.length(),
      center:new T.Vector3(),target:new T.Vector3(),roll:new T.Vector3(),
      footprint:new T.Vector3(),anchor:new T.Vector3(),heading:0,anchorHeading:0,planted:false};
  });
  const legLength=legs.reduce((sum,{a,b})=>sum+a+b,0)/2;
  const scale=new T.Vector3(),waistInverse=new T.Matrix4(),waistQInverse=new T.Quaternion();
  const aim=new T.Vector3(),pole=new T.Vector3(),upper=new T.Vector3(),lower=new T.Vector3();
  const footRotation=new T.Quaternion(),parentInverse=new T.Quaternion();
  const figure=it.figure,figureInverse=new T.Matrix4(),placement=new T.Vector3();
  let moving=0,running=0,air=0,phase=0,landingTime=.24,landingSpeed=0;
  let previousSpeed=0,accel=0,bank=0,breathTime=0,firstStep=0,turnBalance=0,walking=false;
  function rotate(name,x=0,y=0,z=0){
    const bone=it.joints[name];
    bone.quaternion.copy(it.rest.get(bone)).multiply(delta.setFromEuler(rotation.set(x,y,z,'YXZ')));
  }
  function solveLeg(leg){
    const {hip,knee,foot,a,b,hipRest,kneeRest,footRest,upperRest,lowerRest}=leg;
    aim.copy(leg.target).applyMatrix4(waistInverse).sub(hip.position);
    const distance=clamp(aim.length(),Math.abs(a-b)+.0001,a+b-.0001);
    aim.normalize();
    pole.copy(zAxis).applyQuaternion(waistQInverse).addScaledVector(aim,-pole.dot(aim)).normalize();
    const cosHip=clamp((a*a+distance*distance-b*b)/(2*a*distance),-1,1);
    upper.copy(aim).multiplyScalar(cosHip).addScaledVector(pole,Math.sqrt(1-cosHip*cosHip));
    hip.quaternion.copy(delta.setFromUnitVectors(upperRest,upper)).multiply(hipRest);
    lower.copy(aim).multiplyScalar(distance).addScaledVector(upper,-a).normalize()
      .applyQuaternion(parentInverse.copy(hip.quaternion).invert());
    knee.quaternion.copy(delta.setFromUnitVectors(lowerRest,lower)).multiply(kneeRest);
    footRotation.setFromAxisAngle(xAxis,leg.pitch).multiply(footRest)
      .premultiply(delta.setFromAxisAngle(up,leg.yaw));
    foot.quaternion.copy(waist.quaternion).multiply(hip.quaternion).multiply(knee.quaternion).invert().multiply(footRotation);
  }
  function update(dt,speed,sprinting,grounded,vertical,landed,heading,alignment=1,turn=null,turnRate=0){
    moving=damp(moving,smoothstep(speed,0,1.45)*alignment,alignment<1?24:11,dt);
    running=damp(running,sprinting?smoothstep(speed,2.35,4.8)*alignment:0,10,dt);
    const stride=moving>.9999?1:moving;
    const run=running>.9999?1:running;
    accel=damp(accel,dt?clamp((speed-previousSpeed)/dt,-9,8):0,7,dt);previousSpeed=speed;
    bank=damp(bank,clamp(-turnRate*.021,-.19,.19)*stride,7,dt);
    turnBalance=damp(turnBalance,turn?1:0,turn?22:12,dt);
    air=damp(air,grounded?0:1,grounded?15:11,dt);
    if(landed){landingSpeed=Math.min(landed,8);landingTime=0;}
    const impact=landingSpeed*.023*Math.sin(Math.PI*landingTime/.24)**2;
    landingTime=Math.min(.24,landingTime+dt);
    breathTime+=dt;
    const breathe=Math.sin(breathTime*2.45),idle=(1-stride)*(1-air);
    const figureScale=figure.getWorldScale(scale).z;
    figureInverse.copy(figure.matrixWorld).invert();
    const travel=legLength*lerp(.78,1.12,run);
    const duty=lerp(.5,.42,run);
    const contact=grounded&&!turn;
    const stepping=contact&&(speed>=.015||moving>=.025);
    if(stepping&&!walking){
      // Start from the standing footprints, transferring weight over a shorter first step.
      const leftZ=placement.copy(legs[0].footprint).applyMatrix4(figureInverse).z;
      const rightZ=placement.copy(legs[1].footprint).applyMatrix4(figureInverse).z;
      phase=rightZ>leftZ+.02?.5:0;
      firstStep=.5;
    }
    walking=stepping;
    const phaseTravel=travel*(firstStep>0?.63:1);
    const advance=dt*speed*alignment/(2*phaseTravel*figureScale);
    phase=(phase+advance)%1;
    firstStep=walking?Math.max(0,firstStep-advance):0;
    const angle=phase*2*Math.PI,cycle=stride*(1-air),twist=Math.cos(angle)*cycle;
    const rising=smoothstep(vertical,-1,4),shortStep=turn?Math.sin(Math.PI*turn.elapsed/turnStepTime)**2:0;
    const yaw=-armSign*twist*lerp(.11,.19,run);
    const roll=armSign*Math.sin(angle)*cycle*.040+idle*.014*Math.sin(breathTime*1.6);
    const pitch=.026*cycle+.030*run*cycle-.024*air+.010*idle*breathe;
    const lean=cycle*(.045+.16*run)+.008*accel;
    rotate('腰',pitch,yaw,roll);
    rotate('胸',lean+impact*.9+.017*idle*breathe,-yaw*1.8,bank-roll*1.5);
    rotate('头',-(pitch+lean)*.55-impact*.45+.008*idle*breathe,yaw*.50+bank*.36,-bank*.68+roll*.34);
    waist.updateMatrix();
    waistInverse.copy(waist.matrix).invert();waistQInverse.copy(waist.quaternion).invert();

    let soleY=-Infinity;
    for(const [i,leg] of legs.entries()){
      const u=(phase+i*.5)%1,planted=u<duty,t=planted?u/duty:(u-duty)/(1-duty);
      const blend=t*t*(3-2*t),swing=Math.sin(Math.PI*t)**2;
      const heel=planted?1-smoothstep(t,0,.26):smoothstep(t,.58,1);
      const toe=planted?smoothstep(t,.49,1):1-smoothstep(t,0,.52);
      const step=turn&&leg.side!==turn.side?shortStep:0;
      leg.pitch=cycle*(toe*lerp(.25,.37,run)-heel*lerp(.16,.19,run))+.17*air+.14*step;
      leg.lift=(planted?0:legLength*lerp(.11,.19,run)*swing)*cycle+air*(.10+.07*rising+i*.035)+.12*step;
      leg.bend=.105+cycle*(planted?.14*(heel+toe):.14*(heel+toe)+.65*swing)+.35*air;
      leg.center.copy(leg.hip.position).applyMatrix4(waist.matrix);
      const restX=leg.hip.position.x*waist.scale.x,restZ=leg.knee.position.z+leg.foot.position.z;
      if(!contact){
        const z=travel*(planted?duty-2*u:2*blend-duty-2*(1-duty)*t);
        leg.footprint.set(restX,0,restZ+z*cycle+air*(.045+.10*rising-i*.09)).applyMatrix4(figure.matrixWorld);
        leg.heading=heading;
      }
      else if(stepping&&planted&&!leg.planted){
        // Sample the touchdown at the phase boundary, including any travel since it.
        leg.footprint.set(restX,0,restZ+travel*duty*cycle-2*phaseTravel*u).applyMatrix4(figure.matrixWorld);
        leg.heading=heading;
      }
      else if(stepping&&!planted){
        if(leg.planted){
          leg.anchor.copy(leg.footprint);
          leg.anchorHeading=leg.heading;
        }
        const landing=restZ+(travel*duty+2*phaseTravel*(1-u))*cycle;
        placement.set(restX,0,landing).applyMatrix4(figure.matrixWorld);
        leg.footprint.copy(leg.anchor).lerp(placement,blend);
        leg.heading=leg.anchorHeading+angleDelta(leg.anchorHeading,heading)*blend;
      }
      leg.planted=!stepping||planted;
      // A planted footprint stays in world space as the figure translates and turns.
      leg.target.copy(leg.footprint).applyMatrix4(figureInverse);
      leg.yaw=angleDelta(heading,leg.heading);
      // Roll around the heel or forefoot in the same flat-foot footprint.
      const pivotZ=leg.pitch<0?-.07:.11;
      leg.roll.set(0,-soleDepth,pivotZ).applyAxisAngle(xAxis,leg.pitch).applyAxisAngle(up,leg.yaw);
      leg.target.x+=Math.sin(leg.yaw)*pivotZ-leg.roll.x;
      leg.target.z+=Math.cos(leg.yaw)*pivotZ-leg.roll.z;
      const dx=leg.target.x-leg.center.x,dz=leg.target.z-leg.center.z;
      const reach=leg.a*leg.a+leg.b*leg.b+2*leg.a*leg.b*Math.cos(leg.bend);
      const down=Math.sqrt(Math.max(.01,reach-dx*dx-dz*dz));
      const requiredY=leg.center.y-down+leg.roll.y-leg.lift;
      const overlap=Math.max(0,.018-Math.abs(soleY-requiredY));
      soleY=Math.max(soleY,requiredY)+overlap*overlap/.072;
      const sign=armSign*(i?-1:1),armPhase=angle+i*Math.PI;
      const swingArm=Math.cos(armPhase-.12);
      const arm=swingArm*lerp(.27,.51,run)*cycle-air*(.56+.20*rising)-impact*.55;
      // Give the skirt clearance as the arms balance the short pivot step.
      const spread=(it.native?.036:.32)+cycle*lerp(.087,.16,run)+.12*air+.007*idle*breathe+.17*turnBalance;
      leg.shoulder.quaternion.copy(delta.setFromAxisAngle(zAxis,sign*spread)).multiply(leg.shoulderRest)
        .premultiply(delta.setFromAxisAngle(xAxis,arm+.018*idle*breathe));
      const flex=.045+cycle*(.10+.14*(1-Math.cos(armPhase-.39))*.5+.55*run)+.29*air;
      leg.elbow.quaternion.copy(delta.setFromAxisAngle(leg.armAxis,-flex)).multiply(leg.elbowRest);
      leg.hand.quaternion.copy(delta.setFromAxisAngle(leg.wristAxis,cycle*.09*Math.cos(armPhase-.64)-air*.08))
        .multiply(leg.handRest);
    }
    soleY+=impact;
    for(const leg of legs){
      leg.target.y=soleY+leg.lift-leg.roll.y;
      solveLeg(leg);
    }
    it.ground(soleY);
    it.updateSkirt?.(.003*Math.sin(angle-.45)*cycle);
  }
  return {update,reset(heading){
    moving=running=air=phase=landingSpeed=previousSpeed=accel=bank=breathTime=firstStep=0;landingTime=.24;
    walking=false;turnBalance=0;
    figure.updateWorldMatrix(true,false);
    for(const leg of legs){
      leg.footprint.set(leg.hip.position.x*waist.scale.x,0,leg.knee.position.z+leg.foot.position.z)
        .applyMatrix4(figure.matrixWorld);
      leg.heading=heading;
      leg.planted=true;
    }
    update(0,0,false,true,0,0,heading);
  }};
}

function createRadar(){
  const canvas=$('miniMapCanvas'),ctx=canvas.getContext('2d'),size=canvas.width;
  const plate=document.createElement('canvas');plate.width=plate.height=size;
  const ink=plate.getContext('2d'),scale=size/54;
  const horizontal=x=>size*.5+x*scale,vertical=z=>size*.54+z*scale;
  const {coast,pier,terrace,palms,umbrellas,rocks,center}=islandLayout;
  const gradient=ink.createLinearGradient(0,0,size,size);
  gradient.addColorStop(0,'#1b5d75');gradient.addColorStop(1,'#11364d');ink.fillStyle=gradient;ink.fillRect(0,0,size,size);
  ink.strokeStyle='#b4f4ef26';ink.lineWidth=.65;
  for(let i=-20;i<=20;i+=5){
    ink.beginPath();ink.moveTo(horizontal(i),0);ink.lineTo(horizontal(i),size);
    ink.moveTo(0,vertical(i));ink.lineTo(size,vertical(i));ink.stroke();
  }
  function shoreline(radius,color){
    ink.beginPath();
    for(let i=0;i<=96;i++){
      const [x,z]=coastPoint(i*Math.PI/48,radius);
      if(i===0)ink.moveTo(horizontal(x),vertical(z));else ink.lineTo(horizontal(x),vertical(z));
    }
    ink.closePath();ink.fillStyle=color;ink.fill();
  }
  shoreline(coast.limit+.013,'#80d5ca');
  shoreline(.96,'#ead8aa');
  function landmark(r,color){
    ink.fillStyle=color;ink.fillRect(horizontal(r.x0),vertical(r.z0),(r.x1-r.x0)*scale,(r.z1-r.z0)*scale);
  }
  function dot(c,x,z,r,fill,stroke){
    c.beginPath();c.arc(horizontal(x),vertical(z),r,0,2*Math.PI);c.fillStyle=fill;c.fill();
    if(stroke){c.strokeStyle=stroke;c.stroke();}
  }
  dot(ink,...islandLayout.spawn,center.plazaRadius*scale,'#d3bea1','#8b8778');
  for(const r of Object.values(pier))landmark(r,'#9c643e');
  landmark(terrace.ramp,'#b0a493');landmark(terrace.top,'#888c86');
  for(const [x,z,r] of rocks)dot(ink,x,z,Math.max(1.25,r*scale),'#8c897e');
  for(const [x,z] of palms)dot(ink,x,z,3.3,'#438769','#eef1b9');
  for(const [x,z,tint] of umbrellas)dot(ink,x,z,3.7,tint,'#fff0dd');
  ink.textAlign='center';ink.textBaseline='middle';ink.font='bold 10px system-ui';
  ink.fillStyle='#e5ffff';ink.fillText('N',size-14,13);
  ink.beginPath();ink.moveTo(size-14,21);ink.lineTo(size-17,26);ink.lineTo(size-11,26);ink.fill();
  const facing=new T.Vector3(),view=new T.Vector3();
  const regionLabel=$('walkRegion'),readout=$('walkCoordinates');
  let previousRegion='',previousReadout='';
  return (camera,node,region,mode)=>{
    camera.getWorldDirection(view);
    node.getWorldDirection(facing);
    const azimuth=Math.atan2(view.z,view.x);
    const half=Math.atan(Math.tan(T.MathUtils.degToRad(camera.getEffectiveFOV()/2))*camera.aspect);
    const {x,y,z}=node.position;
    const px=horizontal(x),pz=vertical(z);
    // Reduce only the radius near the map edge, preserving the horizontal FOV.
    let reach=52;
    for(const [angle,dx,dz] of [[0,size-px-1,Infinity],[Math.PI,px-1,Infinity],
      [Math.PI/2,Infinity,size-pz-1],[-Math.PI/2,Infinity,pz-1]]){
      const delta=Math.abs(Math.atan2(Math.sin(angle-azimuth),Math.cos(angle-azimuth)));
      reach=Math.min(reach,Math.min(dx,dz)/Math.max(.001,Math.cos(Math.max(0,delta-half))));
    }
    ctx.drawImage(plate,0,0);
    ctx.beginPath();ctx.moveTo(px,pz);ctx.arc(px,pz,Math.max(0,reach),azimuth-half,azimuth+half);ctx.closePath();
    ctx.fillStyle='#fcffff4a';ctx.fill();ctx.strokeStyle='#ffffffb8';ctx.lineWidth=.65;ctx.stroke();
    ctx.save();ctx.translate(px,pz);ctx.rotate(Math.atan2(facing.z,facing.x));
    ctx.beginPath();ctx.moveTo(11,0);ctx.lineTo(1,-3.8);ctx.lineTo(1,3.8);ctx.closePath();
    ctx.fillStyle='#1c5161';ctx.strokeStyle='#f4fff6';ctx.lineWidth=1.1;ctx.fill();ctx.stroke();ctx.restore();
    ctx.lineWidth=1.5;dot(ctx,x,z,3.9,'#ff825d','#fff7e4');
    const line=`X ${x.toFixed(1)} · Z ${z.toFixed(1)} · Y ${y.toFixed(2)} · ${mode}`;
    if(previousRegion!==region){previousRegion=region;regionLabel.textContent=region;}
    if(previousReadout!==line){previousReadout=line;readout.textContent=line;}
  };
}

export function createCharacterController(canvas,camera,controls){
  const keys=new Set(),touch=new Map(),direction=new T.Vector3(),right=new T.Vector3(),wish=new T.Vector3(),target=new T.Vector3();
  const offset=new T.Vector3(),paintRadar=createRadar();
  const orbit=camera.clone();
  const head=new T.Vector3(),aim=new T.Vector3(),ankle=new T.Vector3(),sole=new T.Vector3();
  const figureScale=new T.Vector3(),turnContact=new T.Vector3(),turnOffset=new T.Vector3();
  const soleReach=[0,.15,-.07];
  let session;
  function clearInput(){keys.clear();touch.clear();if(session)session.jumpQueued=false;}
  function consumeDamping(){
    const enabled=controls.enableDamping;
    controls.enableDamping=false;controls.update(0);controls.enableDamping=enabled;
  }
  function reset(){
    if(!session)return;
    const {node,map,velocity,chestHeight}=session,[x,z]=islandLayout.spawn;
    const support=map.sampleSupport(x,z,Infinity);
    node.position.set(x,support.height,z);node.rotation.y=Math.PI;
    velocity.set(0,0,0);Object.assign(session,{grounded:true,vertical:0,slopeLift:0,turn:null,region:support.region,
      mode:'站立',jumpQueued:false,cameraDistance:Infinity});
    session.gait.reset(node.rotation.y);
    controls.target.set(x,node.position.y+chestHeight,z);
    orbit.position.copy(controls.target).add(offset.set(0,2.03,6.25));
    controls.update(0);followCamera(0);
    canvas.focus({preventScroll:true});
  }
  function followCamera(dt){
    const {map}=session,at=controls.target;
    offset.copy(orbit.position);
    const floor=map.sampleSupport(offset.x,offset.z,Infinity).height;
    offset.y=Math.max(offset.y,Math.max(islandLayout.coast.water,floor)+.31);
    const limit=map.clipCamera(at,offset);
    const prior=session.cameraDistance;
    const distance=Number.isFinite(prior)?damp(prior,limit,limit<prior?32:5,dt):limit;
    // Keep the distance continuous when an obstruction enters or leaves the camera path.
    session.cameraDistance=Number.isFinite(prior)?clamp(distance,prior-6*dt,prior+5*dt):distance;
    offset.sub(at);
    camera.position.copy(offset).setLength(session.cameraDistance).add(at);
    session.it.joints['头'].getWorldPosition(head);head.y+=.10;
    aim.copy(at).lerp(head,1-smoothstep(session.cameraDistance,.95,2));
    camera.lookAt(aim);camera.updateMatrixWorld(true);
    map.updateSightlineFade(head,camera.position,dt);
  }
  function ceilingAt(s){
    const p=s.node.position;
    s.it.joints['头'].getWorldPosition(head);
    return s.map.sampleCeiling(head.x,head.z,p.y)-s.charHeight;
  }
  function followSlope(s,dt){
    const {node,it,map}=s,p=node.position;
    const center=map.sampleSupport(p.x,p.z,p.y);
    const soleDepth=.084*it.figure.getWorldScale(figureScale).y;
    let highest=center.height,needed=0,onSlope=center.slope;
    for(const side of sides){
      const foot=it.joints[side+'踝'];
      foot.getWorldPosition(ankle);
      for(const reach of soleReach){
        const point=reach?sole.set(0,-.08,reach).applyMatrix4(foot.matrixWorld):ankle;
        const support=map.sampleSupport(point.x,point.z,p.y);
        if(!support)continue;
        onSlope||=support.slope;
        highest=Math.max(highest,support.height);
        needed=Math.max(needed,support.height-point.y+(reach?0:soleDepth));
      }
    }
    const lift=onSlope?Math.min(highest-center.height,needed)+.005:0;
    s.slopeLift=Math.max(lift,damp(s.slopeLift,lift,28,dt));
    p.y+=s.slopeLift;
  }
  function holdTurnContact(s,dt){
    const p=s.node.position;
    const {contact,side,elapsed}=s.turn;
    s.it.joints[side+'踝'].getWorldPosition(ankle);
    // Pivot around the support foot as the short step settles and releases.
    turnOffset.subVectors(contact,ankle).setY(0)
      .multiplyScalar(1-smoothstep(elapsed,.21,turnStepTime)).clampLength(0,9*dt);
    const move=s.map.resolveCollisions(p.x+turnOffset.x,p.z+turnOffset.z,p.y);
    p.x=move.x;p.z=move.z;
  }
  document.addEventListener('keydown',e=>{
    if(!session||e.defaultPrevented||!inputKeys.has(e.code)||movementBlocked(e.target)||movementBlocked())return;
    if(e.code==='Space'&&(e.target?.closest?.(jumpBlocked)||document.activeElement?.closest(jumpBlocked)||
      document.querySelector('details.pop[open]')))return;
    e.preventDefault();
    if(e.code==='Space'){if(!e.repeat&&session.grounded)session.jumpQueued=true;return;}
    if(e.code==='KeyR'){if(!e.repeat){clearInput();consumeDamping();reset();}return;}
    keys.add(e.code);
  });
  document.addEventListener('keyup',e=>keys.delete(e.code));
  document.addEventListener('focusin',e=>{if(movementBlocked(e.target))clearInput();});
  document.addEventListener('visibilitychange',clearInput);
  window.addEventListener('blur',clearInput);
  for(const button of $('walkHud').querySelectorAll('[data-walk-key]')){
    button.addEventListener('pointerdown',e=>{
      if(!session||e.button!==0||movementBlocked())return;
      e.preventDefault();
      button.setPointerCapture(e.pointerId);
      const key=button.dataset.walkKey;
      if(key==='Space'){if(session.grounded)session.jumpQueued=true;}
      else touch.set(e.pointerId,key);
    });
    for(const event of ['pointerup','pointercancel','lostpointercapture']){
      button.addEventListener(event,e=>touch.delete(e.pointerId));
    }
  }

  return {
    get session(){return session;},
    enter(slot){
      const it=slot.current,root=slot.root;
      const saved={
        rootPos:root.position.clone(),rootQuat:root.quaternion.clone(),figurePos:it.figure.position.clone(),
        bonePositions:it.bones.map(b=>b.position.clone()),boneQuats:it.bones.map(b=>b.quaternion.clone()),
        poseOffsets:it.poseOffsets,parent:root.parent,camPos:camera.position.clone(),camQuat:camera.quaternion.clone(),
        camTarget:controls.target.clone(),autoRotate:controls.autoRotate,enablePan:controls.enablePan,enabled:controls.enabled,
        minDistance:controls.minDistance,maxDistance:controls.maxDistance,maxPolarAngle:controls.maxPolarAngle
      };
      const map=createPlaygroundMap(slot.scene),node=new T.Group();
      node.name='漫步移动节点';slot.scene.add(node);node.add(root);
      root.position.set(0,0,0);root.quaternion.identity();it.figure.position.set(0,0,0);
      if(it.poseOffsets){
        for(const b of it.bones){
          const translation=it.poseOffsets[b.name];
          if(translation)b.position.sub(offset.fromArray(translation));
        }
        it.poseOffsets=null;
      }
      for(const [bone,q] of it.rest)bone.quaternion.copy(q);
      it.ground();
      const chestHeight=it.joints['胸'].getWorldPosition(target).y+.13;
      const gait=createGait(it);
      gait.reset(node.rotation.y);
      root.updateMatrixWorld(true);
      const footY=node.getWorldPosition(offset).y;
      const boneEstimate=it.joints['头'].getWorldPosition(head).y-footY+.19*it.figure.getWorldScale(figureScale).y;
      let actualMeshMaxY=-Infinity;
      root.traverseVisible(mesh=>{
        const geometry=mesh.geometry,position=geometry?.attributes.position;
        if(!mesh.isMesh||!position||mesh.userData.isOutline||mesh.userData.isBrowOverlay)return;
        const materials=Array.isArray(mesh.material)?mesh.material:[mesh.material];
        if(materials.every(material=>!material.visible)||geometry.index?.count===0)return;
        // Match the native renderer's detached skin binding before reading posed vertices.
        if(it.native&&mesh.isSkinnedMesh&&mesh.bindMode===T.DetachedBindMode)mesh.onBeforeRender();
        for(let i=0;i<position.count;i++){
          const y=mesh.getVertexPosition(i,sole).applyMatrix4(mesh.matrixWorld).y;
          actualMeshMaxY=Math.max(actualMeshMaxY,y);
        }
      });
      const charHeight=Math.max(boneEstimate,actualMeshMaxY-footY)+.08;
      session={slot,it,saved,map,node,charHeight,chestHeight,gait,velocity:new T.Vector3()};
      controls.autoRotate=false;controls.enablePan=false;controls.enabled=true;controls.minDistance=2.7;controls.maxDistance=12;
      controls.maxPolarAngle=Math.PI*.485;
      orbit.copy(camera);controls.object=orbit;consumeDamping();
      clearInput();reset();
    },
    exit(){
      if(!session)return;
      const {slot,it,saved,map,node}=session;
      const root=slot.root;
      session=null;clearInput();consumeDamping();
      controls.object=camera;
      saved.parent.add(root);node.removeFromParent();map.dispose();
      root.position.copy(saved.rootPos);root.quaternion.copy(saved.rootQuat);it.figure.position.copy(saved.figurePos);
      for(const [i,b] of it.bones.entries()){b.position.copy(saved.bonePositions[i]);b.quaternion.copy(saved.boneQuats[i]);}
      it.poseOffsets=saved.poseOffsets;
      root.updateWorldMatrix(true,true);
      it.updateSkirt?.(0);
      camera.position.copy(saved.camPos);camera.quaternion.copy(saved.camQuat);controls.target.copy(saved.camTarget);
      const {autoRotate,enablePan,enabled,minDistance,maxDistance,maxPolarAngle}=saved;
      Object.assign(controls,{autoRotate,enablePan,enabled,minDistance,maxDistance,maxPolarAngle});
      camera.updateMatrixWorld(true);
    },
    reset(){if(session){clearInput();consumeDamping();reset();}},
    update(dt){
      const s=session,{node,map,velocity}=s,p=node.position;
      if(movementBlocked())clearInput();
      dt=clamp(dt,0,.25);
      const pressed=new Set([...keys,...touch.values()]);
      const held=(a,b)=>Number(pressed.has(a)||pressed.has(b));
      const forward=held('KeyW','ArrowUp')-held('KeyS','ArrowDown');
      const sideways=held('KeyD','ArrowRight')-held('KeyA','ArrowLeft');
      direction.subVectors(controls.target,orbit.position).setY(0).normalize();
      right.crossVectors(direction,up);
      wish.copy(direction).multiplyScalar(forward).addScaledVector(right,sideways).normalize();
      const sprinting=!!(held('ShiftLeft','ShiftRight')&&(forward||sideways));
      const steering=forward||sideways;
      const facing=wish.x*Math.sin(node.rotation.y)+wish.z*Math.cos(node.rotation.y);
      if(s.jumpQueued){s.jumpQueued=false;if(s.grounded){s.vertical=4.35;s.grounded=false;s.slopeLift=0;}}
      const turning=s.grounded&&steering&&facing<.4;
      if(!s.grounded||!steering||s.turn?.elapsed>=turnStepTime)s.turn=null;
      if(turning&&!s.turn&&velocity.lengthSq()>.25){
        const left=s.it.joints['左踝'],right=s.it.joints['右踝'];
        left.getWorldPosition(ankle);right.getWorldPosition(sole);
        const leftPlanted=ankle.y<=sole.y;
        s.turn={side:leftPlanted?'左':'右',contact:turnContact.copy(leftPlanted?ankle:sole),elapsed:0};
      }
      if(s.turn)s.turn.elapsed=Math.min(turnStepTime,s.turn.elapsed+dt);
      const align=steering?smoothstep(facing,.4,.94):1;
      const alignment=s.turn?align*smoothstep(s.turn.elapsed,.21,turnStepTime):align;
      const speed=(sprinting?5:2.35)*(s.grounded?alignment:1);
      if(s.grounded)p.y-=s.slopeLift;
      let landed=0;
      const startX=p.x,startZ=p.z;
      const steps=Math.max(1,Math.ceil(dt*120)),step=dt/steps;
      for(let i=0;i<steps;i++){
        const drag=s.grounded?(turning?36:13):6.4;
        velocity.x=damp(velocity.x,wish.x*speed,drag,step);velocity.z=damp(velocity.z,wish.z*speed,drag,step);
        const move=map.resolveCollisions(p.x+velocity.x*step,p.z+velocity.z*step,p.y);
        p.x=move.x;p.z=move.z;
        const support=map.sampleSupport(p.x,p.z,p.y,s.grounded?.45:.04);
        if(s.grounded&&support&&support.height>=p.y-.15){
          p.y=support.height;s.region=support.region;continue;
        }
        s.grounded=false;
        const nextY=p.y+(s.vertical-5.75*step)*step;
        const ceiling=s.vertical>0?ceilingAt(s):Infinity;
        p.y=Math.min(nextY,Math.max(p.y,ceiling));s.vertical-=11.5*step;
        if(p.y<nextY)s.vertical=0;
        if(s.vertical<=0&&support&&p.y<=support.height){
          p.y=support.height;landed=-s.vertical;s.vertical=0;s.grounded=true;s.region=support.region;
        }
      }
      if(!s.grounded){
        const support=map.sampleSupport(p.x,p.z,p.y);
        if(support)s.region=support.region;
      }
      const actual=dt?Math.hypot(p.x-startX,p.z-startZ)/dt:0;
      const previousYaw=node.rotation.y;
      if(s.grounded&&steering){
        const turnRate=s.turn?smoothstep(s.turn.elapsed,.035,.10):1;
        node.rotation.y=turnTowards(node.rotation.y,Math.atan2(wish.x,wish.z),dt*turnRate);
      }
      else if(actual>.09)node.rotation.y=turnTowards(node.rotation.y,Math.atan2(p.x-startX,p.z-startZ),dt);
      const yawDelta=node.rotation.y-previousYaw;
      const yawRate=dt?Math.atan2(Math.sin(yawDelta),Math.cos(yawDelta))/dt:0;
      s.mode=!s.grounded?'跳跃':actual<.12?'站立':sprinting&&actual>2.45?'奔跑':'行走';
      s.gait.update(dt,actual,sprinting,s.grounded,s.vertical,landed,node.rotation.y,
        s.grounded?alignment:1,s.grounded?s.turn:null,yawRate);
      if(s.grounded){
        if(s.turn)holdTurnContact(s,dt);
        followSlope(s,dt);
      }
      else{
        const ceiling=ceilingAt(s);
        if(p.y>ceiling){
          const support=map.sampleSupport(p.x,p.z,p.y,.04);
          p.y=Math.max(ceiling,support?.height??-Infinity);
          s.vertical=Math.min(0,s.vertical);
        }
        s.slopeLift=0;
      }
      target.set(p.x,p.y+s.chestHeight,p.z);
      target.y=damp(controls.target.y,target.y,15,dt);
      orbit.position.add(offset.subVectors(target,controls.target));controls.target.copy(target);
      controls.update(dt);
      followCamera(dt);
    },
    paint(){const {node,region,mode}=session;paintRadar(camera,node,region,mode);}
  };
}
