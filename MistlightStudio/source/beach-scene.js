import * as T from 'three';

const moods={
  sky:['#e8f4fc','#68aee8','#fff5d6','#ead5b4','#28b2c4','#f0f8fa',1],
  warm:['#f9cfb0','#7e7fa6','#ffdfa6','#dfba98','#46869b','#f2dcd0',.88],
  night:['#344c69','#101a34','#cfe6ff','#79899e','#1e4b6c','#8aa6bd',.68],
  studio:['#e6ebf2','#b6c5d8','#eef2ff','#d5dce6','#d5dce6','#e2e8f0',0]
};
const worldVertex=`
  varying vec3 world;
  void main(){
    world=(modelMatrix*vec4(position,1.)).xyz;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }
`;
const common=`
  varying vec3 world;
  uniform vec3 horizon, zenith, lightColor, lightDir;
  uniform float time, night, studio, glow;
  float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
`;
const skyFragment=common+`
  void main(){
    vec3 dir=normalize(world-cameraPosition);
    float y=max(dir.y,0.);
    vec3 sky=mix(horizon,zenith,pow(y,.58));
    float sun=max(0.,dot(dir,lightDir));
    sky+=lightColor*(pow(sun,24.)*.12+pow(sun,420.)*.49+smoothstep(.9993,.99975,sun)*.84)*glow;
    vec2 field=vec2(atan(dir.x,dir.z),dir.y)*vec2(86.,126.);
    float seed=hash(floor(field));
    float star=(1.-smoothstep(.025,.17,length(fract(field)-.5)))*step(.967,seed);
    sky+=star*night*smoothstep(.06,.22,y)*(.5+.22*sin(time*1.6+seed*90.));
    gl_FragColor=vec4(sky,1.);
    #include <colorspace_fragment>
  }
`;
const beachFragment=common+`
  uniform vec3 sand, water, foam;
  void main(){
    float farFade=smoothstep(18.,68.,length(world.xz-cameraPosition.xz));
    vec2 p=world.xz;
    float tide=-4.2+1.05*sin(p.x*.18+.4)+.32*sin(time*.65+p.x*.25)+.1*sin(time*1.24+p.x*1.5);
    float depth=tide-p.y;
    float grain=(hash(floor(p*178.))-.5)*.065*(1.-smoothstep(2.,12.,length(world-cameraPosition)));
    vec3 shore=sand*(1.+grain-.18*(1.-smoothstep(-1.4,-.04,depth)));
    float waves=sin(p.y*6.2+sin(p.x*1.4)+time*1.9)*.5+sin(p.x*1.8+p.y*8.6-time*1.4)*.25;
    vec3 sea=mix(water,water*vec3(1.42,1.34,1.22),exp(-max(0.,depth)*.28))*(1.+waves*.10);
    vec3 V=normalize(cameraPosition-world),N=normalize(vec3(waves*.05,1.,cos(p.y*3.8+time)*.05));
    float spec=pow(max(0.,dot(reflect(-lightDir,N),V)),26.);
    sea+=spec*lightColor*(.42+.24*waves);
    float edge=(1.-smoothstep(.02,.26,abs(depth-.04+waves*.06)));
    float lace=max(0.,sin(depth*15.-time*1.5+sin(p.x*4.)*.7))*exp(-max(0.,depth)*2.8);
    sea=mix(sea,foam,clamp(edge*.92+lace*.36,0.,1.));
    vec3 rgb=mix(shore,sea,smoothstep(-.12,.10,depth));
    rgb=mix(rgb,sand,studio);
    gl_FragColor=vec4(mix(rgb,horizon,farFade),1.);
    #include <colorspace_fragment>
  }
`;
export function createBeachScene(scene){
  const uniforms={};
  for(const key of ['horizon','zenith','lightColor','sand','water','foam','lightDir'])uniforms[key]={value:new T.Color()};
  uniforms.lightDir.value=new T.Vector3();
  for(const key of ['time','night','studio','glow'])uniforms[key]={value:0};
  const make=(geometry,fragmentShader,opts)=>new T.Mesh(geometry,new T.ShaderMaterial({
    vertexShader:worldVertex,fragmentShader,uniforms,toneMapped:false,...opts
  }));
  const sky=make(new T.SphereGeometry(120,32,20),skyFragment,{side:T.BackSide,depthWrite:false});
  sky.renderOrder=-10;sky.frustumCulled=false;
  const beach=make(new T.PlaneGeometry(160,160),beachFragment,{});
  beach.rotation.x=-Math.PI/2;beach.position.y=-.011;
  const contact=new T.Mesh(new T.PlaneGeometry(1.28,.94),new T.ShaderMaterial({
    transparent:true,depthWrite:false,toneMapped:false,
    vertexShader:'varying vec2 vUV; void main(){vUV=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'varying vec2 vUV; void main(){float r=length((vUV-.5)*2.);gl_FragColor=vec4(.095,.065,.074,.27*(1.-smoothstep(.03,1.,r)));}'
  }));
  contact.rotation.x=-Math.PI/2;contact.position.y=-.006;scene.add(sky,beach,contact);
  let current;
  return {update(timeSec,lightDir,mood,mode){
    sky.visible=beach.visible=contact.visible=mode!=='alpha';
    const name=mode==='studio'?'studio':mood;
    if(current!==name){
      current=name;const colors=moods[name];
      ['horizon','zenith','lightColor','sand','water','foam'].forEach((k,i)=>uniforms[k].value.set(colors[i]));
      uniforms.night.value=Number(name==='night');uniforms.studio.value=Number(name==='studio');uniforms.glow.value=colors[6];
    }
    uniforms.lightDir.value.copy(lightDir);uniforms.time.value=timeSec;
  }};
}

