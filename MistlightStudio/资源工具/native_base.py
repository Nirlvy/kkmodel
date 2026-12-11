import io, struct
from pathlib import Path
import numpy as np
import msgpack
import UnityPy

def raw(o):
    s=o.read().m_Script
    return s.encode('utf-8','surrogateescape') if isinstance(s,str) else s
def read_curves(b):
    f=io.BytesIO(b);count=lambda:struct.unpack('<I',f.read(4))[0];curves={}
    for _ in range(count()):
        size=f.read(1)[0];name=f.read(size).decode();steps=count()
        curves[name]=[list(struct.unpack('<I9f',f.read(40))[1:]) for _ in range(steps)]
    return curves

def shape_table(root,modelenv,face=True,animation=None):
    part='head' if face else 'body';cfg=root/'list/customshape.unity3d'
    if not cfg.exists():return {}
    cfg=UnityPy.load(str(cfg));p=next((p for k,p in cfg.container.items() if k.endswith('cf_custom'+part+'.txt')),None)
    anm=next((p for k,p in modelenv.container.items() if p.type.name=='TextAsset' and
              (Path(k).stem.lower()==animation.lower() if animation else 'anmshape'+part in k.lower())),None)
    if not anm or not p:return {}
    frames=read_curves(raw(anm));res={}
    for row in raw(p).decode('utf-8-sig').splitlines():
        fields=row.split('\t')
        if len(fields)<11:continue
        index,name=fields[:2]
        if name not in frames:continue
        flags=[j for j,b in enumerate(fields[2:11]) if b=='1'];entry=res.setdefault(name,{'v':np.asarray(frames[name],dtype='<f4').tobytes(),'rows':[]})
        entry['rows'].append([int(index),flags])
    return res

IMAGE_FIELDS={401:'EyeshadowTex',402:'CheekTex',403:'LipTex',404:'LiplineTex',406:'EyebrowTex',
    407:'EyeWhiteTex',408:'EyeTex',409:'ColorMaskTex',410:'EyeHiUpTex',411:'EyeHiDownTex',
    412:'EyelineUpTex',413:'EyelineDownTex',414:'NoseTex',421:'PaintTex',422:'SunburnTex',
    423:'NipTex',424:'UnderhairTex'}
LIST_MAPS={'MainTex':'MainTexAB','ColorMaskTex':'ColorMaskAB','MainTex02':'MainTex02AB',
    'ColorMask02Tex':'ColorMask02AB','MainTex03':'MainTex03AB','ColorMask03Tex':'ColorMask03AB','OverBodyMask':'OverBodyMaskAB'}
def field(f,n=4):
    size=f.read(n)
    if len(size)!=n:raise ValueError('卡片字段截断')
    count=int.from_bytes(size,'little')
    if count>f.getbuffer().nbytes-f.tell():raise ValueError('卡片字段长度异常')
    return f.read(count)

def card_string(f):
    size=0
    for i in range(5):
        raw=f.read(1)
        if not raw:break
        size|=(raw[0]&127)<<(7*i)
        if raw[0]<128:
            if size>f.getbuffer().nbytes-f.tell():break
            return f.read(size).decode('utf-8')
    raise ValueError('卡头字符串损坏')

def read_subject_data(path):
    f=io.BytesIO(Path(path).read_bytes());f.seek(8)
    while True:
        header=f.read(8)
        if len(header)!=8:raise ValueError('请选择原始 PNG 卡片')
        size,tag=struct.unpack('>I4s',header);f.seek(size+4,1)
        if tag==b'IEND':break
    f.read(4);magic=card_string(f);card_string(f)
    if magic=='【KoiKatuClothes】':
        card_string(f);coord=field(f);tail=f.read()
        if not tail:return None,[coord],{}
        for mode in ('marker','length','raw'):
            c=io.BytesIO(tail)
            try:
                if mode=='marker':
                    if card_string(c)!='KKEx':continue
                    c.read(4)
                ext=unpack(c.read() if mode=='raw' else field(c))
                if isinstance(ext,dict):return None,[coord],ext
            except (ValueError,msgpack.UnpackException):continue
        return None,[coord],{}
    if magic not in ('【KoiKatuChara】','【KoiKatuCharaSun】'):raise ValueError('只支持 KK / KKS 人物卡和服装卡')
    field(f);index=unpack(field(f))['lstInfo'];data=field(f,8)
    blocks={r['name']:data[r['pos']:r['pos']+r['size']] for r in index}
    return blocks.get('Custom'),unpack(blocks['Coordinate']) if 'Coordinate' in blocks else [],unpack(blocks['KKEx']) if 'KKEx' in blocks else {}

def unpack(data):
    return msgpack.unpackb(data,raw=False,strict_map_key=False)

def mod_refs(extra):
    rows=extra.get('com.bepis.sideloader.universalautoresolver',[0,{}])[1].get('info',[])
    for raw_ref in rows:
        try:
            ref=unpack(raw_ref)
        except (TypeError,ValueError,msgpack.UnpackException):
            continue
        if isinstance(ref,dict) and isinstance(ref.get('ModID'),str):
            yield ref

def base_wanted(cardpath):
    custom,coords,extra=read_subject_data(cardpath);wanted={(100,0),(100,200),(100,201),(420,0)}
    modded_pants={r['Property'] for r in mod_refs(extra) if r.get('ModID') and
                  r.get('Property','').endswith(('.ClothesPanst','.ClothesPants'))}
    if not custom:
        modded_pants={p.split('.',1)[-1] if p.startswith('outfit') else p for p in modded_pants}
    def makeup(m):
        for cat,k in [(401,'eyeshadowId'),(402,'cheekId'),(403,'lipId')]:
            if k in m:wanted.add((cat,m[k]))
    if custom:
        c=io.BytesIO(custom);face=unpack(field(c));body=unpack(field(c));hair=unpack(field(c))
        wanted.add((100,face.get('headId',0)))
        wanted.update(((400,face.get('detailId',0)),(420,body.get('detailId',0))))
        wanted.update((421,ident) for ident in body.get('paintId',[]) if ident>0)
        if body.get('sunburnId',0)>0:wanted.add((422,body['sunburnId']))
        makeup(face.get('baseMakeup') or {})
        for cat,k in [(404,'lipLineId'),(406,'eyebrowId'),(407,'whiteId'),(410,'hlUpId'),
                      (411,'hlDownId'),(412,'eyelineUpId'),(413,'eyelineDownId'),(414,'noseId')]:
            if k in face:wanted.add((cat,face[k]))
        for pupil in face.get('pupil',[]):
            wanted.add((408,pupil['id']))
            if 'gradMaskId' in pupil:wanted.add((409,pupil['gradMaskId']))
        for i,item in enumerate(hair.get('parts',[])):wanted.add((101+i,item['id']))
    for suit,coord in enumerate(coords):
        c=io.BytesIO(coord);cl,ac=unpack(field(c)),unpack(field(c))
        clothes_prefix=(f'outfit{suit}.' if custom else '')+'ChaFileClothes.'
        for i,item in enumerate(cl.get('parts',[])):
            if i==5 and any(clothes_prefix+alias in modded_pants for alias in ('ClothesPanst','ClothesPants')):
                continue
            if item['id']>0:
                wanted.add((min(112,105+i),item['id']))
        top=cl['parts'][0]['id'] if cl.get('parts') else 0
        if top in (1,2):
            for i,item in enumerate(cl.get('subPartsId',[])[:3]):wanted.add(((200 if top==1 else 210)+i,item))
        for a in ac.get('parts',[]):
            if a['type']>0 and a['type']!=120:wanted.add((a['type'],a['id']))
        if c.read(1)==b'\x01' and len(coord)-c.tell()>=4:
            raw_makeup=field(c)
            if raw_makeup:makeup(unpack(raw_makeup) or {})
    return wanted

def add_base(builder,root,requested):
    root=Path(root).resolve();root=next(root.rglob('abdata')) if root.name.lower()!='abdata' else root
    groups={};selected={}
    for index in sorted((root/'list/characustom').glob('*.unity3d')):
        env=UnityPy.load(str(index))
        for p in env.container.values():
            if p.type.name!='TextAsset':continue
            try:t=msgpack.unpackb(raw(p),raw=False,strict_map_key=False)
            except (ValueError,msgpack.UnpackException):continue
            if not isinstance(t,dict) or not isinstance(t.get('dictList'),dict):continue
            cat=t['categoryNo']
            for ident,fields in t['dictList'].items():
                if cat in (423,424) or (cat,int(ident)) in requested:selected[cat,int(ident)]=dict(zip(t['lstKey'],fields))
    for (cat,ident),r in selected.items():
        groups.setdefault(r.get('MainAB') or r.get('ColorMaskAB'),[]).append((cat,ident,r))

    def bundle(ab):
        if not ab or ab=='0':return None
        p=(root/ab).resolve()
        return UnityPy.load(str(p)) if p.is_relative_to(root) and p.is_file() else None
    def image(env,name,mask=False):
        if not env or not name or name=='0':return ''
        ptr=next((p for k,p in env.container.items() if p.type.name=='Texture2D' and
                  k.lower().rsplit('/',1)[-1].split('.')[0]==name.lower()),None)
        return builder.image(ptr,mask)
    list_images={}
    for ab,items in groups.items():
        env=bundle(ab);builder.images.clear()
        for cat,slot,r in items:
            key=f'base|{cat}|{slot}';label=r['Name'];prefab=r.get('MainData')
            if prefab=='p_dummy' or (cat in IMAGE_FIELDS and r.get(IMAGE_FIELDS[cat])=='0'):
                builder.models[key]={'name':label,'cat':cat,'empty':True,'meshes':[]};continue
            if cat in (400,420):
                builder.models[key]={'name':label,'cat':cat,'meshes':[],
                    'normal':image(env,r.get('NormallMapDetail'),True),'line':image(env,r.get('LineMask'),True)}
            elif cat in IMAGE_FIELDS:
                img=image(env,r.get(IMAGE_FIELDS[cat]),cat==409)
                if img:
                    record={'name':label,'cat':cat,'image':img,'meshes':[]}
                    shadow=image(env,r.get('EyelineShadowTex'))
                    if shadow:record['shadow']=shadow
                    builder.models[key]=record
                    if cat in (423,424):
                        legacy='nip' if cat==423 else 'underhair'
                        builder.models.pop(f'base|{legacy}|{slot}',None)
            elif env and prefab:
                maps={}
                for field,ab_field in LIST_MAPS.items():
                    name=r.get(field)
                    if not name or name=='0':continue
                    source=r.get(ab_field)
                    source=source if source and source!='0' else ab
                    ref=(source,name,field)
                    if ref not in list_images:
                        other=bundle(source) if source!=ab else env
                        list_images[ref]=image(other,name,'Mask' in field)
                        if other is not env:builder.images.clear()
                    if list_images[ref]:maps[field]=list_images[ref]
                if 'MainTex' in maps:maps['listTex']=maps['MainTex']
                if 'ColorMaskTex' in maps:maps['listMask']=maps['ColorMaskTex']
                if builder.build(key,cat,prefab,label,env,maps) and cat==100:
                    builder.models[key]['shapes']=shape_table(root,env,animation=r.get('ShapeAnime'))
    add_bodies(builder,root,bundle,image)
    head_env=bundle('chara/bo_head_00.unity3d');builder.images.clear()
    if head_env:
        face=builder.models.get('base|100|0',{})
        builder.face_detail=next((p['dm'] for m in face.get('meshes',[]) if m['name'].lower()=='cf_o_face' for p in m['parts'] if p.get('dm')),'')
        builder.face_tex=image(head_env,'cf_face_00_t') or builder.face_tex
    face_det=bundle('chara/mt_face_detail_00.unity3d');builder.images.clear()
    if face_det:builder.face_line=image(face_det,'cf_face_00_line',False) or builder.face_line
    head=builder.models.get('base|100|0',{})
    builder.face_tex=head.get('listTex') or builder.face_tex
    builder.sources['base']=['Koikatu / Koikatu Sunshine abdata','ILLUSION','','']

def add_bodies(builder,root,bundle,image):
    body=bundle('chara/oo_base.unity3d');builder.images.clear()
    material_env=bundle('chara/mm_base.unity3d')
    if not body or not material_env:raise ValueError('原版素材中缺少基础人体或 mm_base')
    materials={(p.assets_file.name.lower(),p.path_id):p for p in material_env.objects if p.type.name=='Material'}
    by_name={p.read().m_Name:p.read() for p in materials.values() if p.read().m_Name in ('cf_m_body','cm_m_body')}
    body_tex=image(body,'cf_body_00_t')
    curves=shape_table(root,body,False)
    for sex,prefix,key,label in ((1,'cf','body','基础人体'),(0,'cm','mbody','男性基础人体')):
        key=f'base|{key}|1'
        material=by_name.get(prefix+'_m_body')
        if not material:raise ValueError(f'mm_base: missing {prefix}_m_body')
        tex={k:v.m_Texture for k,v in material.m_SavedProperties.m_TexEnvs}
        refs=dict(albedo=body_tex,colorMask=image(body,prefix+'_body_00_mc',True),
                  detailMask=builder.image(tex.get('_DetailMask'),True),
                  lineMask=builder.image(tex.get('_LineMask'),True),
                  normal=builder.image(tex.get('_NormalMap'),True))
        if not all(refs.values()):raise ValueError(f'{key}: incomplete body material {refs}')
        maps={'MainTex':refs['albedo'],'ColorMaskTex':refs['colorMask']}
        if not builder.build(key,'body',f'p_{prefix}_body_00',label,body,maps,sex=sex,materials=materials):
            raise ValueError(f'原版素材中缺少 {key}')
        record=builder.models[key]
        record.update(skinMaps=refs,shapeCurves=curves)
        main=next(mesh for mesh in record['meshes'] if mesh['name'].lower()=='o_body_a')
        if main['parts'][0]['m']!=material.m_Name:raise ValueError(f'{key}: external material did not resolve')
        if sex==1:
            builder.body_tex=refs['albedo']
            builder.body_detail=refs['detailMask']
            builder.body_line=refs['lineMask']
