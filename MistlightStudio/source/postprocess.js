import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js';
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js';
import {GTAOPass} from 'three/addons/postprocessing/GTAOPass.js';
import {UnrealBloomPass} from 'three/addons/postprocessing/UnrealBloomPass.js';
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js';
import {Box3,Vector2,Vector3,WebGLRenderTarget,HalfFloatType,UnsignedByteType} from 'three';

class CleanGTAOPass extends GTAOPass{
  render(renderer,writeBuffer,readBuffer,deltaTime,maskActive){
    const hidden=[];
    this.scene.traverse(o=>{
      if(o.visible&&(o.userData?.isOutline||o.userData?.isBrowOverlay||o.renderOrder<=-10)){o.visible=false;hidden.push(o);}
    });
    try{super.render(renderer,writeBuffer,readBuffer,deltaTime,maskActive);}
    finally{for(const o of hidden)o.visible=true;}
  }
}

export function createPostPipeline(renderer){
  let composer,base,gtao,bloom,w=0,h=0,ratio=0;
  return (scene,camera,{width,height,strength=0,split=false,transparent=false}={})=>{
    renderer.setClearAlpha(transparent?0:1);
    if(split||transparent){renderer.render(scene,camera);return;}
    if(!composer){
      composer=new EffectComposer(renderer,new WebGLRenderTarget(width,height,{type:HalfFloatType,stencilBuffer:true}));
      base=new RenderPass(scene,camera);
      gtao=new CleanGTAOPass(scene,camera,width,height);
      gtao.gtaoRenderTarget.dispose();gtao.pdRenderTarget.dispose();
      gtao.gtaoRenderTarget=new WebGLRenderTarget(width,height,{type:UnsignedByteType});
      gtao.pdRenderTarget=new WebGLRenderTarget(width,height,{type:UnsignedByteType});
      gtao.pdMaterial.uniforms.tDiffuse.value=gtao.gtaoRenderTarget.texture;
      gtao.output=GTAOPass.OUTPUT.Default;
      gtao.blendIntensity=.50;
      gtao.setSceneClipBox(new Box3(new Vector3(-1.8,-.1,-1.8),new Vector3(1.8,2.6,1.8)));
      gtao.updateGtaoMaterial({radius:.15,distanceExponent:1.8,thickness:.52,scale:1.0,samples:12,distanceFallOff:1.0});
      gtao.updatePdMaterial({lumaPhi:8,depthPhi:2,normalPhi:3,radius:4,radiusExponent:2,rings:2,samples:12});
      bloom=new UnrealBloomPass(new Vector2(width,height),.38,.42,.88);
      composer.addPass(base);composer.addPass(gtao);composer.addPass(bloom);
      composer.addPass(new OutputPass());
    }
    base.scene=scene;base.camera=camera;
    gtao.scene=scene;gtao.camera=camera;
    bloom.enabled=strength>.01;bloom.strength=strength*.38;
    if(ratio!==renderer.getPixelRatio()){ratio=renderer.getPixelRatio();composer.setPixelRatio(ratio);}
    if(w!==width||h!==height){w=width;h=height;composer.setSize(w,h);}
    composer.render();
  };
}
