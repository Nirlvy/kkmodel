import {decode} from '@msgpack/msgpack';
import {inflateSync, strFromU8} from 'three/addons/libs/fflate.module.js';

const tailSize=128, manifestLimit=4*1024*1024, entryLimit=96*1024*1024;
const hashPattern=/^[a-f0-9]{24}$/;
const entryPattern=/^(models\/[a-f0-9]{24}\.msgpack|tex\/[a-f0-9]{24}\.png|thumb\/[a-f0-9]{24}\.webp)$/;

function bytesView(bytes){return new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);}
function validEntry(entry,limit,packEnd){
  if(!Array.isArray(entry)||entry.length!==4||!entry.every(Number.isSafeInteger))return false;
  const [start,length,size,method]=entry;
  return start>=30&&length>0&&size>0&&size<=limit&&length<=limit&&start+length<=packEnd&&
    (method===8||method===0&&length===size);
}

class EntryCache {
  constructor(count,byteLimit=Infinity){
    this.count=count;this.byteLimit=byteLimit;this.bytes=0;this.values=new Map();this.pending=new Map();
  }
  get(key,size,load){
    const existing=this.values.get(key);
    if(existing){this.values.delete(key);this.values.set(key,existing);return Promise.resolve(existing.value);}
    if(this.pending.has(key))return this.pending.get(key);
    const request=load().then(value=>{
      this.values.set(key,{size,value});this.bytes+=size;
      while(this.values.size>this.count||this.bytes>this.byteLimit){
        const first=this.values.keys().next().value;
        this.bytes-=this.values.get(first).size;this.values.delete(first);
      }
      return value;
    }).finally(()=>this.pending.delete(key));
    this.pending.set(key,request);return request;
  }
}

export class IndexedBank {
  static async open(input){
    let size,read;
    if(typeof input==='string'){
      const head=await fetch(input,{method:'HEAD'});
      size=Number(head.headers.get('Content-Length'));
      if(!head.ok||!Number.isSafeInteger(size)||size<22)throw new Error('无法读取素材包长度');
      let full;
      read=async(start,length)=>{
        if(full)return full.subarray(start,start+length);
        const end=start+length-1;
        const response=await fetch(input,{headers:{Range:'bytes='+start+'-'+end}});
        if(response.status===200){
          full=new Uint8Array(await response.arrayBuffer());
          if(full.length!==size)throw new Error('素材包长度与目录不一致');
          return full.subarray(start,start+length);
        }
        if(response.status!==206||response.headers.get('Content-Range')!=='bytes '+start+'-'+end+'/'+size){
          await response.body?.cancel();
          throw new Error('素材服务器未返回所请求的字节范围');
        }
        const bytes=new Uint8Array(await response.arrayBuffer());
        if(bytes.length!==length)throw new Error('素材范围读取不完整');
        return bytes;
      };
    }else{
      size=input.size;
      read=async(start,length)=>new Uint8Array(await input.slice(start,start+length).arrayBuffer());
    }
    const length=Math.min(tailSize,size),start=size-length,tail=await read(start,length),view=bytesView(tail);
    for(let i=length-22;i>=0;i--){
      if(view.getUint32(i,true)!==0x06054b50||i+22+view.getUint16(i+20,true)!==length)continue;
      const comment=strFromU8(tail.subarray(i+22));
      if(!comment.startsWith('mist-native-4:'))return null;
      const location=comment.split(':').slice(1).map(Number),directory=view.getUint32(i+16,true);
      if(directory>start+i||!validEntry(location,manifestLimit,directory))throw new Error('素材包清单范围无效');
      const manifest=decode(await IndexedBank.readEntry(read,location),{maxMapLength:30000,maxArrayLength:12000});
      return new IndexedBank(manifest,read,location[0]);
    }
    return null;
  }
  static async readEntry(read,[offset,length,size,method]){
    const bytes=await read(offset,length);
    if(bytes.length!==length)throw new Error('素材条目读取不完整');
    return method===8?inflateSync(bytes,{out:new Uint8Array(size)}):bytes;
  }
  constructor(manifest,read,dataEnd){
    if(manifest.format!=='mist-native-4'||!Array.isArray(manifest.joints)||
       !Array.isArray(manifest.catalog)||!manifest.anchors||!manifest.models||!manifest.index||
       !/^[a-f0-9]{64}$/.test(manifest.revision))throw new Error('索引素材清单无效');
    this.manifest=manifest;this.read=read;
    this.modelCache=new EntryCache(120,128*1024*1024);
    this.textureCache=new EntryCache(192,48*1024*1024);
    this.thumbCache=new EntryCache(256,2*1024*1024);
    for(const [name,entry] of Object.entries(manifest.index)){
      if(!entryPattern.test(name)||!validEntry(entry,entryLimit,dataEnd))throw new Error('素材条目索引无效 '+name);
    }
    const keys=new Set();
    for(const row of manifest.catalog){
      if(!Array.isArray(row)||row.length!==11||!/^base\|(?:\d+|m?body)\|\d+$/.test(row[0])||
         row[0]!=='base|'+row[1]+'|'+row[2]||!Number.isSafeInteger(row[2])||typeof row[3]!=='string'||
         keys.has(row[0])||row[5]&&!Object.hasOwn(manifest.index,'thumb/'+row[5]+'.webp')||
         !Array.isArray(row[8])||!Number.isInteger(row[9]))throw new Error('素材样式清单无效');
      keys.add(row[0]);
    }
    for(const [key,id] of Object.entries(manifest.models)){
      if(!keys.has(key)||!hashPattern.test(id)||!Object.hasOwn(manifest.index,'models/'+id+'.msgpack'))throw new Error('模型条目索引无效 '+key);
    }
  }
  entry(name,cache,transform){
    const entry=this.manifest.index[name];
    return entry?cache.get(name,entry[2],async()=>transform(await IndexedBank.readEntry(this.read,entry))):Promise.resolve(null);
  }
  ensureModel(key){
    const id=this.manifest.models[key];
    return this.entry('models/'+id+'.msgpack',this.modelCache,bytes=>{
      const model=decode(bytes,{maxBinLength:entryLimit});
      if(!model||typeof model.name!=='string'||!Array.isArray(model.meshes))throw new Error('模型格式无效 '+key);
      for(const m of model.meshes){
        if(!m.p?.length||m.p.length%12||m.n?.length!==m.p.length||m.uv?.length!==m.p.length/3*2||!Array.isArray(m.parts))throw new Error('部件网格无效 '+key);
      }
      return model;
    });
  }
  ensureTexture(hash){return this.entry('tex/'+hash+'.png',this.textureCache,bytes=>new Blob([bytes],{type:'image/png'}));}
  async getThumbURL(key){
    const blob=await this.entry('thumb/'+key+'.webp',this.thumbCache,bytes=>new Blob([bytes],{type:'image/webp'}));
    return blob?URL.createObjectURL(blob):null;
  }
}
