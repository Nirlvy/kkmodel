import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
const bounds={
 hair:[.53,.55,.46,0,-.28,0],top:[.73,.52,.43,0,-.12,0],bottom:[.63,.53,.42,0,-.34,0],
 inner:[.40,.31,.32,0,-.07,0],sock:[.39,.54,.20,0,-.83,0],shoe:[.43,.17,.32,0,-.98,.04]};
export function loadWearable(bytes){
  if(bytes.length>150*1024*1024||bytes.length<20)throw new Error('请选 150 MB 以内的独立 GLB');
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(v.getUint32(0)!==0x676c5446||v.getUint32(4,true)!==2||v.getUint32(8,true)!==bytes.length)throw new Error('文件不是完整的 GLB 2.0');
  const m=new T.LoadingManager();
  m.setURLModifier(name=>{if(!/^(blob:|data:)/.test(name))throw new Error('GLB 需要内嵌全部贴图');return name;});
  return new GLTFLoader(m).parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'').then(g=>{
    const box=new T.Box3().setFromObject(g.scene,true);if(box.isEmpty()||!Number.isFinite(box.max.length()))throw new Error('模型没有可用的网格');
    return g.scene;});
}
export function fit(root,row,actor){
  const key=row.kind+'/'+row.slot,mount=actor.mounts[key];
  const dims=row.kind==='hair'?bounds.hair:[bounds.top,bounds.bottom,bounds.inner,bounds.inner,bounds.inner,bounds.sock,bounds.sock,bounds.shoe,bounds.shoe][row.slot];
  const box=new T.Box3().setFromObject(root,true),s=box.getSize(new T.Vector3()),c=box.getCenter(new T.Vector3());
  const scale=Math.min(...[s.x,s.y,s.z].map((d,i)=>d>.0001?dims[i]/d:Infinity));
  const g=new T.Group();g.add(root);g.scale.setScalar(scale);
  let y=dims[4]-box.min.y*scale;
  if(row.kind==='wear'&&row.slot===0)y=.33-box.max.y*scale;
  if(row.kind==='wear'&&row.slot===1)y=.14-box.max.y*scale;
  g.position.set(dims[3]-c.x*scale,y,dims[5]+(row.kind==='hair'&&row.slot===0?-.12:0)-c.z*scale);mount.add(g);
  return g;
}
