import * as T from 'three';

const vertexCommon=`
#include <common>
#include <uv_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
attribute vec2 aUv1, aUv2;
uniform vec3 uHeadCenter;
varying vec2 vTex, vUv1, vUv2;
varying vec3 vLocalPos, vNormal, vSoftNormal, vWorldNormal, vView, vForward;
`;
const vertexBody=`
  #include <uv_vertex>
  #include <beginnormal_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vTex=uv;
  vUv1=aUv1;
  vUv2=aUv2;
  vLocalPos=transformed;
  vNormal=normalize(transformedNormal);
  vSoftNormal=normalize(normalMatrix*(transformed-uHeadCenter));
  vWorldNormal=normalize(inverseTransformDirection(transformedNormal,viewMatrix));
  vView=-mvPosition.xyz;
  vForward=normalize(mat3(modelViewMatrix)*vec3(0.,0.,1.));
`;
const toonVertex=vertexCommon+`
#include <shadowmap_pars_vertex>
void main(){
`+vertexBody+`
  #include <worldpos_vertex>
  #include <shadowmap_vertex>
}
`;
const outlineVertexBase=`uniform float uOutlineWidth,uViewportHeight,uViewportWidth;\n`+vertexCommon+`
void main(){
`+vertexBody;

const fragment=`
#include <common>
#include <packing>
uniform bool receiveShadow;
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>
uniform sampler2D uMainTex, uColorMask, uDetailMask, uTexture2, uBodyLine, uNipTex, uUnderhairTex;
uniform vec3 uBaseColor, uColor2, uColor3, uShadowColor, uHairStart, uHairEnd, uHeadCenter, uLightDir, uSpecularColor;
uniform vec3 uKeyColor, uSkyColor, uGroundColor, uSkinSubColor, uNipColor, uUnderhairColor;
uniform float uUseMain, uUseColorMask, uUseDetail, uSkinDetail, uUseTexture2, uUseBodyLine, uBodyDetailPower;
uniform float uUseNip, uAreolaScale, uNipGloss, uUseUnderhair, uPelvisCleft;
uniform float uHairGrad, uFaceSoftNormal, uShadowThreshold, uShadowWarmth;
uniform float uHairGloss, uRimIntensity, uRimPower, uSpecularPower, uOpacity, uCutoff, uUnlit, uToon, uBlush, uBrowThroughBangs;
uniform float uStyle, uMoodMix;
uniform vec2 uTexOffset;
varying vec2 vTex, vUv1, vUv2;
varying vec3 vLocalPos, vNormal, vSoftNormal, vWorldNormal, vView, vForward;

float ggxD(float ndoth, float rough){
  float a=rough*rough, a2=a*a;
  float d=ndoth*ndoth*(a2-1.)+1.;
  return a2/(3.14159265*max(d*d,1e-4));
}

void main(){
  vec3 V=normalize(vView);
  if(uBrowThroughBangs>0.5 && dot(V,vForward)<0.45)discard;
  vec2 sampleUV=vTex+uTexOffset;
  vec4 texel=uUseMain>0.5?texture2D(uMainTex,sampleUV):vec4(1.);
  float alpha=texel.a*uOpacity;
  if(alpha<=uCutoff)discard;
  vec3 tint=uBaseColor;
  if(uUseColorMask>0.5){
    vec3 mask=texture2D(uColorMask,vTex).rgb;
    tint=(uBaseColor*(mask.r+max(0.,1.-dot(mask,vec3(1.))))+uColor2*mask.g+uColor3*mask.b)/max(1.,dot(mask,vec3(1.)));
  }
  if(uHairGrad>0.5){
    // Continuous head-local crown-to-tip gradient (avoids UV-atlas seams across multi-part KKS hair)
    float y=clamp((.20-vLocalPos.y)/.56,0.,1.);
    tint=mix(mix(uHairStart,tint,smoothstep(0.,.42,y)),mix(tint,uHairEnd,smoothstep(.42,1.,y)),step(.42,y));
  }
  vec3 albedo=texel.rgb*tint;
  if(uFaceSoftNormal>0.01)albedo=min(albedo*1.055,vec3(1.));
  vec3 detailSample=uUseDetail>0.5?texture2D(uDetailMask,vTex).rgb:vec3(1.,0.,0.);
  if(uUseDetail>0.5){
    if(uSkinDetail>0.5){
      float skinLine=smoothstep(.16,.78,1.-detailSample.r);
      albedo=mix(albedo,albedo*vec3(.72,.48,.46),skinLine*.72);
    }else{
      albedo=mix(albedo,albedo*.56,detailSample.r*.60);
    }
  }

  // KKS anatomical body shading map (cf_body_00_line B channel: collarbone, under-bust, navel, spine, knees, elbows)
  float bodyAO=0.;
  if(uUseBodyLine>0.5){
    vec3 lineS=texture2D(uBodyLine,vTex).rgb;
    bodyAO=clamp(lineS.b,0.,1.);
    vec3 subRatio=clamp(uSkinSubColor/max(uBaseColor,vec3(.12)),vec3(.48),vec3(1.));
    albedo=mix(albedo,albedo*mix(vec3(1.),subRatio,.92),bodyAO*clamp(uBodyDetailPower,.35,1.));
  }

  // Pelvic anatomy vertical cleft shading on o_mnpb
  if(uPelvisCleft>0.5){
    float cx=abs(vTex.x-.5);
    float cleft=exp(-pow(cx*18.,2.))*smoothstep(.08,.28,vTex.y)*(1.-smoothstep(.76,.96,vTex.y));
    float groove=exp(-pow(cx*44.,2.))*smoothstep(.12,.30,vTex.y)*(1.-smoothstep(.72,.92,vTex.y));
    albedo=mix(albedo,uSkinSubColor*vec3(.88,.70,.68),cleft*.68);
    albedo=mix(albedo,uSkinSubColor*vec3(.56,.34,.36),groove*.78);
    bodyAO=max(bodyAO,cleft*.65);
  }

  // KKS UV1 nipple/areola composite (multiply onto skin to match in-game KKS rosy areola)
  float nipTipMask=0.;
  if(uUseNip>0.5 && vUv1.x>.005 && vUv1.x<.995 && vUv1.y>.005 && vUv1.y<.995){
    vec2 nipUV=(vUv1-.5)/max(uAreolaScale,.35)+.5;
    if(nipUV.x>.005 && nipUV.x<.995 && nipUV.y>.005 && nipUV.y<.995){
      vec4 nipS=texture2D(uNipTex,nipUV);
      float r=length(nipUV-.5);
      float tip=smoothstep(.16,.04,r);
      vec3 nipMul=uNipColor*vec3(1.,.80,.78);
      vec3 nipCol=albedo*mix(nipMul,nipMul*vec3(.86,.68,.70),tip*.65);
      albedo=mix(albedo,nipCol,clamp(nipS.a*1.12,0.,1.));
      nipTipMask=nipS.a*tip;
    }
  }

  // KKS UV2 underhair composite
  if(uUseUnderhair>0.5 && vUv2.x>.005 && vUv2.x<.995 && vUv2.y>.005 && vUv2.y<.995){
    vec4 uhS=texture2D(uUnderhairTex,vUv2);
    albedo=mix(albedo,uUnderhairColor,uhS.a*.82);
  }

  float isFace=step(.01,uFaceSoftNormal);
  float isSkin=uSkinDetail;
  float isHair=step(.01,uHairGloss);
  vec3 geomN=normalize(vNormal)*(gl_FrontFacing?1.:-1.);
  vec3 N=geomN;
  if(uFaceSoftNormal>0.)N=normalize(mix(N,normalize(vSoftNormal),uFaceSoftNormal));
  vec3 wN=normalize(vWorldNormal)*(gl_FrontFacing?1.:-1.);
  vec3 L=normalize(uLightDir), H=normalize(L+V);
  float ndotl=dot(N,L);
  float rawNdotL=dot(geomN,L);
  float ndotv=clamp(dot(N,V),0.,1.);
  float ndoth=max(0.,dot(N,H));
  if(uUseDetail>0.5 && uSkinDetail<0.5)ndotl-=detailSample.g*.48;
  // Bias lighting slightly into anatomical body hollows for sculpted depth
  ndotl-=bodyAO*.26;
  rawNdotL-=bodyAO*.30;

  // Real-time soft cast shadow (fade smoothly near grazing terminator to avoid knife-edge shadow lines)
  float castRaw=getShadowMask();
  float castSmooth=smoothstep(.12,.95,castRaw);
  float litSideGate=smoothstep(-.04,.28,rawNdotL);
  float castStrength=mix(mix(.58,.46,isSkin),.22,isFace)*litSideGate;
  float castShadow=mix(1.,castSmooth,castStrength);
  float cavityAO=1.-bodyAO*.22;

  // Environment hemisphere fill & mood integration
  vec3 hemi=mix(uGroundColor,uSkyColor,wN.y*.5+.5);
  vec3 hemiSoft=mix(vec3(1.),hemi,mix(.34,.68,uMoodMix));
  vec3 keyTint=mix(vec3(1.),uKeyColor,mix(.22,.50,uMoodMix));
  vec3 envFill=mix(vec3(1.),hemi,mix(.18,.48,uMoodMix));

  // Hair anisotropic specular (continuous head-local crown-to-tip envelope, zero UV-atlas seams)
  float hairStrand=uUseTexture2>0.5?texture2D(uTexture2,vTex).r:.65;
  float hY=clamp((.24-vLocalPos.y)/.52,0.,1.);
  float hairMask=smoothstep(.04,.22,hY)*(1.-smoothstep(.76,.98,hY));
  float tShift1=(hairStrand-.5)*.28;
  float band1=pow(max(0.,1.-abs(N.y*.92-.22+L.y*.20+tShift1)),16.)*smoothstep(.06,.48,ndotv);
  float band2=pow(max(0.,1.-abs(N.y*.85-.34+L.y*.16-tShift1*.7)),9.)*smoothstep(.04,.40,ndotv);
  float specBand=pow(max(0.,1.-abs(ndoth-.82)),max(6.,uSpecularPower*1.2));
  float hairRing=(band1*.72+band2*.30+specBand*.34)*hairMask*mix(.52,1.,hairStrand);
  float skinMask=((uUseDetail>0.5&&uSkinDetail>0.5)?detailSample.g:0.)+nipTipMask*uNipGloss*.65;

  vec3 lit=albedo;
  if(uStyle<0.5){
    // Style 0: Authentic KKS Cel + Real Cast Shadows + Anatomical Depth
    float thresh=mix(uShadowThreshold,uShadowThreshold-.30,isFace);
    float feather=mix(mix(.045,.12,isSkin),.18,isFace);
    float effN=min(ndotl,mix(ndotl,(castShadow-.5)*1.6,.48));
    float ramp=smoothstep(thresh-feather,thresh+feather,effN);
    vec3 faceSh=mix(vec3(.95,.84,.83),vec3(.93,.78,.77),uShadowWarmth);
    vec3 skinSh=mix(vec3(.80,.60,.60),vec3(.76,.53,.52),uShadowWarmth);
    vec3 clothSh=mix(uShadowColor*.70,vec3(.62,.58,.72),uShadowWarmth*.45);
    vec3 shTint=mix(mix(clothSh,skinSh,isSkin),faceSh,isFace)*envFill*cavityAO;
    float sssEdge=isSkin*exp(-pow((effN-thresh)*6.0,2.))*.16*(1.-isFace*.55);
    vec3 shadowCol=albedo*shTint;
    float skinSpec=isSkin*(pow(ndoth,26.)*(.08+skinMask*.26))*(1.-isFace*.6);
    float rim=pow(1.-ndotv,uRimPower)*(.30+.70*max(0.,ndotl))*castShadow;
    lit=mix(shadowCol,albedo*keyTint*mix(1.,cavityAO,.5),ramp)+albedo*vec3(.95,.36,.28)*sssEdge;
    lit+=uSpecularColor*(hairRing*uHairGloss+skinSpec)*castShadow+albedo*rim*uRimIntensity*keyTint;
  }else if(uStyle<1.5){
    // Style 1: Soft Pre-Integrated SSS Studio (ReShade / Blender Eevee)
    float wrap=mix(mix(.22,.34,isSkin),.68,isFace);
    float diff=clamp((ndotl+wrap)/(1.+wrap),0.,1.);
    float softDiff=smoothstep(mix(.08,-.12,isFace),mix(.86,.58,isFace),diff)*mix(mix(.44,.74,isFace),1.,castShadow);
    float sssPeak=isSkin*exp(-pow((ndotl-.05)*3.0,2.))*mix(.50,1.,castShadow);
    vec3 sssTint=vec3(1.,.44,.35)*(.24+uShadowWarmth*.12)*(1.-isFace*.62);
    vec3 faceSh=mix(vec3(.96,.86,.86),vec3(.94,.81,.81),uShadowWarmth);
    vec3 skinSh=mix(vec3(.76,.57,.59),vec3(.71,.50,.52),uShadowWarmth);
    vec3 clothSh=mix(uShadowColor*.62,vec3(.56,.56,.70),uShadowWarmth*.4);
    vec3 amb=albedo*mix(mix(clothSh,skinSh,isSkin),faceSh,isFace)*mix(hemiSoft,envFill,isFace)*cavityAO;
    float velvet=isSkin*pow(1.-ndotv,2.7)*(.14+.10*max(0.,ndotl))*(1.-isFace*.55);
    float satin=isSkin*pow(ndoth,22.)*(.11+skinMask*.24)*castShadow*(1.-isFace*.65);
    float hairLuster=(band1*.58+band2*.40+pow(ndoth,26.)*.22)*hairMask*mix(.55,1.,hairStrand)*uHairGloss;
    float rim=pow(1.-ndotv,uRimPower*.9)*(.32+.68*max(0.,ndotl))*uRimIntensity*castShadow;
    lit=mix(amb,albedo*keyTint*mix(1.,cavityAO,.45),softDiff)+albedo*sssTint*sssPeak;
    lit+=albedo*velvet*uSkyColor+uSpecularColor*(satin+hairLuster*mix(.6,1.,castShadow))+mix(albedo,uSkyColor,.35)*rim;
  }else if(uStyle<2.5){
    // Style 2: Glossy Semi-Realistic 3D CG (Dual-Lobe GGX + 3-Point Studio)
    float wrap=mix(mix(.10,.20,isSkin),.54,isFace);
    float diff=clamp((mix(ndotl,rawNdotL,isSkin*.55*(1.-isFace))+wrap)/(1.+wrap),0.,1.);
    float litFactor=smoothstep(mix(.04,-.10,isFace),mix(.90,.62,isFace),diff)*mix(mix(.36,.68,isFace),1.,castShadow);
    float backBounce=max(0.,dot(N,normalize(vec3(-L.x,-.25,-L.z))))*.24;
    float sssPeak=isSkin*exp(-pow((ndotl-.03)*3.4,2.))*mix(.40,1.,castShadow);
    vec3 skinDark=mix(vec3(.64,.44,.45),vec3(.58,.38,.40),uShadowWarmth);
    vec3 faceDark=mix(vec3(.92,.79,.79),vec3(.88,.73,.73),uShadowWarmth);
    vec3 clothDark=uShadowColor*.48;
    vec3 darkCol=albedo*mix(mix(clothDark,skinDark,isSkin),faceDark,isFace)*mix(hemiSoft,envFill,isFace)*cavityAO;
    float fresnel=.04+.96*pow(1.-ndotv,5.);
    float broadSpec=isSkin*ggxD(ndoth,.50)*fresnel*.16*(1.-isFace*.45);
    float oilSpec=isSkin*ggxD(ndoth,.22)*fresnel*(.11+skinMask*.22)*(1.-isFace*.72);
    float clothSpec=(1.-isSkin)*(1.-isHair)*ggxD(ndoth,.46)*fresnel*.09;
    vec3 hairSpecCol=mix(uSpecularColor,albedo*1.35,.32);
    float hairDual=(band1*.86+band2*.46+pow(ndoth,36.)*.34)*hairMask*mix(.48,1.,hairStrand)*uHairGloss;
    float rim3pt=pow(1.-ndotv,2.5)*(.28+.72*max(0.,dot(N,normalize(vec3(-L.x,.45,-L.z+.4)))))*(uRimIntensity*1.55+.10);
    lit=mix(darkCol,albedo*keyTint*1.04*mix(1.,cavityAO,.5),litFactor);
    lit+=albedo*uGroundColor*backBounce*(1.-litFactor*.6);
    lit+=albedo*vec3(.96,.38,.30)*sssPeak*(.22+uShadowWarmth*.10)*(1.-isFace*.62);
    lit+=(uSpecularColor*(broadSpec+oilSpec+clothSpec)+hairSpecCol*hairDual)*castShadow;
    lit+=mix(uKeyColor,uSkyColor,.45)*albedo*rim3pt;
  }else{
    // Style 3: Modern Luminous Anime Illustration (Dual-Band Cel + Step Rim)
    float thresh=mix(uShadowThreshold-.04,uShadowThreshold-.34,isFace);
    float effN=min(ndotl,mix(ndotl,(castShadow-.5)*1.7,.44));
    float hiRamp=smoothstep(thresh-.035,thresh+.035,effN);
    float midBand=smoothstep(thresh-.24,thresh-.04,effN)*(1.-hiRamp);
    vec3 skinCool=mix(vec3(.84,.66,.73),vec3(.80,.60,.68),uShadowWarmth)*envFill*cavityAO;
    vec3 skinWarmMid=vec3(.96,.72,.69);
    vec3 faceCool=vec3(.96,.86,.89)*envFill;
    vec3 clothCool=mix(vec3(.70,.68,.84),uShadowColor*.72,.45)*envFill;
    vec3 coolSh=mix(mix(clothCool,skinCool,isSkin),faceCool,isFace);
    vec3 midSh=mix(mix(clothCool*1.08,skinWarmMid,isSkin),vec3(.99,.89,.87),isFace);
    vec3 baseLit=mix(albedo*coolSh,albedo*midSh,midBand);
    lit=mix(baseLit,albedo*mix(vec3(1.03),keyTint,.45)*mix(1.,cavityAO,.35),hiRamp);
    float ribbonVal=smoothstep(.64,.82,band1*.92+specBand*.32)*hairMask*mix(.50,1.,hairStrand)*uHairGloss;
    vec3 ribbonCol=mix(albedo*1.55,uSpecularColor,.62)*ribbonVal*.65;
    float stepRim=smoothstep(.56,.72,1.-ndotv)*smoothstep(-.15,.45,ndotl)*castShadow*(uRimIntensity*1.35+.12);
    float skinPop=isSkin*smoothstep(.90,.97,ndoth)*(.12+skinMask*.20)*castShadow*(1.-isFace*.65);
    lit+=ribbonCol+uSpecularColor*skinPop+mix(vec3(1.,.96,.92),uSkyColor,.35)*albedo*stepRim*.55;
  }

  vec3 rgb=mix(albedo,lit,uToon*(1.-uUnlit));
  vec2 cheek=vec2(abs(vLocalPos.x)-.041,vLocalPos.y-uHeadCenter.y+.019);
  rgb=mix(rgb,vec3(.94,.46,.52),uBlush*.38*exp(-dot(cheek*vec2(37.,57.),cheek*vec2(37.,57.))));
  gl_FragColor=vec4(rgb,alpha);
  #include <colorspace_fragment>
}
`;

export const RENDER_STYLES={
  kks:{id:0,name:'原版 KKS 卡通',outlineScale:1.0,bloom:.18},
  sss:{id:1,name:'柔和次表面 · 影棚',outlineScale:.42,bloom:.20},
  pbr:{id:2,name:'油润半写实 · CG',outlineScale:0,bloom:.15},
  anime:{id:3,name:'通透插画 · 二次元',outlineScale:.88,bloom:.26},
};

const uniform=value=>({value});
export function createKKToonMaterial({
  map=null,mask=null,detail=null,skinDetail=false,texture2=null,bodyLine=null,skinSubColor=null,bodyDetailPower=.65,
  nipTex=null,nipColor=null,areolaScale=.85,nipGloss=.5,underhairTex=null,underhairColor=null,pelvisCleft=false,
  color=new T.Color(),colors=[color,color],shadow='#c2b8cc',
  hair=null,hairGloss=false,face=false,flat=false,opacity=1,cutoff=.055,transparent=false,bangs=false,floats={}
}={}){
  const isHair=Boolean(hair||hairGloss);
  const custom=Object.fromEntries(Object.entries({
    uMainTex:map,uUseMain:Number(!!map),uColorMask:mask,uUseColorMask:Number(!!mask),
    uDetailMask:detail,uUseDetail:Number(!!detail),uSkinDetail:Number(!!skinDetail),uTexture2:texture2,uUseTexture2:Number(!!texture2),
    uBodyLine:bodyLine,uUseBodyLine:Number(!!bodyLine),uSkinSubColor:skinSubColor||new T.Color('#e89c8f'),uBodyDetailPower:bodyDetailPower,
    uNipTex:nipTex,uUseNip:Number(!!nipTex),uNipColor:nipColor||new T.Color('#d98886'),uAreolaScale:areolaScale,uNipGloss:nipGloss,
    uUnderhairTex:underhairTex,uUseUnderhair:Number(!!underhairTex),uUnderhairColor:underhairColor||new T.Color('#4a3b37'),
    uPelvisCleft:Number(!!pelvisCleft),
    uBaseColor:color,uColor2:colors[0],uColor3:colors[1],uShadowColor:new T.Color(shadow),
    uHeadCenter:new T.Vector3(0,.072,-.025),uLightDir:new T.Vector3(.25,.65,.72),
    uKeyColor:new T.Color('#fff8f0'),uSkyColor:new T.Color('#d4ecff'),uGroundColor:new T.Color('#ecdcc8'),
    uHairGrad:Number(!!hair),uHairStart:hair?.[0]||new T.Color(),uHairEnd:hair?.[1]||new T.Color(),
    uFaceSoftNormal:face?.78:0,uShadowThreshold:floats._ShadowExtend??.22,uShadowWarmth:face?.45:.18,
    uHairGloss:isHair?.48:0,uSpecularColor:new T.Color('#ffffff'),uSpecularPower:floats._SpecularPower??14,
    uRimIntensity:floats._rimV??.2,uRimPower:1.8+3*(floats._rimpower??.5),uOpacity:opacity,uCutoff:cutoff,
    uUnlit:Number(flat),uToon:1,uBlush:0,uBrowThroughBangs:0,uStyle:0,uMoodMix:0,uTexOffset:new T.Vector2()
  }).map(([key,value])=>[key,uniform(value)]));
  const mat=new T.ShaderMaterial({
    vertexShader:toonVertex,fragmentShader:fragment,side:T.DoubleSide,shadowSide:T.BackSide,transparent,depthWrite:!transparent,
    lights:true,
    polygonOffset:isHair,polygonOffsetFactor:isHair?-1.5:0,polygonOffsetUnits:isHair?-1:0,
    stencilWrite:!transparent,stencilRef:bangs?1:0,stencilFunc:T.AlwaysStencilFunc,stencilZPass:T.ReplaceStencilOp,
    toneMapped:false,uniforms:T.UniformsUtils.merge([T.UniformsLib.lights,custom])
  });
  for(const [k,v] of Object.entries(custom))mat.uniforms[k]=v;
  mat.userData={face,hair:isHair,floats};
  return mat;
}

function sibling(mesh,materials){
  const clone=mesh.isSkinnedMesh?new T.SkinnedMesh(mesh.geometry,materials):new T.Mesh(mesh.geometry,materials);
  if(mesh.isSkinnedMesh){
    clone.skeleton=mesh.skeleton;clone.bindMode=mesh.bindMode;clone.bindMatrix.copy(mesh.bindMatrix);
    clone.bindMatrixInverse=mesh.bindMatrixInverse;
    clone.onBeforeRender=mesh.onBeforeRender;
  }
  clone.morphTargetInfluences=mesh.morphTargetInfluences;
  clone.castShadow=false;clone.receiveShadow=false;
  clone.frustumCulled=false;mesh.parent.add(clone);
  return clone;
}
export function createOutlineMesh(mesh){
  if(mesh.material.every(m=>m.transparent||m.userData.noOutline))return null;
  const materials=mesh.material.map(m=>new T.ShaderMaterial({
    visible:!m.transparent&&!m.userData.noOutline,side:T.BackSide,toneMapped:false,
    vertexShader:outlineVertexBase+`
      vec2 n=transformedNormal.xy;
      if(length(n)>.0001)gl_Position.xy+=normalize(n)*vec2(uViewportHeight/uViewportWidth,1.)
        *uOutlineWidth*2.*clamp(gl_Position.w*.45,.72,1.65)*gl_Position.w/uViewportHeight;
    }
    `,
    fragmentShader:`
      uniform vec3 uOutlineColor;
      uniform sampler2D uMainTex;
      uniform float uUseMain,uCutoff,uIsFace;
      varying vec2 vTex;
      void main(){
        vec4 tex=uUseMain>0.5?texture2D(uMainTex,vTex):vec4(1.);
        if(tex.a<=uCutoff)discard;
        vec3 tinted=mix(uOutlineColor,tex.rgb*.42,uUseMain*.52);
        vec3 col=mix(tinted,mix(vec3(.68,.46,.42),uOutlineColor,.28),uIsFace);
        gl_FragColor=vec4(col,1.);
        #include <colorspace_fragment>
      }
    `,
    uniforms:{uHeadCenter:m.uniforms.uHeadCenter,uOutlineColor:uniform(new T.Color()),uOutlineWidth:uniform(1.35),uViewportHeight:uniform(720),uViewportWidth:uniform(1280),
      uMainTex:m.uniforms.uMainTex,uUseMain:m.uniforms.uUseMain,uCutoff:m.uniforms.uCutoff,uIsFace:uniform(Number(!!m.userData.face))}
  }));
  const outline=sibling(mesh,materials);outline.userData.isOutline=true;outline.renderOrder=-1;
  return outline;
}
export function createBrowOverlay(mesh){
  const materials=mesh.material.map(m=>{
    const overlay=m.clone();
    overlay.side=T.FrontSide;overlay.depthTest=overlay.depthWrite=false;overlay.transparent=true;
    overlay.stencilWrite=true;overlay.stencilRef=1;overlay.stencilFunc=T.EqualStencilFunc;overlay.stencilWriteMask=0;
    overlay.uniforms.uMainTex=m.uniforms.uMainTex;
    overlay.uniforms.uOpacity.value=.65;overlay.uniforms.uBrowThroughBangs.value=1;
    return overlay;
  });
  const overlay=sibling(mesh,materials);overlay.userData.isBrowOverlay=true;overlay.renderOrder=20;
  return overlay;
}
