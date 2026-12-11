import * as T from 'three';
const v=()=>new T.Vector3();
function steer(joint,tip,target){
  joint.updateWorldMatrix(true,true);
  const at=joint.getWorldPosition(v()),a=tip.getWorldPosition(v()).sub(at),b=target.clone().sub(at);
  if(a.lengthSq()<1e-8||b.lengthSq()<1e-8)return;
  const d=new T.Quaternion().setFromUnitVectors(a.normalize(),b.normalize());
  const parent=joint.parent.getWorldQuaternion(new T.Quaternion());
  joint.quaternion.premultiply(parent.clone().invert().multiply(d).multiply(parent)).normalize();
}
export function placeTip(actor,name,target){
  const side=name[0],arm=name.endsWith('腕'),tip=actor.joints[name];
  const near=actor.joints[side+(arm?'肘':'膝')],far=actor.joints[side+(arm?'肩':'髋')];
  // Bend a straight chain before solving a target closer than its current reach.
  const distance=tip.getWorldPosition(v()).distanceTo(far.getWorldPosition(v()));
  if(target.distanceTo(far.getWorldPosition(v()))<distance-.008&&near.quaternion.angleTo(actor.rest.get(near))<.05)near.rotateX(arm?-.26:.26);
  for(let i=0;i<14;i++){steer(near,tip,target);steer(far,tip,target);if(tip.getWorldPosition(v()).distanceToSquared(target)<1e-7)break;}
}
export function attachHandles(stage,getSlot,camera,controls,draw,finish){
  let enabled=false,drag=null;const nodes=new Map(),ray=new T.Raycaster();
  const end=()=>{
    if(!drag)return;
    const {id,name,actor}=drag;drag=null;controls.enabled=true;
    const handle=nodes.get(name);
    if(handle.hasPointerCapture(id))handle.releasePointerCapture(id);
    finish(actor);
  };
  for(const name of ['左腕','右腕','左踝','右踝']){
    const b=document.createElement('button');b.className='joint-handle';b.type='button';b.hidden=true;b.title='拖动'+name;b.setAttribute('aria-label',b.title);stage.appendChild(b);nodes.set(name,b);
    b.onpointerdown=e=>{
      if(!enabled)return;const {actor,rect}=getSlot();if(!actor?.atelier)return;
      e.preventDefault();e.stopPropagation();const pos=actor.joints[name].getWorldPosition(v());
      drag={id:e.pointerId,name,actor,rect,plane:new T.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(v()),pos)};
      b.setPointerCapture(e.pointerId);controls.enabled=false;
    };
    b.onpointermove=e=>{
      if(!drag||drag.id!==e.pointerId)return;
      const {rect,actor,plane}=drag;ray.setFromCamera(new T.Vector2((e.clientX-rect.x)/rect.width*2-1,1-(e.clientY-rect.y)/rect.height*2),camera);
      const target=ray.ray.intersectPlane(plane,v());if(target){placeTip(actor,name,target);actor.updateSkirt?.();draw();}
    };
    b.onpointerup=end;b.onpointercancel=end;b.onlostpointercapture=end;
  }
  function update(){
    const {actor,rect}=getSlot(),stageBox=stage.getBoundingClientRect();
    for(const [name,b] of nodes){
      b.hidden=!enabled||!actor?.atelier;if(b.hidden)continue;
      const p=actor.joints[name].getWorldPosition(v()).project(camera);b.hidden=p.z< -1||p.z>1||Math.abs(p.x)>1||Math.abs(p.y)>1;
      b.style.left=(rect.x-stageBox.x+(p.x+1)*.5*rect.width)+'px';b.style.top=(rect.y-stageBox.y+(1-p.y)*.5*rect.height)+'px';
    }
  }
  return {update,set(x){enabled=x;if(!x)end();update();}};
}
