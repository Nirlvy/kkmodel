import {readBoneEdits} from './native-face.js';
import {decode,encode} from '@msgpack/msgpack';

const fields=(group,first,names)=>names.split('|').map((name,i)=>({i:first+i,name,group}));
export const bodyFields=[
  ...fields('整体',0,'身高|头部大小|脖子宽度|脖子厚度'),...fields('整体',37,'肩宽|肩厚'),
  ...fields('胸部',4,'胸围大小|胸部高度|胸部朝向|胸部间距|胸部角度|胸部长度|胸部圆润度|乳晕隆起|乳头粗细|乳头长度'),
  ...fields('躯干',14,'上身肩宽|上身肩厚|上身宽度|上身厚度|下身宽度|下身厚度|腰部高度|腹部突出|腰上部宽度|腰上部厚度|腰下部宽度|腰下部厚度|臀部大小|臀部角度'),
  ...fields('四肢',28,'大腿上部宽度|大腿上部厚度|大腿下部宽度|大腿下部厚度|膝下宽度|膝下厚度|小腿肚|脚踝宽度|脚踝厚度'),
  ...fields('四肢',39,'上臂宽度|上臂厚度|肘部宽度|肘部厚度|前臂粗细')
].sort((a,b)=>a.i-b.i);
export const faceFields=[
  ...fields('脸型',0,'脸整体宽度|脸上部前后|脸上部上下|脸上部尺寸|脸下部前后|脸下部宽度'),
  ...fields('下巴',6,'下巴下部上下|下巴下部深度|下巴上下|下巴宽度|下巴前后|下巴尖上下|下巴尖前后|下巴尖宽度'),
  ...fields('脸颊',14,'颧骨宽度|颧骨前后|脸颊宽度|脸颊前后|脸颊上下'),
  ...fields('眉毛',19,'眉毛上下|眉毛间距|眉毛角度|眉内侧形状|眉外侧形状'),
  ...fields('眼睛',24,'上眼睑形状1|上眼睑形状2|上眼睑形状3|下眼睑形状1|下眼睑形状2|下眼睑形状3|眼睛上下|眼睛间距|眼睛前后|眼角角度|眼睛纵向大小|眼睛横向宽度|内眼角位置|外眼角上下'),
  ...fields('鼻子',38,'鼻尖高度|鼻子上下|鼻梁高度'),
  ...fields('嘴部',41,'嘴部上下|嘴部宽度|嘴部前后|上唇形状|下唇形状|嘴角形状'),
  ...fields('耳朵',47,'耳朵尺寸|耳朵Y轴角度|耳朵Z轴角度|耳朵上部形状|耳朵下部形状')
];
export const KKS_BLOOD_TYPES=['A','B','O','AB'];
export const KKS_CLUBS=['回家部','泳部','漫画研究部','啦啦队部','茶道部','田径部'];
export const KKS_PERSONALITIES=[
  '性感','大小姐','高飞车','小恶魔','神秘的','电波系','大和抚子','假小子','纯真无垢','单纯',
  '中二','母性','御姐','辣妹','不良少女','充满活力','高傲冷酷','乖僻的','不幸少女','文学少女',
  '扭扭捏捏','正统派女主角','赶时髦的','宅女','病娇','懒散的','无口','倔强的','老气的','直率冷酷',
  '友好的','好胜的','真诚的','艳丽的','海归子女','方言娘','抖S','无感情','一丝不苟','海岛少女',
  '高洁（高潔）','仆娘（ボクっ娘）','天真烂漫（天真爛漫）','情绪高涨（ノリノリ）'
];
export const birthdayDays=month=>[31,31,29,31,30,31,30,31,31,30,31,30,31][month]??31;
export const profileName=p=>[p.lastname,p.firstname].filter(Boolean).join(' ')||p.nickname||p.fullname||'未命名角色';
export const hairNames=['后发','前发','侧发','额外发束'];
export const wearNames=['上装','下装','内搭上衣','内搭下装','手套','连裤袜','袜子','室内鞋','室外鞋'];
export function labelFor(game,kind,index){
  if(kind==='acc')return '配件 '+(index+1);
  if(kind==='hair')return hairNames[index]||'发型 '+index;
  return (game==='KKS'&&index===8?'鞋履 B':game==='KKS'&&index===7?'鞋履 A':wearNames[index])||'服装 '+index;
}
export const suitNames=(game)=>game==='KK'?['校内服','放学服','运动服','泳装','社团服','便装','睡衣']:['便装','泳装','睡衣','浴室'];
const td=new TextDecoder(),safeDecode=b=>decode(b,{maxArrayLength:200000,maxMapLength:100000,maxStrLength:32*1024*1024});
const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const requireValid=(ok,msg)=>{if(!ok)throw new Error(msg);};
export function concat(parts){const total=parts.reduce((n,x)=>n+x.length,0);const bytes=new Uint8Array(total);let off=0;for(const x of parts){bytes.set(x,off);off+=x.length;}return bytes;}
function lengthBuffer(n,wide=false){const b=new Uint8Array(wide?8:4);wide?view(b).setBigUint64(0,BigInt(n),true):view(b).setUint32(0,n,true);return b;}
function withLength(b){return concat([lengthBuffer(b.length),b]);}
function cardString(value){
  const bytes=new TextEncoder().encode(value),length=[];
  let n=bytes.length;
  for(;n>=128;n>>>=7)length.push((n&127)|128);
  length.push(n);return concat([Uint8Array.from(length),bytes]);
}
class Cursor{
  constructor(b){this.b=b;this.pos=0;}
  take(n){requireValid(Number.isSafeInteger(n)&&n>=0&&n<=this.b.length-this.pos,'卡内数据长度异常');const r=this.b.subarray(this.pos,this.pos+n);this.pos+=n;return r;}
  u32(){return view(this.take(4)).getUint32(0,true);}
  str(){let n=0;for(let i=0;i<5;i++){const a=this.take(1)[0];n+=(a&127)*2**(7*i);if(!(a&128))return td.decode(this.take(n));}throw new Error('卡头字符串损坏');}
  field(){return this.take(this.u32());}
}
// Walk MessagePack extents to splice an edited value without repacking its neighbours.
function token(b,p){
  const t=b[p],v=view(b);
  if(t===undefined)throw new Error('不完整的卡片字段');
  if(t<128||t>=224||[192,194,195].includes(t))return [p+1,0,false];
  if(t>=160&&t<192)return [p+1+(t&31),0,false];
  if(t>=128&&t<160)return [p+1,t<144?(t&15)*2:(t&15),t<144];
  const fixed={202:4,203:8,204:1,205:2,206:4,207:8,208:1,209:2,210:4,211:8,212:2,213:3,214:5,215:9,216:17};
  if(t in fixed)return [p+1+fixed[t],0,false];
  const sizes={196:1,197:2,198:4,199:1,200:2,201:4,217:1,218:2,219:4,220:2,221:4,222:2,223:4};
  const k=sizes[t];if(!k)throw new Error('不支持的 MessagePack 字段');
  const n=k===1?v.getUint8(p+1):k===2?v.getUint16(p+1):v.getUint32(p+1);
  const h=p+1+k;
  if(t>=220)return [h,t>=222?n*2:n,t>=222];
  return [h+n+(t>=199&&t<=201?1:0),0,false];
}
function endOf(b,p,depth=0){
  requireValid(depth<96,'字段嵌套过深');let [end,count]=token(b,p);
  requireValid(end<=b.length&&count<=b.length-end,'无效字段长度');
  for(let i=0;i<count;i++)end=endOf(b,end,depth+1);return end;
}
function child(b,key){
  const [h,n,map]=token(b,0);let p=h;
  for(let i=0;i<n;){
    let match;
    if(map){const e=endOf(b,p);match=safeDecode(b.subarray(p,e))===key;p=e;i++;}
    else match=i===key;
    const e=endOf(b,p);if(match)return [p,e];p=e;i++;
  }
  throw new Error('缺少字段 '+key);
}
function at(b,path){let a=b;for(const k of path){const [s,e]=child(a,k);a=a.subarray(s,e);}return a;}
const splice=(b,s,e,repl)=>concat([b.subarray(0,s),repl,b.subarray(e)]);
function setAt(b,path,repl){const old=at(b,path),s=old.byteOffset-b.byteOffset;return splice(b,s,s+old.length,repl);}
function getPngEnd(b){
  requireValid(b.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v),'请选择 PNG 原始人物卡');
  const v=view(b);let p=8;
  while(p+12<=b.length){const n=v.getUint32(p),type=v.getUint32(p+4);p+=n+12;requireValid(p<=b.length,'PNG 数据截断');if(type===0x49454e44)return p;}throw new Error('找不到 PNG 结束块');
}
export async function digest(bytes){const h=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));return [...h].map(x=>x.toString(16).padStart(2,'0')).join('');}
function subFields(b,n){const c=new Cursor(b),items=[];for(let i=0;i<n;i++)items.push(c.field());return {items,tail:b.subarray(c.pos)};}
function modInfo(raw){
  if(!raw)return {plugins:false,links:[]};
  try{
    const mod=raw instanceof Uint8Array?safeDecode(raw):raw,list=mod['com.bepis.sideloader.universalautoresolver']?.[1]?.info||[];
    return {plugins:Object.keys(mod).length>0,links:list.map(r=>{try{return safeDecode(r);}catch{return null;}}).filter(Boolean)};
  }catch{return {plugins:true,links:[]};}
}
function materialInfo(extra){
  const me=extra?.['com.deathweasel.bepinex.materialeditor']?.[1]||{},out={};
  for(const [key,field,empty] of [
    ['floats','MaterialFloatPropertyList',[]],['colors','MaterialColorPropertyList',[]],
    ['shaders','MaterialShaderList',[]],['renderers','RendererPropertyList',[]],
    ['props','MaterialTexturePropertyList',[]],['tex','TextureDictionary',{}]
  ]){
    try{out[key]=me[field]?safeDecode(me[field]):empty;}catch{out[key]=empty;}
  }
  try{out.boneEdits=readBoneEdits(extra?.['KKABMPlugin.ABMData']?.[1]?.boneData);}catch{}
  try{const co=extra?.KCOX?.[1];if(co?.Overlays)out.clothes=safeDecode(co.Overlays);}catch{}
  try{const so=extra?.KSOX?.[1];if(so?.Lookup)out.overlay={lookup:safeDecode(so.Lookup),images:so};}catch{}
  return out;
}
function coordinateData(bytes){
  const p=new Cursor(bytes),raw=p.field(),tail=bytes.subarray(p.pos),accRaw=p.field(),accTail=bytes.subarray(p.pos);
  let enableMakeup=false,makeup=null,makeupRaw,makeupTail;
  if(accTail.length>=5)try{
    enableMakeup=p.take(1)[0]===1;makeupRaw=p.field();makeup=safeDecode(makeupRaw);makeupTail=bytes.subarray(p.pos);
  }catch{enableMakeup=false;}
  const clothes=safeDecode(raw),accessories=safeDecode(accRaw);
  requireValid(Array.isArray(clothes?.parts)&&Array.isArray(accessories?.parts),'服装卡部件数据无效');
  return {raw,tail,accRaw,accTail,clothes,accessories,enableMakeup,makeup,makeupRaw,makeupTail};
}
function coordinateExtra(tail){
  if(!tail.length)return null;
  const c=new Cursor(tail);
  try{
    if(c.str()==='KKEx'){
      c.u32();
      return safeDecode(c.field());
    }
    c.pos=0;
    return safeDecode(c.field());
  }catch{
    try{return safeDecode(tail);}catch{return null;}
  }
}
export function readCoordinateCard(input){
  const b=input instanceof Uint8Array?input:new Uint8Array(input),pngEnd=getPngEnd(b),c=new Cursor(b);
  c.pos=pngEnd;c.u32();requireValid(c.str()==='【KoiKatuClothes】','请选择 KK / KKS 原始服装卡');
  c.str();const name=c.str(),coord=coordinateData(c.field()),extra=coordinateExtra(b.subarray(c.pos));
  return {isCoordinate:true,png:b.subarray(0,pngEnd),name:name||'未命名服装卡',...coord,...modInfo(extra),nativeMaterial:materialInfo(extra),original:b};
}
export function readCard(input){
  const b=input instanceof Uint8Array?new Uint8Array(input.buffer,input.byteOffset,input.byteLength):new Uint8Array(input);
  const pngEnd=getPngEnd(b);requireValid(pngEnd<b.length,'这张 PNG 是普通图片，缺少人物卡数据。请下载原文件。');
  const c=new Cursor(b);c.pos=pngEnd;c.u32();const magic=c.str();
  const game=({'【KoiKatuChara】':'KK','【KoiKatuCharaSun】':'KKS'})[magic];
  requireValid(game,'只支持恋活一代和 Sunshine 的人物卡');c.str();
  const coverPng=b.subarray(0,pngEnd),headerMid=b.subarray(pngEnd,c.pos),facePng=c.field();
  const indexBytes=c.field(),idx=safeDecode(indexBytes);
  const entries=idx.lstInfo;requireValid(Array.isArray(entries)&&entries.length<=512,'卡片目录无效');
  const payload=c.take(Number(view(c.take(8)).getBigUint64(0,true)));
  const suffix=b.subarray(c.pos),blocks=new Map();
  let end=0;
  for(const e of [...entries].sort((a,b)=>a.pos-b.pos)){
    requireValid(Number.isSafeInteger(e.pos)&&Number.isSafeInteger(e.size)&&e.pos>=end&&e.size>=0&&e.size<=payload.length-e.pos&&!blocks.has(e.name),'卡片分块无效');
    blocks.set(e.name,payload.subarray(e.pos,e.pos+e.size));end=e.pos+e.size;
  }
  for(const k of ['Custom','Parameter','Coordinate'])requireValid(blocks.has(k),'缺少 '+k);
  const custom=subFields(blocks.get('Custom'),3);const [faceBytes,bodyBytes,hairBytes]=custom.items;
  const body=safeDecode(bodyBytes),hair=safeDecode(hairBytes),param=safeDecode(blocks.get('Parameter')),face=safeDecode(faceBytes);
  requireValid(Array.isArray(body.shapeValueBody)&&body.shapeValueBody.length>=40&&Array.isArray(hair.parts),'无法识别的体型或发型版本');
  const coordBins=safeDecode(blocks.get('Coordinate'));requireValid(Array.isArray(coordBins)&&coordBins.length>0&&coordBins.length<=128,'穿搭区块无效');
  const coordinates=coordBins.map(coordinateData);
  const status=blocks.has('Status')?safeDecode(blocks.get('Status')):{};
  let nativeMaterial={};
  try{if(blocks.has('KKEx'))nativeMaterial=materialInfo(safeDecode(blocks.get('KKEx')));}catch{}
  return {nativeMaterial,supportsNipStand:Object.hasOwn(status,'nipStandRate'),hideEyesHighlight:status.hideEyesHighlight===true,savedSuit:status.coordinateType,backSuit:status.backCoordinateType,
    shoesType:status.shoesType,clothesState:status.clothesState,showAccessory:status.showAccessory,
    original:b,png:coverPng,coverPng,headerMid,facePng,game,indexBytes,payload,suffix,entries,blocks,custom,body,hair,face,parameter:param,coordinates,coordBins,
    sex:param.sex,exType:param.exType??0,nipStandRate:Number.isFinite(status.nipStandRate)?Math.max(0,Math.min(1,status.nipStandRate)):0,name:profileName(param),
    ...modInfo(blocks.get('KKEx'))};
}
export function slotKey(kind,n,coord=0){return kind==='hair'?'hair/'+n:kind+'/'+coord+'/'+n;}
export async function inventory(card,sourceId){
  const rows=[];
  async function append(kind,slot,coord,data,raw,extra){
    if(!data||!Number.isInteger(data.id))return;
    const variant=await digest(extra?concat([withLength(raw),extra]):raw);
    // Extended cards may override arbitrary pieces. Isolate their records by donor to avoid merging unrelated mods.
    const scope=card.plugins?sourceId:'base';
    const asset=[card.game,card.sex,kind,slot,...(kind==='acc'?[data.type]:[]),data.id,scope].join(':');
    rows.push({key:asset+':'+variant,asset,kind,slot,id:data.id,sex:card.sex,game:card.game,sourceId,plugins:card.plugins,coord,
      part:data,label:labelFor(card.game,kind,slot)+' #'+data.id,color:kind==='hair'?data.baseColor:data.colorInfo?.[0]?.baseColor,raw:raw.slice(),extra:extra?.slice()||null});
  }
  for(const [i,x] of card.hair.parts.entries())await append('hair',i,0,x,at(card.custom.items[2],['parts',i]),null);
  for(const [j,c] of card.coordinates.entries()){
    for(const [i,x] of (c.accessories?.parts||[]).entries())if(x.type>0&&x.type!==120)await append('acc',i,j,x,at(c.accRaw,['parts',i]),null);
    for(const [i,x] of (c.clothes.parts||[]).entries())await append('wear',i,j,x,at(c.raw,['parts',i]),i===0&&c.clothes.subPartsId?at(c.raw,['subPartsId']):null);
  }
  return rows;
}
function editShape(bytes,key,original,values,fields){
  let result=bytes;
  for(const {i} of fields){
    const val=values?.[i],base=original?.[i];
    if(val===undefined||base===undefined||val===base)continue;
    requireValid(Number.isFinite(val)&&val>=Math.min(0,Math.floor(base*100)/100)&&val<=Math.max(1,Math.ceil(base*100)/100),'捏形参数超出编辑范围');
    if(result===bytes)result=bytes.slice();
    const raw=at(result,[key,i]);
    requireValid(raw[0]===202||raw[0]===203,'此卡捏形数值编码不支持写入');
    if(raw[0]===202)view(raw).setFloat32(1,val);else view(raw).setFloat64(1,val);
  }
  return result;
}

const makerTypes=[
  [/^Parameter\.(lastname|firstname|nickname)$/, 'name'],
  [/^Parameter\.(personality|bloodType|birthMonth|birthDay|clubActivities)$/, 'profile'],
  [/^Parameter\.voiceRate$/, 'unit'],
  [/^face\.(headId|eyebrowId|eyeline(Up|Down)Id|hl(Up|Down)Id|noseId)$/, 'id'],
  [/^face\.(eyebrowColor|eyelineColor|hl(Up|Down)Color)$/, 'color'],
  [/^face\.pupil\.[01]\.id$/, 'id'],
  [/^face\.pupil\.[01]\.(baseColor|subColor)$/, 'color'],
  [/^(face\.baseMakeup|coordinates\.\d+\.makeup)\.(eyeshadow|cheek|lip)Id$/, 'id'],
  [/^(face\.baseMakeup|coordinates\.\d+\.makeup)\.(eyeshadow|cheek|lip)Color$/, 'color'],
  [/^body\.(nipId|underhairId|sunburnId)$/, 'id'],
  [/^body\.(skin(Main|Sub)Color|nipColor|underhairColor|sunburnColor)$/, 'color'],
  [/^body\.(skinGlossPower|nipGlossPower|areolaSize)$|^Status\.nipStandRate$/, 'unit'],
  [/^hair\.(glossId|parts\.[0-3]\.id)$/, 'id'],
  [/^hair\.parts\.[0-3]\.(base|start|end|outline|gloss)Color$/, 'color'],
  [/^coordinates\.\d+\.clothes\.(parts\.[0-8]\.id|subPartsId\.[0-2])$/, 'id'],
  [/^coordinates\.\d+\.clothes\.parts\.0\.sleevesType$/, 'sleeves'],
  [/^coordinates\.\d+\.clothes\.parts\.[0-8]\.colorInfo\.[0-3]\.baseColor$/, 'color'],
  [/^coordinates\.\d+\.accessories\.parts\.(\d|1\d)\.type$/, 'category'],
  [/^coordinates\.\d+\.accessories\.parts\.(\d|1\d)\.id$/, 'id'],
  [/^coordinates\.\d+\.accessories\.parts\.(\d|1\d)\.hideCategory$/, 'id'],
  [/^coordinates\.\d+\.accessories\.parts\.(\d|1\d)\.noShake$/, 'boolean'],
  [/^coordinates\.\d+\.accessories\.parts\.(\d|1\d)\.parentKey$/, 'socket'],
  [/^coordinates\.\d+\.accessories\.parts\.(\d|1\d)\.color\.[0-3]$/, 'color'],
  [/^coordinates\.\d+\.accessories\.parts\.(\d|1\d)\.addMove\.2\.[0-5]\.[0-2]$/, 'transform']
];
const profileBounds={personality:[0,KKS_PERSONALITIES.length-1],bloodType:[0,3],birthMonth:[0,12],birthDay:[0,31],clubActivities:[0,5]};
const unit=n=>Number.isFinite(n)&&n>=0&&n<=1;
const makerPath=key=>key.split('.').map(k=>/^\d+$/.test(k)?Number(k):k);
export function makerValue(object,key){return makerPath(key).reduce((value,part)=>value?.[part],object);}
function makerLeaves(card,edits){
  if(Object.hasOwn(edits||{},'Parameter.birthMonth')||Object.hasOwn(edits||{},'Parameter.birthDay')){
    const month=edits['Parameter.birthMonth']??card.parameter.birthMonth;
    const day=edits['Parameter.birthDay']??card.parameter.birthDay;
    requireValid((month===undefined||Number.isInteger(month)&&month>=0&&month<=12)&&
      (day===undefined||Number.isInteger(day)&&day>=0&&day<=birthdayDays(month)),'生日日期超出该月份的天数');
  }
  return Object.entries(edits||{}).map(([key,value])=>{
    const type=makerTypes.find(([pattern])=>pattern.test(key))?.[1];
    const path=makerPath(key);
    const valid=type==='id'?Number.isSafeInteger(value)&&value>=0&&value<=0x7fffffff:
      type==='color'?Array.isArray(value)&&value.length===4&&value.every(unit):
      type==='unit'?unit(value):type==='category'?Number.isInteger(value)&&value>=120&&value<=130:
      type==='socket'?typeof value==='string'&&/^[a-z0-9_]{0,80}$/i.test(value):
      type==='transform'?Number.isFinite(value)&&Math.abs(value)<=10000:
      type==='boolean'?typeof value==='boolean':
      type==='sleeves'?[0,1,2].includes(value):
      type==='name'?typeof value==='string'&&Array.from(value).length<=64:
      type==='profile'?Number.isInteger(value)&&value>=profileBounds[path[1]][0]&&value<=profileBounds[path[1]][1]:false;
    requireValid(valid,'造型字段或数值无效 '+key);
    return {key,path,type,value};
  });
}
const makerHair=['HairBack','HairFront','HairSide','HairOption'];
const makerWear=['ClothesTop','ClothesBot','ClothesBra','ClothesShorts','ClothesGloves','ClothesPanst','ClothesSocks','ClothesShoesInner','ClothesShoesOuter'];
function resolverFields(path,top){
  const [root,a,b,c,d,e]=path;
  if(root==='hair'&&a==='parts'&&c==='id')return ['ChaFileHair.'+makerHair[b]];
  if(root==='hair'&&a==='glossId')return ['ChaFileHair.glossId','ChaFileHair.HairGloss'];
  if(root==='body'&&a.endsWith('Id'))return ['ChaFileBody.'+a];
  if(root==='face'){
    if(a==='pupil'&&c==='id')return ['ChaFileFace.Pupil'+(b+1)];
    if(a==='baseMakeup'&&b.endsWith('Id'))return ['ChaFileMakeup.'+b];
    if(a.endsWith('Id'))return ['ChaFileFace.'+a];
  }
  if(root==='coordinates'){
    if(b==='makeup'&&c.endsWith('Id'))return ['ChaFileMakeup.'+c];
    if(b==='accessories'&&(e==='id'||e==='type'))return ['accessory'+d+'.ChaFileAccessory.PartsInfo.id'];
    if(b==='clothes'&&e==='id')return ['ChaFileClothes.'+makerWear[d],...(d===5?['ChaFileClothes.ClothesPants']:[])];
    if(b==='clothes'&&c==='subPartsId')return ['ChaFileClothes.Clothes'+(top===2?'Jacket':'Sailor')+'Sub'+'ABC'[d]];
  }
  return [];
}
function materialTarget(path){
  const [root,a,b,c,d,e]=path;
  const style=/^(id|type|.*Id)$/.test(String(path.at(-1)))||c==='subPartsId';
  if(root==='hair'&&a==='parts')return {type:3,slot:b,style};
  if(root==='coordinates'&&b==='clothes')return {type:1,slot:c==='subPartsId'?0:d,suit:a,style};
  if(root==='coordinates'&&b==='accessories'&&!['parentKey','addMove'].includes(e))return {type:2,slot:d,suit:a,style};
  if(root==='body')return {type:4,style,name:/body|skin|mnpa|mnpb/i};
  if(root==='face'){
    const name=a.startsWith('eyebrow')?/mayuge/i:a.startsWith('eyeline')?/eyeline/i:
      a==='noseId'?/noseline/i:a==='pupil'||a.startsWith('hl')?/hitomi/i:/face/i;
    return {type:4,style,name};
  }
  if(b==='makeup')return {type:4,style,name:/face/i};
  return null;
}
function matchesMaterial(row,target,list){
  return target&&row.ObjectType===target.type&&(target.type===4||row.Slot===target.slot)&&
    (target.suit===undefined||(row.CoordinateIndex??0)===target.suit)&&
    (!target.name||target.name.test(row.MaterialName||row.RendererName||''))&&
    (target.style||list==='colors'&&/^_?(color[234]?|linecolor|specularcolor)$/i.test(row.Property));
}
function overlayTargets([root,field,index]){
  if(root==='face'&&field==='pupil')return index===0?[8]:[10,8];
  if(root==='face'&&['headId','baseMakeup'].includes(field))return [2];
  if(root==='body'&&['skinMainColor','skinSubColor'].includes(field))return [4];
  return [];
}
function makerTarget(card,coordinateCards,path){
  if(path[0]!=='coordinates')return {owner:card,prefix:'',top:0,material:materialTarget(path)};
  const coord=coordinateCards.get(path[1]),suit=coord||card.coordinates[path[1]];
  requireValid(suit,'造型穿搭编号无效');
  const material=materialTarget(path);
  return {owner:coord||card,prefix:coord?'':'outfit'+path[1]+'.',top:suit.clothes.parts[0]?.id,
    material:coord&&material?{...material,suit:0}:material};
}
export function makerConflicts(card,edits,coordinateCards=new Map()){
  return makerLeaves(card,edits).filter(({path,value})=>{
    const {owner,prefix,top,material}=makerTarget(card,coordinateCards,path);
    const fields=resolverFields(path,top);
    const matchesSlot=r=>fields.some(field=>prefix+field===(owner.isCoordinate?r.Property?.replace(/^outfit\d+\./,''):r.Property));
    let unresolvedModAcc=false;
    if(path[0]==='coordinates'&&path[2]==='accessories'&&path[5]==='id'){
      const suit=coordinateCards.get(path[1])||card.coordinates[path[1]];
      const accType=edits?.[`coordinates.${path[1]}.accessories.parts.${path[4]}.type`]??suit?.accessories?.parts?.[path[4]]?.type;
      unresolvedModAcc=!!owner.links?.some(r=>!matchesSlot(r)&&(r.LocalSlot===value||(r.Slot===value&&r.CategoryNo===accType)));
    }
    return unresolvedModAcc||
      owner.links?.some(matchesSlot)||
      Object.entries(owner.nativeMaterial||{}).some(([list,rows])=>Array.isArray(rows)&&rows.some(row=>matchesMaterial(row,material,list)))||
      Object.values(owner.nativeMaterial?.overlay?.lookup||{}).some(row=>overlayTargets(path).some(index=>row?.[index]));
  }).map(({key})=>key);
}
export function makerPreview(card,edits,coordinateCards=new Map()){
  if(!card)return {card,coordinates:coordinateCards};
  const leaves=makerLeaves(card,edits);
  if(!leaves.length)return {card,coordinates:coordinateCards};
  const effective={...card,coordinates:card.coordinates.slice()},presets=new Map(coordinateCards);
  const copies=new Map(),targets=new Map();
  for(const {path,value} of leaves){
    const [root,index,section,...rest]=path;
    const target=makerTarget(card,coordinateCards,path),fields=resolverFields(path,target.top);
    const rules=targets.get(target.owner)||[];
    rules.push({...target,fields,overlays:overlayTargets(path)});targets.set(target.owner,rules);
    if(root==='Status'){effective.nipStandRate=value;continue;}
    const key=root==='coordinates'?root+'.'+index+'.'+section:root==='Parameter'?'parameter':root;
    if(!copies.has(key)){
      if(root==='coordinates'){
        const preset=presets.has(index),list=preset?presets:effective.coordinates;
        const outfit={...(preset?list.get(index):list[index])};
        if(preset)list.set(index,outfit);else list[index]=outfit;
        outfit[section]=structuredClone(outfit[section]);copies.set(key,outfit[section]);
      }else{effective[key]=structuredClone(card[key]);copies.set(key,effective[key]);}
    }
    const leaf=root==='coordinates'?rest:path.slice(1),base=copies.get(key);
    const parent=leaf.slice(0,-1).reduce((r,k)=>r?.[k],base),field=leaf.at(-1);
    requireValid(parent&&Object.hasOwn(parent,field),'此卡版本缺少造型字段 '+path.join('.'));
    parent[field]=value;
  }
  if(copies.has('parameter'))effective.name=profileName(effective.parameter);
  function filter(owner,source){
    const rules=targets.get(source)||[];
    owner.links=(source.links||[]).filter(r=>!rules.some(({fields,prefix})=>fields.some(field=>
      prefix+field===(source.isCoordinate?r.Property?.replace(/^outfit\d+\./,''):r.Property))));
    const material={...source.nativeMaterial};
    for(const [key,rows] of Object.entries(material))if(Array.isArray(rows)){
      material[key]=rows.filter(row=>!rules.some(rule=>matchesMaterial(row,rule.material,key)));
    }
    if(material.overlay){
      const hidden=new Set(rules.flatMap(rule=>rule.overlays));
      if(hidden.size)material.overlay={...material.overlay,lookup:Object.fromEntries(
        Object.entries(material.overlay.lookup||{}).map(([key,row])=>[key,Object.fromEntries(
          Object.entries(row||{}).filter(([index])=>!hidden.has(Number(index))))]))};
    }
    owner.nativeMaterial=material;
  }
  filter(effective,card);
  for(const [i,preset] of coordinateCards)if(targets.has(preset)){
    const copy={...presets.get(i)};filter(copy,preset);presets.set(i,copy);
  }
  return {card:effective,coordinates:presets};
}
function writeLeaf(bytes,path,value,type){
  const old=at(bytes,path);
  if(type==='color'){
    for(const [i,n] of value.entries())bytes=writeLeaf(bytes,[...path,i],n,'unit');
    return bytes;
  }
  if(['unit','transform'].includes(type)){
    const wide=old[0]===203,number=new Uint8Array(wide?9:5);number[0]=wide?203:202;
    if(wide)view(number).setFloat64(1,value);else view(number).setFloat32(1,value);
    return setAt(bytes,path,number);
  }
  return setAt(bytes,path,encode(value));
}
function editedCoordinate(card,index,changes,leaves,coordinateCards){
  const external=coordinateCards.get(index),base=external||card.coordinates[index];
  requireValid(card.coordinates[index]&&!external?.plugins,'请选择原版服装卡进行 PNG 导出');
  const c={...base};
  for(const [target,entry] of changes){
    const [kind,a,z]=target.split('/'),slot=Number(z);
    if(kind==='hair'||Number(a)!==index)continue;
    requireValid(entry.game===card.game&&entry.sex===card.sex&&entry.kind===kind&&entry.slot===slot,'选中部件与目标卡不兼容');
    requireValid(!card.plugins&&!entry.plugins,'含插件的卡跨部件换装请使用工程包；可单独导出身体修改');
    if(kind==='acc')c.accRaw=setAt(c.accRaw,['parts',slot],entry.raw);
    else{
      c.raw=setAt(c.raw,['parts',slot],entry.raw);
      if(slot===0&&entry.extra)c.raw=setAt(c.raw,['subPartsId'],entry.extra);
    }
  }
  for(const {path,value,type} of leaves){
    const [root,suit,section,...leaf]=path;
    if(root!=='coordinates'||suit!==index)continue;
    const field={clothes:'raw',accessories:'accRaw',makeup:'makeupRaw'}[section];
    requireValid(c[field],'此卡版本缺少造型字段 '+path.join('.'));
    c[field]=writeLeaf(c[field],leaf,value,type);
  }
  const tail=c.makeupRaw!==base.makeupRaw?concat([c.accTail.subarray(0,1),withLength(c.makeupRaw),c.makeupTail]):c.accTail;
  return concat([withLength(c.raw),withLength(c.accRaw),tail]);
}
function checkedLeaves(card,makerEdits,coordinateCards){
  const conflicts=makerConflicts(card,makerEdits,coordinateCards);
  requireValid(!conflicts.length,'插件覆盖的造型字段需保存在工程包：'+conflicts.join('、'));
  return makerLeaves(card,makerEdits);
}
function checkCover(png){requireValid(png instanceof Uint8Array&&getPngEnd(png)===png.length,'请提供完整的 PNG 图片');}
export function exportCoordinateCard(card,suit,changes=new Map(),{coverPng=card.coverPng,name, makerEdits,coordinateCards=new Map()}={}){
  checkCover(coverPng);
  const edits=Object.fromEntries(Object.entries(makerEdits||{}).filter(([key])=>key.startsWith('coordinates.'+suit+'.')));
  const coord=editedCoordinate(card,suit,changes,checkedLeaves(card,edits,coordinateCards),coordinateCards);
  const label=name||coordinateCards.get(suit)?.name||suitNames(card.game)[suit]||'穿搭 '+(suit+1);
  return concat([coverPng,lengthBuffer(100),cardString('【KoiKatuClothes】'),cardString('0.0.0'),cardString(label),withLength(coord)]);
}
export function exportCard(card,bodyValues,changes=new Map(),{includeGear=true,faceValues,nipStandRate,makerEdits,coordinateCards=new Map(),coverPng,facePng}={}){
  if(!includeGear)changes=new Map();
  if(coverPng!==undefined)checkCover(coverPng);
  if(facePng!==undefined)checkCover(facePng);
  const [faceBytes,bodyBytes]=card.custom.items;
  let face=editShape(faceBytes,'shapeValueFace',card.face.shapeValueFace,faceValues,faceFields);
  let body=editShape(bodyBytes,'shapeValueBody',card.body.shapeValueBody,bodyValues,bodyFields);
  const statusChanged=nipStandRate!==undefined&&nipStandRate!==card.nipStandRate;
  const leaves=checkedLeaves(card,makerEdits,coordinateCards);
  let hair=card.custom.items[2],status=card.blocks.get('Status'),bins=card.blocks.get('Coordinate'),parameter=card.blocks.get('Parameter');
  const outfits=new Set(coordinateCards.keys());
  for(const [target,entry] of changes){
    const [kind,index]=target.split('/');
    if(kind!=='hair'){outfits.add(Number(index));continue;}
    const slot=Number(index);
    requireValid(entry.game===card.game&&entry.sex===card.sex&&entry.kind===kind&&entry.slot===slot,'选中部件与目标卡不兼容');
    requireValid(!card.plugins&&!entry.plugins,'含插件的卡跨部件换装请使用工程包；可单独导出身体修改');
    hair=setAt(hair,['parts',slot],entry.raw);
  }
  if(statusChanged){
    requireValid(unit(nipStandRate)&&status,'此卡版本没有可编辑的乳头挺立字段');
    status=writeLeaf(status,['nipStandRate'],nipStandRate,'unit');
  }
  for(const {path,value,type} of leaves){
    const [root,...rest]=path;
    if(root==='face')face=writeLeaf(face,rest,value,type);
    if(root==='body')body=writeLeaf(body,rest,value,type);
    if(root==='hair')hair=writeLeaf(hair,rest,value,type);
    if(root==='Parameter')parameter=writeLeaf(parameter,rest,value,type);
    if(root==='Status'){
      requireValid(status,'此卡版本缺少状态区块');status=writeLeaf(status,rest,value,type);
    }
    if(root==='coordinates')outfits.add(rest[0]);
  }
  const replacements=new Map();
  if(status!==card.blocks.get('Status'))replacements.set('Status',status);
  if(parameter!==card.blocks.get('Parameter'))replacements.set('Parameter',parameter);
  if(face!==faceBytes||body!==bodyBytes||hair!==card.custom.items[2])replacements.set('Custom',concat([withLength(face),withLength(body),withLength(hair),card.custom.tail]));
  for(const index of outfits)bins=setAt(bins,[index],encode(editedCoordinate(card,index,changes,leaves,coordinateCards)));
  if(outfits.size)replacements.set('Coordinate',bins);
  if(!replacements.size&&coverPng===undefined&&facePng===undefined)return card.original.slice();
  const prefix=concat([coverPng??card.coverPng,card.headerMid,withLength(facePng??card.facePng)]);
  const fields=[],positions=new Map();let off=0,last=0;
  for(const e of [...card.entries].sort((a,b)=>a.pos-b.pos)){
    const gap=card.payload.subarray(last,e.pos);fields.push(gap);off+=gap.length;
    const data=replacements.get(e.name)||card.blocks.get(e.name);positions.set(e.name,[off,data.length]);fields.push(data);off+=data.length;last=e.pos+e.size;
  }
  fields.push(card.payload.subarray(last));const payload=concat(fields);
  let idx=card.indexBytes;
  for(const [i,e] of card.entries.entries()){
    const [pos,size]=positions.get(e.name);
    if(e.pos!==pos)idx=setAt(idx,['lstInfo',i,'pos'],encode(pos));
    if(e.size!==size)idx=setAt(idx,['lstInfo',i,'size'],encode(size));
  }
  return concat([prefix,withLength(idx),lengthBuffer(payload.length,true),payload,card.suffix]);
}
