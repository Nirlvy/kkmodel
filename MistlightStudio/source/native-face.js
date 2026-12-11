import * as T from 'three';
import {decode} from '@msgpack/msgpack';

// MessagePack-CSharp stores the small ABMX bone table as an LZ4 block.
export function readBoneEdits(raw){
  if(!raw)return {};
  let value=decode(raw);
  if(value?.type===99){
    const b=value.data,n=new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(1);
    if(b[0]!==210||n>4*1024*1024)throw new Error('骨骼扩展长度无效');
    const out=new Uint8Array(n);let i=5,j=0;
    function length(base){let len=base;if(base===15){let k;do{if(i>=b.length)throw new Error('骨骼扩展截断');k=b[i++];len+=k;}while(k===255);}return len;}
    while(i<b.length){
      const flag=b[i++],nl=length(flag>>4);if(i+nl>b.length||j+nl>n)throw new Error('骨骼扩展数据异常');out.set(b.subarray(i,i+nl),j);i+=nl;j+=nl;if(i===b.length)break;
      const d=b[i]|(b[i+1]<<8);i+=2;const count=length(flag&15)+4;if(!d||d>j||j+count>n)throw new Error('骨骼扩展偏移无效');
      for(let k=0;k<count;k++,j++)out[j]=out[j-d];
    }
    if(j!==n)throw new Error('骨骼扩展不完整');value=decode(out);
  }
  return Array.isArray(value)?Object.fromEntries(value.filter(r=>typeof r?.[0]==='string'&&Array.isArray(r[1]))):{};
}
export function faceMatrices(rig,card,suit,shapeMap,values=card.face.shapeValueFace){
  const normal=[],shaped=[],adjusted=[],changes=card.nativeMaterial?.boneEdits||{};
  const v=a=>new T.Vector3().fromArray(a),quat=a=>new T.Quaternion().fromArray(a);
  for(const [i,[name,parent,p,q,s]] of rig.entries()){
    const base=new T.Matrix4().compose(v(p),quat(q),v(s));normal[i]=parent<0?base:normal[parent].clone().multiply(base);
    const pos=v(p),rot=quat(q),scale=v(s),record=changes[name],edit=record?.[suit]||record?.[0];
    const curve=shapeMap?.[name];
    if(curve){
      const samples=new Float32Array(curve.v.slice().buffer),last=samples.length/9-1;
      const e=new T.Euler().setFromQuaternion(rot,'YXZ'),axes=[pos.x,pos.y,pos.z,e.x,e.y,e.z,scale.x,scale.y,scale.z];
      for(const [index,channels] of [...curve.rows].sort(([a],[b])=>a-b)){
        const t=T.MathUtils.clamp(values[index]??.5,0,1)*last,lo=Math.floor(t),hi=Math.min(last,lo+1),f=t-lo;
        for(const j of channels){const a=samples[lo*9+j],b=samples[hi*9+j];axes[j]=j>=3&&j<6?T.MathUtils.degToRad(a+(((b-a+540)%360)-180)*f):T.MathUtils.lerp(a,b,f);}
      }
      pos.fromArray(axes);scale.fromArray(axes,6);rot.setFromEuler(new T.Euler(axes[3],axes[4],axes[5],'YXZ'));
    }
    if(edit){if(Array.isArray(edit[0]))scale.multiply(v(edit[0]));if(Number.isFinite(edit[1]))pos.multiplyScalar(edit[1]);
      if(Array.isArray(edit[2]))pos.add(v(edit[2]));if(Array.isArray(edit[3]))rot.multiply(new T.Quaternion().setFromEuler(new T.Euler(...edit[3].map(T.MathUtils.degToRad),'YXZ')));}
    const changed=new T.Matrix4().compose(pos,rot,scale);
    shaped[i]=parent<0?changed:shaped[parent].clone().multiply(changed);adjusted[i]=shaped[i].clone().multiply(normal[i].clone().invert());
  }
  return adjusted;
}
export function warpFace(pos,b,matrices,{indices,linear=false,normal=false,byName=null}={}){
  if(!matrices)return;
  const p=new T.Vector3(),out=new T.Vector3(),tmp=new T.Vector3();
  if(!b.fi||!b.fi.length){
    const sname=(b.name||'').toLowerCase();
    if(byName&&/hitomi_[lr]02/.test(sname)){
      const mat=byName[/_r/.test(sname)?'cf_j_hitomi_tx_r':'cf_j_hitomi_tx_l'];
      if(mat){
        const xf=normal?new T.Matrix3().getNormalMatrix(mat):linear?new T.Matrix3().setFromMatrix4(mat):mat;
        for(let i=0;i<pos.length/3;i++){
          p.fromArray(pos,3*i);xf.isMatrix3?p.applyMatrix3(xf):p.applyMatrix4(xf);
          if(normal)p.normalize();p.toArray(pos,3*i);
        }
      }
    }
    return;
  }
  const ids=new Uint16Array(b.fi.slice().buffer),ws=new Float32Array(b.fw.slice().buffer);
  const vCount=b.p?b.p.length/12:pos.length/3;
  const stride=vCount>0&&ids.length%vCount===0&&ids.length/vCount>=1&&ids.length/vCount<=4?ids.length/vCount:4;
  const transforms=normal?matrices.map(m=>new T.Matrix3().getNormalMatrix(m)):
    linear?matrices.map(m=>new T.Matrix3().setFromMatrix4(m)):matrices;
  for(let i=0;i<pos.length/3;i++){
    p.fromArray(pos,3*i);out.set(0,0,0);let total=0;
    const index=indices?.[i]??i;
    for(let j=0;j<stride;j++){
      const k=stride*index+j,w=ws[k],m=transforms[ids[k]];if(!w||!m)continue;
      tmp.copy(p);m.isMatrix3?tmp.applyMatrix3(m):tmp.applyMatrix4(m);
      out.addScaledVector(tmp,w);total+=w;
    }
    if(total>.001){out.multiplyScalar(1/total);if(normal)out.normalize();out.toArray(pos,3*i);}
  }
}
