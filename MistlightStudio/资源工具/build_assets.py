"""Build an offline mesh library from local KK zipmods and an optional character asset directory."""
import argparse, csv, hashlib, io, zipfile, xml.etree.ElementTree as ET
from pathlib import Path
from native_base import base_wanted,add_base,shape_table,read_subject_data,mod_refs,IMAGE_FIELDS
import msgpack, numpy as np, UnityPy
from PIL import Image
from UnityPy.helpers.MeshHelper import MeshHandler

def read_subject(p):
    _,_,ex=read_subject_data(p)
    return { (r['ModID'].lower(),int(r['CategoryNo']),int(r['Slot'])) for r in mod_refs(ex)}
def vec(v):return np.array([v.x,v.y,v.z],dtype=float)
def local(t):
    q=t.m_LocalRotation
    x,y,z,w=np.asarray([q.x,q.y,q.z,q.w],dtype=float)/np.linalg.norm([q.x,q.y,q.z,q.w])
    rotation=np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],
                       [2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],
                       [2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]])
    m=np.eye(4);m[:3,:3]=rotation@np.diag(vec(t.m_LocalScale));m[:3,3]=vec(t.m_LocalPosition)
    return m

def comps(g):return [c.component for c in g.m_Component]
def read(p):
    if not p or not p.path_id:return None
    try:return p.read()
    except (FileNotFoundError,KeyError,ValueError):return None
def go_tr(g):return next(c.read() for c in comps(g) if c.type.name=='Transform')
def rgba_image(im, mask=False):
    limit=512 if mask else 1024
    im=im.convert('RGBA');im.thumbnail((limit,limit),Image.Resampling.LANCZOS);f=io.BytesIO();im.save(f,format='PNG',compress_level=6);return f.getvalue()
def known_joint(s):
    n=s.lower();side='左' if n.endswith('_l') else '右' if n.endswith('_r') else ''
    if side:
        if any(t in n for t in ['hand','wrist','yubi','finger','thumb','index','middle','ring','little','koyubi','oya','hito','naka','kusuri']):return side+'腕'
        if any(t in n for t in ['forearm','elbo']):return side+'肘'
        if any(t in n for t in ['arm','shoulder']):return side+'肩'
        if any(t in n for t in ['foot','toe']):return side+'踝'
        if any(t in n for t in ['leg','knee']):return side+'膝'
        if any(t in n for t in ['thigh','siri','butt']):return side+'髋'
    if any(t in n for t in ['head','face']):return '头'
    if any(t in n for t in ['spine02','spine03','bust','bnip','breast','neck']):return '胸'
    if any(t in n for t in ['waist','hips','kosi','spine01','sk_']):return '腰'
    return None
JOINTS=['腰','胸','头']+[s+k for s in ['左','右'] for k in ['肩','肘','腕','髋','膝','踝']]
def asbytes(arr,kind):return np.ascontiguousarray(arr,dtype=kind).tobytes()
MATERIAL_COLORS={'_Color','_Color2','_Color3','_ShadowColor','_LineColor','_SpecularColor'}
MATERIAL_FLOATS={'_ShadowExtend','_LineWidthS','_rimV','_rimpower','_SpecularPower'}
EXPRESSION_SUFFIXES={
    'blink':('_def_cl',),'smileEye':('_egao_op',),'winkL':('_winkl_op',),
    'winkR':('_winkr_op',),'shy':('_tere_op',),'mouthOpen':('_a_l_op',),
    'mouthSmile':('_egao_op','_niko_op'),'browHappy':('_egao_op','_def_op'),'browShy':('_koma_op',),
}

def head_morphs(expressions,linear,count):
    morphs={}
    for target,suffixes in EXPRESSION_SUFFIXES.items():
        prefixes=('kuti','mouth') if target.startswith('mouth') else ('mayuge',) if target.startswith('brow') else ('eye','mayuge')
        names=[n for n in expressions if n.startswith(prefixes)]
        selected=next((n for suffix in suffixes for n in names if n.endswith(suffix)),None)
        if not selected:continue
        prefix=selected[:-len(next(x for x in suffixes if selected.endswith(x)))]
        neutral=prefix+('_def_cl' if target.startswith('mouth') else '_def_op')
        delta=np.zeros((count,3))
        for name,sign in ((selected,1),(neutral,-1)):
            if name in expressions:
                ids,values=expressions[name];delta[ids]+=sign*values
        delta=delta@linear.T
        indices=np.flatnonzero(np.linalg.norm(delta,axis=1)>=1e-5)
        if len(indices) and indices[-1]<=65535:morphs[target]=[asbytes(indices,'<u2'),asbytes(delta[indices],'<f4')]
    return {'morphs':morphs} if morphs else {}

class Builder:
    def __init__(self):
        self.shape_root=None;self.face_tex='';self.face_detail='';self.face_line='';self.body_tex='';self.body_detail='';self.body_line='';self.models={};self.textures={};self.images={};self.anchors={};self.sources={};self.missing=[]
    def image(self,ptr,mask=False):
        if not ptr or not ptr.path_id:return ''
        key=(id(ptr.assetsfile),ptr.file_id,ptr.path_id,mask)
        if key in self.images:return self.images[key]
        t=read(ptr);result=''
        if t is not None and hasattr(t,'image'):
            try:
                raw=rgba_image(t.image,mask);result=hashlib.sha256(raw).hexdigest()[:24];self.textures[result]=raw
            except (ValueError,KeyError,FileNotFoundError):pass
        self.images[key]=result;return result
    def build(self,key,cat,root,name,env,list_maps=None,*,sex=1,materials=None,authored=False):
        list_maps=list_maps or {}
        materials=materials or {}
        def resolve_material(ptr):
            if ptr.file_id:
                external=ptr.assetsfile.externals[ptr.file_id-1].path.rsplit('/',1)[-1].lower()
                if (external,ptr.path_id) in materials:return materials[external,ptr.path_id].read()
            return read(ptr)
        objs=[(k,p) for k,p in env.container.items() if p.type.name=='GameObject']
        match=next((p for k,p in objs if k.lower().split('/')[-1].removesuffix('.prefab')==root.lower()),None)
        if not match:return False
        arr=[];anchors={};sockets={};bones={};paths={};rig=[];bone_index={};emitters=0
        def index(t,world,path):
            g=t.m_GameObject.read()
            mat=np.eye(4) if (not path and (cat=='body' or (isinstance(cat,int) and (100<=cat<=113 or 200<=cat<=214)))) else world@local(t)
            p=path+[g.m_Name];bones[t.object_reader.path_id]=mat;paths[t.object_reader.path_id]=p
            anchors[g.m_Name.lower()]=mat[:3,3].round(6).tolist()
            if cat in ('body',100) and path and g.m_Name.lower().startswith('a_n_'):
                q=t.m_LocalRotation
                sockets[g.m_Name.lower()]=dict(parent=path[-1],parentRest=world.flatten().tolist(),
                    position=vec(t.m_LocalPosition).tolist(),quaternion=[q.x,q.y,q.z,q.w],scale=vec(t.m_LocalScale).tolist())
            if cat==100:
                q=t.m_LocalRotation;bone_index[t.object_reader.path_id]=len(rig)
                rig.append([g.m_Name,bone_index.get(t.m_Father.path_id,-1),vec(t.m_LocalPosition).tolist(),[q.x,q.y,q.z,q.w],vec(t.m_LocalScale).tolist()])
            for ch in t.m_Children:index(ch.read(),mat,p)
        prefab=match.read();tr=go_tr(prefab);index(tr,np.eye(4),[])
        channels={};texture_groups={};defaults=[];color_flags=0
        if authored and isinstance(cat,int):
            for component in comps(prefab):
                if component.type.name!='MonoBehaviour':continue
                script=read(component.deref().parse_monobehaviour_head().m_Script)
                cls=getattr(script,'m_ClassName','')
                if cls not in ('ChaClothesComponent','ChaAccessoryComponent'):continue
                data=component.read_typetree()
                def bind(ptrs,flags,texture_group=None):
                    for ptr in ptrs:
                        pid=ptr['m_PathID']
                        if not pid:continue
                        channels[pid]=channels.get(pid,0)|flags
                        if texture_group is not None:texture_groups.setdefault(pid,texture_group)
                def bits(fields):
                    return sum(1<<i for i,field in enumerate(fields) if data.get(field))
                if cls=='ChaClothesComponent':
                    normal=bits(f'useColorN0{i}' for i in range(1,4))
                    alpha=bits(f'useColorA0{i}' for i in range(1,4))
                    for i in range(1,4):
                        bind(data.get(f'rendNormal0{i}',[]),normal,i-1)
                        bind(data.get(f'rendAlpha0{i}',[]),alpha,i-1)
                    accessory=data.get('rendAccessory')
                    fourth=8 if accessory and accessory['m_PathID'] else 0
                    if fourth:bind([accessory],fourth)
                    color_flags=normal|alpha|fourth
                    fields=[f'defMainColor0{i}' for i in range(1,4)]+['defAccessoryColor']
                else:
                    normal=bits(f'useColor0{i}' for i in range(1,4))
                    bind(data.get('rendNormal',[]),normal)
                    bind(data.get('rendAlpha',[]),8)
                    color_flags=normal|(8 if data.get('rendAlpha') else 0)
                    fields=[f'defColor0{i}' for i in range(1,5)]
                defaults=[[round(data.get(field,{}).get(c,1),5) for c in 'rgba'] for field in fields]
                break
        def mesh(t,active=True):
            nonlocal emitters
            g=t.m_GameObject.read();cc=comps(g);bytype={c.type.name:c for c in cc};renderer=bytype.get('SkinnedMeshRenderer') or bytype.get('MeshRenderer')
            active=active and g.m_IsActive
            if active:emitters+=sum(c.type.name=='ParticleSystemRenderer' and c.read().m_Enabled for c in cc)
            if renderer is not None:
                r=renderer.read();mptr=r.m_Mesh if hasattr(r,'m_Mesh') else bytype['MeshFilter'].read().m_Mesh if 'MeshFilter' in bytype else None
                m=read(mptr);gn=g.m_Name.lower();route=paths[t.object_reader.path_id];lowpath='/'.join(route).lower()
                skip=any(s in lowpath.split('/') for s in ['n_bot_b','n_bot_c','o_shorts_c','n_top_b','n_half','n_nuge','n_bot_half','n_top_half'])
                if cat=='body':
                    allowed=('o_body_a','cf_o_body','o_body','o_tang')
                    if sex==1:allowed+=('o_mnpa','o_mnpb')
                    skip=gn not in allowed
                if cat==100:skip=any(s in gn for s in ['namida','sirome_s','hitomi_s','siro_s','hoho','shadow','kage_body','gage','tang','tears','hitomi_kk','highlight','namidapole'])
                if m is not None and not skip and r.m_Enabled:
                    h=MeshHandler(m);h.process()
                    if h.m_Vertices:
                        pos=np.asarray(h.m_Vertices,dtype=float)[:,:3]
                        expressions={}
                        if cat==100 and m.m_Shapes and m.m_Shapes.channels:
                            shapes=m.m_Shapes
                            for channel in shapes.channels:
                                cname=channel.name.lower()
                                frame=shapes.shapes[channel.frameIndex]
                                entries=shapes.vertices[frame.firstVertex:frame.firstVertex+frame.vertexCount]
                                ids=np.asarray([d.index for d in entries],dtype=np.intp)
                                delta=np.asarray([vec(d.vertex) for d in entries]).reshape(-1,3)
                                expressions[cname]=(ids,delta)
                                if cname.endswith('_def_cl' if cname.startswith(('kuti','mouth')) else '_def_op'):
                                    pos[ids]+=delta
                        norm=np.asarray(h.m_Normals,dtype=float)[:,:3] if h.m_Normals else np.zeros_like(pos)
                        mat=bones[t.object_reader.path_id]
                        if isinstance(cat,int) and 120<cat<132 and hasattr(r,'m_Bones') and r.m_Bones and h.m_BoneWeights:
                            # Accessory armatures are authored at an offset from N_move.
                            # Skin the bind pose before attaching the prefab at its card anchor.
                            ws=np.asarray(h.m_BoneWeights);ids=np.asarray(h.m_BoneIndices);newp=np.zeros_like(pos);newn=np.zeros_like(norm)
                            for bi,(bone,bp) in enumerate(zip(r.m_Bones,m.m_BindPose)):
                                if bone.path_id not in bones:continue
                                w=(ws*(ids==bi)).sum(axis=1);sel=w>1e-7
                                if not np.any(sel):continue
                                mat0=bones[bone.path_id]@np.array([[getattr(bp,'e'+str(k)+str(j)) for j in range(4)] for k in range(4)])
                                newp[sel]+=(pos[sel]@mat0[:3,:3].T+mat0[:3,3])*w[sel,None];newn[sel]+=(norm[sel]@np.linalg.pinv(mat0[:3,:3]))*w[sel,None]
                            pos,norm=newp,newn
                        else:
                            pos=pos@mat[:3,:3].T+mat[:3,3];norm=norm@np.linalg.pinv(mat[:3,:3])
                        si=None;sw=None
                        if cat=='body' or (isinstance(cat,int) and (105<=cat<=113 or 200<=cat<=214)):
                            if h.m_BoneIndices and h.m_BoneWeights and r.m_Bones:
                                mapping=[]
                                for bone in r.m_Bones:
                                    p=paths.get(bone.path_id,[])
                                    joint=next((v for n in reversed(p) if (v:=known_joint(n))), '腰')
                                    mapping.append(JOINTS.index(joint))
                                ids=np.asarray(h.m_BoneIndices)
                                sw=np.asarray(h.m_BoneWeights,dtype=float)
                                if ids.ndim==1:ids=ids[:,None]
                                if sw.ndim==1:sw=sw[:,None]
                                if ids.ndim==2 and sw.ndim==2 and ids.shape[0]==len(pos) and sw.shape[0]==len(pos):
                                    if ids.shape[1]<4:ids=np.pad(ids,((0,0),(0,4-ids.shape[1])),constant_values=0)
                                    elif ids.shape[1]>4:ids=ids[:,:4]
                                    if sw.shape[1]<4:sw=np.pad(sw,((0,0),(0,4-sw.shape[1])),constant_values=0.0)
                                    elif sw.shape[1]>4:sw=sw[:,:4]
                                    si=np.array(mapping,dtype='u1')[np.minimum(ids,len(mapping)-1)]
                                    sw/=np.maximum(1e-8,sw.sum(axis=1))[:,None]
                        uv=np.asarray(h.m_UV0 if h.m_UV0 else np.zeros((len(pos),2)),dtype=float)
                        geom={'name':g.m_Name,'p':asbytes(pos,'<f4'),'n':asbytes(norm,'<f4'),'uv':asbytes(uv,'<f4'),'parts':[]}
                        if defaults:geom['channels']=channels.get(renderer.path_id,0)
                        if cat=='body' and h.m_UV1 and len(h.m_UV1)==len(pos):geom['uv1']=asbytes(np.asarray(h.m_UV1,dtype=float),'<f4')
                        if cat=='body' and h.m_UV2 and len(h.m_UV2)==len(pos):geom['uv2']=asbytes(np.asarray(h.m_UV2,dtype=float),'<f4')
                        if cat=='body' and gn=='o_body_a':
                            red=np.asarray(h.m_Colors,dtype=float)[:,0] if h.m_Colors else np.ones(len(pos))
                            if len(red)!=len(pos):raise ValueError(f'{key}: invalid vertex color count')
                            geom['vc']=asbytes(np.rint(np.clip(red,0,1)*255),'u1')
                        if expressions and gn in ('cf_o_face','cf_o_mayuge','cf_o_eyeline','cf_o_eyeline_low','cf_o_noseline','cf_o_tooth'):
                            geom.update(head_morphs(expressions,mat[:3,:3],len(pos)))
                        if cat==100 and r.m_Bones and h.m_BoneWeights:
                            lookup=np.asarray([bone_index.get(bt.path_id,0) for bt in r.m_Bones],dtype='<u2')
                            geom.update(fi=asbytes(lookup[np.minimum(h.m_BoneIndices,len(lookup)-1)],'<u2'),fw=asbytes(h.m_BoneWeights,'<f4'))
                        if si is not None:
                            geom.update(si=asbytes(si,'u1'),sw=asbytes(sw,'<f4'))
                            deform=[]
                            for bone in r.m_Bones:
                                names=paths.get(bone.path_id,[])
                                mat=bones.get(bone.path_id,np.eye(4))
                                deform.append([names[-1] if names else '',mat.round(7).flatten().tolist()])
                            geom.update(shapeBones=deform,shapeIndices=asbytes(np.minimum(ids,len(deform)-1),'<u2'))
                        mats=[resolve_material(p) for p in r.m_Materials]
                        for i,tris in enumerate(h.get_triangles()):
                            if not len(tris):continue
                            material=mats[min(i,len(mats)-1)] if mats else None
                            tex={k:v.m_Texture for k,v in material.m_SavedProperties.m_TexEnvs} if material else {}
                            triangles=np.asarray(tris,dtype=np.uint32)
                            group=texture_groups.get(renderer.path_id,i)
                            suffix='' if group==0 else str(group+1).zfill(2)
                            list_tex=list_maps.get('MainTex'+suffix,'')
                            list_mask=list_maps.get('ColorMask'+suffix+'Tex','')
                            if channels.get(renderer.path_id,0)&8:
                                list_tex=list_mask=''
                            if (cat==100 and 'face' not in (material.m_Name if material else gn).lower()) or (cat=='body' and gn!='o_body_a'):
                                list_tex=list_mask=''
                            saved=material.m_SavedProperties if material else None
                            colors={k:[round(getattr(v,j),3) for j in 'rgba'] for k,v in saved.m_Colors if k in MATERIAL_COLORS} if saved else {}
                            floats={k:round(v,4) for k,v in saved.m_Floats if k in MATERIAL_FLOATS} if saved else {}
                            main_tex=(list_tex if authored or cat=='body' else '') or self.image(tex.get('_MainTex')) or list_tex
                            color_mask=(list_mask if authored else '') or self.image(tex.get('_ColorMask'),True) or list_mask
                            geom['parts'].append(dict(m=material.m_Name if material else g.m_Name,
                                t=main_tex,cm=color_mask,
                                dm=self.image(tex.get('_DetailMask'),True),lm=self.image(tex.get('_LineMask'),True),t2=self.image(tex.get('_Texture2')),
                                c=colors,f=floats,tri=asbytes(triangles,'<u4')))
                        if geom['parts']:arr.append(geom)
            for ch in t.m_Children:mesh(ch.read(),active)
        mesh(tr)
        if not arr:
            if not emitters:return False
            self.models[key]={'kind':'effect','effect':'particle','name':name,'cat':cat,'emitters':emitters,'meshes':[]}
            return True
        self.models[key]={'name':name,'cat':cat,'meshes':arr,'rig':rig,'anchors':anchors,**list_maps}
        if defaults:self.models[key].update(defaultColors=defaults,colorFlags=color_flags)
        if cat=='body':self.models[key]['sex']=sex
        if sockets:self.models[key]['sockets']=sockets
        for n,p in anchors.items():
            if ((cat=='body' and sex==1) or (isinstance(cat,int) and (105<=cat<=113 or 200<=cat<=214))) and (n.startswith(('cf_j_','a_n_'))):self.anchors.setdefault(n,p)
            if cat==100 and n.startswith('a_n_'):self.anchors['head/'+n]=p
        print(key,name,len(arr),flush=True);return True
    def mod(self,path,requested):
        with zipfile.ZipFile(path) as z:
            index={n.lower():n for n in z.namelist()};groups={}
            manifest=ET.fromstring(z.read(index['manifest.xml']));guid=manifest.findtext('guid').strip().lower()
            for n in z.namelist():
                if not n.lower().endswith('.csv'):continue
                ls=z.read(n).decode('utf-8-sig',errors='replace').splitlines()
                if len(ls)<5 or not ls[0].strip().isdigit():continue
                cat=int(ls[0]);rows=csv.DictReader(ls[3:])
                for row in rows:
                    if not (row.get('ID') or '').strip().isdigit():continue
                    ident=int(row['ID']);ref=(guid,cat,ident)
                    if ref not in requested or not row.get('MainAB'):continue
                    if not row.get('MainData'):
                        image_field=IMAGE_FIELDS.get(cat)
                        if image_field and row.get(image_field):groups.setdefault(row['MainAB'].lower(),[]).append(('|'.join(map(str,ref)),cat,row[image_field],row['Name']))
                        continue
                    key='|'.join(map(str,ref));groups.setdefault(row['MainAB'].lower(),[]).append((key,cat,row['MainData'],row.get('Name','')))
            for bn,rows in groups.items():
                for key,cat,n,label in rows:
                    if n=='p_dummy':self.models[key]={'name':label,'cat':cat,'empty':True,'meshes':[]}
                if 'abdata/'+bn in index:
                    env=UnityPy.load(z.read(index['abdata/'+bn]))
                elif self.shape_root and (self.shape_root/bn).resolve().is_relative_to(self.shape_root.resolve()) and (self.shape_root/bn).is_file():
                    env=UnityPy.load(str(self.shape_root/bn))
                else:
                    continue
                self.images.clear()
                for key,cat,prefab,label in rows:
                    if cat==100 or 101<=cat<=130 or 200<=cat<=214:
                        if self.build(key,cat,prefab,label,env) and cat==100 and self.shape_root:self.models[key]['shapes']=shape_table(self.shape_root,env)
                    elif cat>=400:
                        ptr=next((ptr for k,ptr in env.container.items() if k.lower().split('/')[-1].split('.')[0]==prefab.lower() and ptr.type.name=='Texture2D'),None)
                        if ptr:self.models[key]={'cat':cat,'name':label,'image':self.image(ptr),'meshes':[]}
                env.clear() if hasattr(env,'clear') else None
            if groups:self.sources[guid]=[manifest.findtext(f) for f in ['name','author','version','website']]
    def save(self,dest):
        with zipfile.ZipFile(dest,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
            z.writestr('meshes.msgpack',msgpack.packb(dict(format='mist-native-3',models=self.models,anchors=self.anchors,joints=JOINTS,sources=self.sources,faceTex=self.face_tex,faceDetail=self.face_detail,faceLine=self.face_line,bodyTex=self.body_tex,bodyDetail=self.body_detail,bodyLine=self.body_line),use_bin_type=True))
            for key,raw in self.textures.items():z.writestr('tex/'+key+'.png',raw)
def main():
    p=argparse.ArgumentParser();p.add_argument('--card',type=Path,required=True);p.add_argument('--mods',nargs='*',type=Path,default=[]);p.add_argument('--body',type=Path);p.add_argument('--abdata',type=Path);p.add_argument('--out',type=Path,required=True);args=p.parse_args()
    b=Builder();wanted=read_subject(args.card)
    if args.abdata:b.shape_root=args.abdata if args.abdata.name.lower()=='abdata' else next(args.abdata.rglob('abdata'));add_base(b,b.shape_root,base_wanted(args.card))
    for path in args.mods:b.mod(path,wanted)
    if args.body:b.images.clear();b.build('base|body|1','body','p_cf_body_00','基础人体',UnityPy.load(str(args.body)))
    b.save(args.out)
if __name__=='__main__':main()
