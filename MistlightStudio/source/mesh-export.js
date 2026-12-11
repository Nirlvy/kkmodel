import * as T from 'three';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';

function visibleMaterials(geometry,materials){
  if(!Array.isArray(materials))return materials.visible===false?null:materials;
  if(materials.every(m=>m.visible!==false))return materials;
  const index=geometry.index,indices=[],visible=[],slots=new Map();
  const start=geometry.drawRange.start,end=start+geometry.drawRange.count;
  const groups=geometry.groups.slice();geometry.clearGroups();
  for(const {start:offset,count,materialIndex} of groups){
    const material=materials[materialIndex];
    const first=Math.max(offset,start),last=Math.min(offset+count,end,index?.count??geometry.attributes.position.count);
    if(!material||material.visible===false||last<=first)continue;
    if(!slots.has(materialIndex)){slots.set(materialIndex,visible.length);visible.push(material);}
    geometry.addGroup(indices.length,last-first,slots.get(materialIndex));
    for(let i=first;i<last;i++)indices.push(index?index.getX(i):i);
  }
  if(!visible.length)return null;
  geometry.setIndex(indices);geometry.setDrawRange(0,Infinity);
  return visible;
}

function bakeTexture(uniforms,bodyMask){
  const mask=uniforms.uColorMask?.value,main=uniforms.uMainTex?.value;
  const colors=[(uniforms.uColor1||uniforms.uBaseColor)?.value,uniforms.uColor2?.value,uniforms.uColor3?.value];
  const recolor=mask?.image?.width&&uniforms.uUseColorMask?.value!==0&&colors.every(c=>c?.isColor);
  if(!recolor&&!bodyMask)return null;
  const canvas=document.createElement('canvas'),base=main?.image?.width?main.image:null;
  const images=[base,recolor?mask.image:null,bodyMask?.image].filter(Boolean);
  canvas.width=Math.min(2048,Math.max(...images.map(image=>image.width)));
  canvas.height=Math.min(2048,Math.max(...images.map(image=>image.height)));
  const ctx=canvas.getContext('2d',{willReadFrequently:true}),w=canvas.width,h=canvas.height;
  const source=(base?main:null)||(recolor?mask:bodyMask);
  function maskPixels(texture){
    ctx.clearRect(0,0,w,h);
    const flip=texture.flipY!==source.flipY;
    if(flip){ctx.save();ctx.translate(0,h);ctx.scale(1,-1);}
    ctx.drawImage(texture.image,0,0,w,h);
    if(flip)ctx.restore();
    return ctx.getImageData(0,0,w,h).data;
  }
  const zones=recolor?maskPixels(mask):null,coverage=bodyMask?maskPixels(bodyMask):null;
  ctx.clearRect(0,0,w,h);
  if(base)ctx.drawImage(base,0,0,w,h);
  else{ctx.fillStyle='#fff';ctx.fillRect(0,0,w,h);}
  const pixels=ctx.getImageData(0,0,w,h),data=pixels.data,color=new T.Color(),rgb={};
  const [a,b,c]=colors;
  for(let i=0;i<data.length;i+=4){
    if(zones){
      let r=zones[i]/255,g=zones[i+1]/255,bz=zones[i+2]/255;
      const sum=r+g+bz,div=Math.max(1,sum);r=(r+Math.max(0,1-sum))/div;g/=div;bz/=div;
      color.setRGB(data[i]/255,data[i+1]/255,data[i+2]/255,T.SRGBColorSpace);
      color.setRGB(color.r*(a.r*r+b.r*g+c.r*bz),color.g*(a.g*r+b.g*g+c.g*bz),color.b*(a.b*r+b.b*g+c.b*bz));
      color.getRGB(rgb,T.SRGBColorSpace);data[i]=rgb.r*255;data[i+1]=rgb.g*255;data[i+2]=rgb.b*255;
    }
    if(coverage&&coverage[i]<128)data[i+3]=0;
  }
  ctx.putImageData(pixels,0,0);
  const texture=new T.CanvasTexture(canvas);
  texture.colorSpace=T.SRGBColorSpace;texture.flipY=source.flipY;texture.wrapS=source.wrapS;texture.wrapT=source.wrapT;
  return {texture,recolor};
}

export async function exportVisible(actor,category=null){
  await actor.texturesReady?.();
  actor.updateSkirt?.();
  actor.object.updateWorldMatrix(true,true);
  const exportMaterials=new Set(),exportTextures=new Set();
  const group=new T.Group(),p=new T.Vector3(),rootInverse=actor.object.matrixWorld.clone().invert();
  actor.object.traverseVisible(o=>{
    if(category&&o.userData.category!==category)return;
    if(o.userData.isOutline||o.userData.isBrowOverlay||!o.isMesh||!o.geometry?.attributes.position||o.geometry.index?.count===0)return;
    const g=o.geometry.clone(),a=g.getAttribute('position');
    const materials=visibleMaterials(g,o.material);
    if(!materials){g.dispose();return;}
    const transform=rootInverse.clone().multiply(o.matrixWorld);
    if(o.isSkinnedMesh){o.skeleton.update();o.bindMatrixInverse.copy(o.bindMode===T.DetachedBindMode?o.parent.matrixWorld:o.matrixWorld).invert();}
    for(let i=0;i<a.count;i++){o.getVertexPosition(i,p).applyMatrix4(transform);a.setXYZ(i,p.x,p.y,p.z);}
    g.deleteAttribute('skinIndex');g.deleteAttribute('skinWeight');g.morphAttributes={};g.computeVertexNormals();g.computeBoundingSphere();g.computeBoundingBox();
    const convert=mat=>{
      if(!mat.isShaderMaterial)return mat;
      const u=mat.uniforms;
      const bodyMask=u.uHasBodyMask?.value>.5&&u.uBodyMaskTex?.value;
      const baked=bakeTexture(u,bodyMask);if(baked)exportTextures.add(baked.texture);
      const exported=new T.MeshStandardMaterial({name:mat.name,map:baked?.texture||u.uMainTex?.value,color:baked?.recolor?0xffffff:u.uBaseColor?.value,
        transparent:!bodyMask&&mat.transparent,opacity:u.uOpacity?.value??1,alphaTest:bodyMask ? .5 : (u.uCutoff?.value??0),side:mat.side,roughness:1,metalness:0});
      exportMaterials.add(exported);return exported;
    };
    const m=new T.Mesh(g,Array.isArray(materials)?materials.map(convert):convert(materials));m.name=o.name||'部件';group.add(m);
  });
  if(!group.children.length)throw new Error('没有可导出的模型');
  try{return await new GLTFExporter().parseAsync(group,{binary:true,onlyVisible:true,maxTextureSize:2048});}
  finally{for(const c of group.children)c.geometry.dispose();for(const m of exportMaterials)m.dispose();for(const t of exportTextures)t.dispose();}
}
