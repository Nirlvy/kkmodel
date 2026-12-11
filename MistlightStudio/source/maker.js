import {makerConflicts,makerPreview,makerValue,birthdayDays,KKS_PERSONALITIES,KKS_BLOOD_TYPES,KKS_CLUBS} from './cards.js';
import {getThumbURL,makerStyles} from './native.js';

const $=id=>document.getElementById(id);
const wear=['上装','下装','内衣','内裤','手套','连裤袜','袜子','内鞋','外鞋'];
const hair=['后发','前发','侧发','额外发束','光泽'];
const accessories=['无','发饰','头饰','脸饰','颈饰','身饰','腰饰','腿饰','臂饰','手饰','股间'];
const face=[
  [100,'脸型','headId'],[408,'瞳孔'],[410,'高光'],[406,'眉毛','eyebrowId','eyebrowColor'],
  [412,'上眼线','eyelineUpId','eyelineColor'],[413,'下眼线','eyelineDownId','eyelineColor'],
  [414,'鼻线','noseId'],[401,'眼影','eyeshadowId','eyeshadowColor'],
  [402,'腮红','cheekId','cheekColor'],[403,'唇彩','lipId','lipColor']
];
const white=[1,1,1,1];

export function setupMaker({actor,edit,suits,report,onContextChange}){
  const modes=[['suits','套装'],['wear','服装'],['hair','发型'],['body','身体'],['face','五官'],['acc','配件'],['profile','资料']];
  const tabs=$('wardrobeFilters'),sub=$('wardrobeSubFilters'),controls=$('makerControls'),grid=$('wardrobeGrid'),search=$('wardrobeSearch');
  let mode='suits',wearSlot=0,subpart=-1,hairSlot=0,bodySlot=0,faceSlot=0,eye=0,highlight=0,accSlot=0,adjustment=0;
  let browseCat,browseContext=[];
  const context=()=>({mode,bodySlot});
  let observer;
  const urls=new Set();
  function buttons(box,records,active,select,occupied){
    box.replaceChildren(...records.map(([key,label])=>{
      const button=document.createElement('button');
      button.type='button';button.textContent=label;button.setAttribute('aria-pressed',String(key===active));
      if(occupied?.(key))button.classList.add('occupied');
      button.onclick=()=>select(key);return button;
    }));
  }
  const numbered=labels=>labels.map((label,i)=>[i,label]);
  function toggle(box,label,checked,change){
    const item=document.createElement('label'),input=document.createElement('input');
    input.type='checkbox';input.checked=checked;input.onchange=()=>change(input.checked);
    item.append(input,' '+label);box.append(item);
  }
  function select(box,label,records,value,change){
    const item=document.createElement('label'),input=document.createElement('select');
    input.append(...records.map(([key,name])=>new Option(name,key)));
    input.value=value;input.onchange=()=>change(input.value);
    item.append(label,input);box.append(item);
  }
  function block(className='maker-colors'){
    const box=document.createElement('div');box.className=className;controls.append(box);return box;
  }
  function message(text){
    const item=document.createElement('p');item.className='notice';item.textContent=text;grid.append(item);
  }
  function styleGrid(it,cat,current,choose,{none=false,rows=makerStyles(cat,it.card.sex)}={}){
    const query=search.value.trim().toLowerCase();
    if(none&&!rows.some(row=>row.id===0)){
      const empty=makerStyles(120,it.card.sex).find(row=>row.empty);
      rows.unshift({...empty,id:0,name:'无',available:true,empty:true});
    }
    const images=new Map();
    let requests;
    const load=async(image,row)=>{
      try{
        const url=await getThumbURL(row);
        if(!url)return;
        if(!image.isConnected){URL.revokeObjectURL(url);return;}
        urls.add(url);image.src=url;
      }catch(e){if(image.isConnected)report(e);}
    };
    if(typeof IntersectionObserver!=='undefined'){
      requests=new IntersectionObserver(entries=>{
        for(const entry of entries)if(entry.isIntersecting){
          requests.unobserve(entry.target);load(entry.target,images.get(entry.target));images.delete(entry.target);
        }
      },{rootMargin:'120px'});
      observer=requests;
    }
    for(const row of rows){
      const {id,name,thumbKey,available}=row;
      const text=(none&&id===0?'无':name)+' ('+id+')';
      if(!text.toLowerCase().includes(query))continue;
      const button=document.createElement('button'),visual=document.createElement('span'),label=document.createElement('span');
      button.type='button';button.title=text;button.disabled=!available;
      button.setAttribute('aria-pressed',String(id===current));button.onclick=()=>choose(row);
      visual.className='wardrobe-thumb';label.textContent=text;
      if(thumbKey){
        const image=document.createElement('img');image.width=image.height=80;image.alt='';visual.append(image);
        if(requests){images.set(image,row);requests.observe(image);}else queueMicrotask(()=>load(image,row));
      }else{visual.classList.add('wardrobe-tile');visual.textContent=id===0&&none?'无':'#'+id;}
      button.append(visual,label);grid.append(button);
    }
    if(!grid.childElementCount)message(query?'没有匹配的样式。':'此部位暂无素材。请导入原版素材包。');
  }
  function render(){
    observer?.disconnect();observer=null;
    for(const url of urls)URL.revokeObjectURL(url);
    urls.clear();controls.replaceChildren();sub.replaceChildren();grid.replaceChildren();
    buttons(tabs,modes,mode,key=>{if(key!==mode){mode=key;onContextChange(context());}search.value='';render();});
    $('makerSuitActions').hidden=mode!=='suits';
    search.hidden=mode==='profile';
    search.placeholder=mode==='suits'?'搜索套装与服装卡':'搜索样式';
    search.setAttribute('aria-label',search.placeholder);
    const it=actor(),nextContext=[it,it.suit,it.coordinateRefs?.[it.suit],accSlot];
    if(nextContext.some((value,i)=>value!==browseContext[i])){browseContext=nextContext;browseCat=undefined;}
    if(mode==='suits'){suits(grid,search.value.trim().toLowerCase());return;}
    if(!it.card||!it.native&&mode!=='profile'){message('打开已匹配原生部件的人物卡后即可编辑造型。');return;}
    const getOutfit=preview=>preview.coordinates.get(it.suit)||preview.card.coordinates[it.suit];
    const preview=makerPreview(it.card,it.makerEdits,it.coordinateCards),outfit=getOutfit(preview);
    const current={...preview.card,Parameter:preview.card.parameter,coordinates:preview.card.coordinates.slice(),Status:{nipStandRate:it.nipStandRate}};
    current.coordinates[it.suit]=outfit;
    const coord='coordinates.'+it.suit;
    const value=key=>makerValue(current,key);
    const liveValue=key=>it.makerEdits[key]??value(key);
    const change=(patch,redraw=false)=>{
      if(mode==='body')onContextChange(context());
      return edit(it,patch,redraw);
    };
    function chips(records,active,choose,box=sub,occupied){
      buttons(box,records,active,key=>{choose(key);search.value='';render();},occupied);
    }
    function range(box,label,key,{min=0,max=1,step=.01,alpha=false}={}){
      const existing=value(key);
      if(existing===undefined)return;
      const item=document.createElement('label'),input=document.createElement('input'),out=document.createElement('output');
      const shown=alpha?(existing?.[3]??1):existing;
      input.type='range';input.min=Math.min(min,shown);input.max=Math.max(max,shown);input.step=step;input.value=shown;
      out.value=Number(shown).toFixed(step<1?2:0);
      input.onchange=()=>{const n=Number(input.value);change({[key]:alpha?[...liveValue(key).slice(0,3),n]:n});};
      input.oninput=()=>{
        out.value=Number(input.value).toFixed(step<1?2:0);
        if(key==='Status.nipStandRate'||key==='Parameter.voiceRate')input.onchange();
      };
      item.className='maker-range';item.append(label,input,out);box.append(item);
    }
    function color(box,label,key,sync=[key],enabled=true){
      const col=value(key);
      if(!Array.isArray(col)||col.length!==4)return;
      const item=document.createElement('label'),input=document.createElement('input');
      input.type='color';input.disabled=!enabled;
      input.value='#'+col.slice(0,3).map(n=>Math.round(255*Math.max(0,Math.min(1,n))).toString(16).padStart(2,'0')).join('');
      let frame;
      const apply=()=>{
        cancelAnimationFrame(frame);
        const rgb=input.value.slice(1).match(/../g).map(hex=>parseInt(hex,16)/255);
        change(Object.fromEntries(sync.filter(path=>Array.isArray(value(path))).map(path=>[path,[...rgb,liveValue(path)[3]]])));
      };
      input.oninput=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(apply);};
      input.onchange=apply;
      item.append(label,input);box.append(item);
    }
    function styles(cat,key,options,patch=row=>({[key]:row.id})){
      if(value(key)===undefined){message('这张卡的版本缺少该部位。');return;}
      styleGrid(it,cat,value(key),row=>change(patch(row),true),options);
    }
    function action(box,label,run){
      const button=document.createElement('button');button.type='button';button.textContent=label;
      button.onclick=run;box.append(button);return button;
    }
    if(mode==='profile'){
      const bar=block('maker-fields');
      for(const [field,label] of [['lastname','姓'],['firstname','名'],['nickname','昵称']]){
        const key='Parameter.'+field,item=document.createElement('label'),input=document.createElement('input');
        input.type='text';input.maxLength=64;input.value=value(key)??'';
        input.oninput=()=>change({[key]:input.value});item.append(label,input);bar.append(item);
      }
      const monthOrDay=(n,suffix)=>[[0,'未设置'],...Array.from({length:n},(_,i)=>[i+1,(i+1)+suffix])];
      const monthKey='Parameter.birthMonth',dayKey='Parameter.birthDay';
      for(const [field,label,options] of [
        ['personality','性格',numbered(KKS_PERSONALITIES)],['bloodType','血型',numbered(KKS_BLOOD_TYPES)],
        ['birthMonth','生日（月）',monthOrDay(12,'月')],['birthDay','生日（日）',monthOrDay(birthdayDays(value(monthKey)),'日')],
        ['clubActivities','社团',numbered(KKS_CLUBS)]
      ]){
        const key='Parameter.'+field,existing=value(key);
        if(existing===undefined)continue;
        const allowed=options.map(([id])=>id);
        if(!allowed.includes(existing))options.push([existing,'卡内值 '+existing]);
        select(bar,label,options,existing,next=>{
          const id=Number(next);if(!allowed.includes(id))return;
          const patch={[key]:id};
          if(key===monthKey&&liveValue(dayKey)>birthdayDays(id))patch[dayKey]=birthdayDays(id);
          change(patch,key===monthKey||key===dayKey);
        });
      }
      range(block(),'声音音高','Parameter.voiceRate');return;
    }
    if(mode==='wear'){
      const available=wear.flatMap((name,i)=>outfit.clothes.parts[i]&&(it.card.sex!==0||i!==2)?[[i,name]]:[]);
      if(!available.some(([i])=>i===wearSlot))wearSlot=available[0]?.[0]??0;
      chips(available,wearSlot,i=>{wearSlot=i;subpart=-1;});
      const root=coord+'.clothes.parts.'+wearSlot,top=outfit.clothes.parts[0]?.id;
      const composite=wearSlot===0&&[1,2].includes(top)&&outfit.clothes.subPartsId?.length;
      const cat=composite&&subpart>=0?(top===1?200:210)+subpart:Math.min(105+wearSlot,112);
      const key=cat>=200?coord+'.clothes.subPartsId.'+subpart:root+'.id';
      if(composite)chips([[-1,'上装样式'],...numbered(top===1?['上身样式','领口','领结']:['外套样式','内搭','领饰'])],subpart,i=>{subpart=i;},block('row sub'));
      if(wearSlot===0&&value(root+'.sleevesType')!==undefined){
        select(block('maker-fields'),'袖型',numbered(['标准','卷袖','短袖']),value(root+'.sleevesType'),key=>change({[root+'.sleevesType']:Number(key)}));
      }
      const selected=makerStyles(cat,it.card.sex).find(row=>row.id===value(key));
      const authored=selected?.defaultColors?.length?selected:composite&&subpart<0
        ?makerStyles(top===1?200:210,it.card.sex).find(row=>row.id===outfit.clothes.subPartsId[0]):null;
      const bar=block(),flags=authored?.colorFlags??selected?.colorFlags??15;
      const paths=['主色','辅色','饰色','配件色'].map((label,i)=>{
        const path=root+'.colorInfo.'+i+'.baseColor';
        color(bar,label,path,[path],!!(flags&(1<<i)));return path;
      });
      const reset=document.createElement('button');reset.textContent='恢复默认色';
      reset.disabled=!value(root+'.colorInfo');
      reset.onclick=()=>change(Object.fromEntries(paths.flatMap((path,i)=>{
        const base=it.coordinateCards.get(it.suit)||it.card.coordinates[it.suit];
        const col=authored?.defaultColors?.[i]||base.clothes.parts[wearSlot]?.colorInfo?.[i]?.baseColor||white;
        return value(path)?[[path,col]]:[];
      })),true);
      bar.append(reset);
      styles(cat,key,{none:cat<200},row=>{
        const patch={[key]:row.id};
        if(wearSlot===0&&cat===105&&value(root+'.sleevesType')!==undefined)patch[root+'.sleevesType']=0;
        if(!value(key)&&row.defaultColors?.length)for(const [i,path] of paths.entries())if(value(path))patch[path]=row.defaultColors[i];
        return patch;
      });
      return;
    }
    if(mode==='hair'){
      chips(numbered(hair),hairSlot,i=>{hairSlot=i;});
      const sync=action(block('row'),'发色同步到眉毛与阴毛',()=>{
        const rgb=liveValue('hair.parts.'+(hairSlot===4?0:hairSlot)+'.baseColor').slice(0,3);
        change(Object.fromEntries(['face.eyebrowColor','body.underhairColor'].filter(key=>value(key)).map(key=>[key,[...rgb,liveValue(key)[3]]])),true);
      });
      sync.disabled=!value('hair.parts.'+(hairSlot===4?0:hairSlot)+'.baseColor');
      if(hairSlot===4){styles(433,'hair.glossId');return;}
      const root='hair.parts.'+hairSlot,bar=block();
      for(const [name,field] of [['基础色','baseColor'],['发根色','startColor'],['发梢色','endColor'],['描边色','outlineColor'],['高光色','glossColor']]){
        const key=root+'.'+field;
        color(bar,name,key,it.hairSameSetting?[0,1,2,3].map(i=>'hair.parts.'+i+'.'+field):[key]);
      }
      toggle(bar,'同色同步',it.hairSameSetting,value=>{it.hairSameSetting=value;change({},true);});
      styles(101+hairSlot,root+'.id',{none:hairSlot>0});return;
    }
    if(mode==='body'){
      chips(numbered(['肤色','乳头','阴毛','晒痕']),bodySlot,i=>{if(i!==bodySlot){bodySlot=i;onContextChange(context());}});
      const bar=block();
      if(bodySlot===0){
        color(bar,'主肤色','body.skinMainColor');color(bar,'辅肤色','body.skinSubColor');
        range(bar,'皮肤光泽','body.skinGlossPower');
      }else if(bodySlot===1){
        color(bar,'乳头颜色','body.nipColor');range(bar,'乳头透明度','body.nipColor',{alpha:true});
        range(bar,'乳头光泽','body.nipGlossPower');range(bar,'乳晕大小','body.areolaSize');
        if(it.card.supportsNipStand)range(bar,'乳头挺立','Status.nipStandRate');
        styles(423,'body.nipId');
      }else if(bodySlot===2){
        color(bar,'阴毛颜色','body.underhairColor');styles(424,'body.underhairId',{none:true});
      }else{
        color(bar,'晒痕颜色','body.sunburnColor');range(bar,'晒痕透明度','body.sunburnColor',{alpha:true});
        styles(422,'body.sunburnId',{none:true});
      }
      return;
    }
    if(mode==='face'){
      chips(face.map(([,label],i)=>[i,label]),faceSlot,i=>{faceSlot=i;});
      const [cat,label,id,col]=face[faceSlot],bar=block();
      if(cat===408){
        chips(numbered(['左眼样式','右眼样式']),eye,i=>{eye=i;},block('row sub'));
        const iris=i=>'face.pupil.'+i;
        for(const [i,side] of ['左','右'].entries())for(const [tag,field] of [['眼色','baseColor'],['眼辅色','subColor']]){
          color(bar,side+tag,iris(i)+'.'+field,it.eyesSameSetting?[iris(0)+'.'+field,iris(1)+'.'+field]:undefined);
        }
        toggle(bar,'双眼同步',it.eyesSameSetting,value=>{it.eyesSameSetting=value;change({},true);});
        styles(cat,iris(eye)+'.id',{},row=>Object.fromEntries((it.eyesSameSetting?[0,1]:[eye]).map(i=>[iris(i)+'.id',row.id])));
      }else if(cat===410){
        chips(numbered(['上高光','下高光']),highlight,i=>{highlight=i;},block('row sub'));
        const root='face.hl'+(highlight?'Down':'Up');
        color(bar,'高光色',root+'Color');range(bar,'透明度',root+'Color',{alpha:true});
        styles(cat+highlight,root+'Id');
      }else{
        const root=cat>=401&&cat<405?(outfit.enableMakeup&&outfit.makeup?coord+'.makeup':'face.baseMakeup'):'face';
        if(col){color(bar,label+'颜色',root+'.'+col);range(bar,'透明度',root+'.'+col,{alpha:true});}
        styles(cat,root+'.'+id);
      }
      return;
    }
    const parts=outfit.accessories.parts;
    chips(numbered(Array.from({length:20},(_,i)=>'#'+(i+1))),accSlot,i=>{accSlot=i;},sub,i=>parts[i]?.type>120);
    const root=coord+'.accessories.parts.'+accSlot,part=parts[accSlot];
    if(!part){message('这张卡缺少该配件栏位。');return;}
    const cat=part.type>=121&&part.type<=130?part.type:120;
    browseCat??=cat;
    const byCategory=accessories.map((_,i)=>i===0?[]:makerStyles(120+i,it.card.sex).filter(row=>row.available&&!row.empty));
    const bar=block('maker-fields');
    function attach(row,nextCat){
      const patch={[root+'.type']:nextCat,[root+'.id']:row.id};
      if(row.parentKey&&part.parentKey!==undefined)patch[root+'.parentKey']=row.parentKey;
      if(cat!==nextCat&&row.defaultColors?.length)for(const [i,col] of row.defaultColors.entries()){
        if(part.color?.[i])patch[root+'.color.'+i]=col;
      }
      change(patch,true);
    }
    select(bar,'类别',accessories.map((name,i)=>[120+i,i?name+' ('+byCategory[i].length+')':name]),browseCat,key=>{
      browseCat=Number(key);
      if(browseCat===120)clear();else render();
    });
    function accessoryPatch(index,values){
      const target=coord+'.accessories.parts.'+index,available=parts[index];
      const patch=Object.fromEntries(['type','id','parentKey','hideCategory','noShake'].filter(key=>
        Object.hasOwn(available,key)&&Object.hasOwn(values,key)).map(key=>[target+'.'+key,values[key]]));
      for(const [i,col] of values.color.entries())if(available.color?.[i])patch[target+'.color.'+i]=col;
      for(const [i,vec] of values.addMove[2].entries())if(available.addMove?.[2]?.[i]){
        for(const [j,n] of vec.entries())patch[target+'.addMove.2.'+i+'.'+j]=n;
      }
      return patch;
    }
    function clear(){
      browseCat=120;
      change(accessoryPatch(accSlot,{
        type:120,id:0,parentKey:'',hideCategory:0,noShake:false,color:[white,white,white,white],
        addMove:[2,3,[[0,0,0],[0,0,0],[1,1,1],[0,0,0],[0,0,0],[1,1,1]]]
      }),true);
    }
    if(cat>120){
      const actions=block('row');
      const empty=parts.findIndex((item,i)=>i<20&&item.type===120);
      const pluginLinked=makerConflicts(it.card,{[root+'.id']:part.id},it.coordinateCards).length>0;
      const copyBtn=action(actions,'复制到空槽',()=>{
        if(empty<0||pluginLinked)return;
        const worn=getOutfit(makerPreview(it.card,it.makerEdits,it.coordinateCards)).accessories.parts[accSlot];
        const patch=accessoryPatch(empty,worn);
        accSlot=empty;change(patch,true);
      });
      copyBtn.disabled=empty<0||pluginLinked;
      if(pluginLinked)copyBtn.title='该配件依赖外部 MOD 插件引用，暂不支持直接跨槽复制';
      action(actions,'清空此槽',clear);
      const peer=part.parentKey?.replace(/_([lr])(?=_|$)/gi,(_,side)=>'_'+({l:'r',r:'l',L:'R',R:'L'})[side]);
      action(actions,'镜像到对侧',()=>{
        const patch={[root+'.parentKey']:peer};
        for(const offset of [0,3])for(const [row,axis] of [[offset,0],[offset+1,1],[offset+1,2]]){
          const key=root+'.addMove.2.'+row+'.'+axis;patch[key]=-liveValue(key);
        }
        change(patch,true);
      }).disabled=!peer||peer===part.parentKey;
      const fallback=makerStyles(cat,it.card.sex).find(row=>row.id===part.id)?.parentKey;
      const sockets=[...new Set([part.parentKey,fallback,...(it.makerSockets||[])].filter(Boolean))].sort();
      if(sockets.length)select(bar,'挂点',sockets.map(key=>[key,key]),part.parentKey,key=>change({[root+'.parentKey']:key},true));
      const colors=block();
      for(let i=0;i<4;i++)color(colors,'颜色 '+(i+1),root+'.color.'+i);
      const transform=block('maker-transform');
      chips(numbered(['调整 01','调整 02']),adjustment,i=>{adjustment=i;},block('row sub'));
      controls.insertBefore(controls.lastElementChild,transform);
      for(const [i,[name,min,max,step]] of [['位置',-100,100,.1],['旋转',-360,360,1],['缩放',.01,5,.01]].entries()){
        const box=document.createElement('fieldset'),legend=document.createElement('legend');legend.textContent=name;box.append(legend);transform.append(box);
        for(const [axis,label] of ['X','Y','Z'].entries())range(box,label,root+'.addMove.2.'+(3*adjustment+i)+'.'+axis,{min,max,step});
      }
    }
    if(browseCat===120){message('此栏位为空。');return;}
    const rows=byCategory[browseCat-120];
    if(!rows.length){message('此分类暂无可用款式'+(cat>120?'，原有佩戴已保留':''));return;}
    styleGrid(it,browseCat,cat===browseCat?part.id:null,row=>attach(row,browseCat),{rows});
  }
  search.oninput=render;
  return Object.assign(render,{context});
}
