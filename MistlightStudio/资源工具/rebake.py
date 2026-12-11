"""Rebuild the built-in resource bank from the matching upstream ZIPMOD archives and abdata."""
import argparse
import hashlib
import json
from pathlib import Path
import tempfile
import os
import xml.etree.ElementTree as ET
import zipfile
import msgpack
import numpy as np
from build_assets import Builder,read_subject,asbytes
from native_base import add_base,base_wanted

ROOT=Path(__file__).resolve().parents[1]
def unflip_legacy_model(model):
    cat=model.get('cat')
    if not (cat=='body' or (isinstance(cat,int) and (105<=cat<=113 or 200<=cat<=214))):return
    for mesh in model.get('meshes',[]):
        for field in ('p','n'):
            arr=np.frombuffer(mesh[field],dtype='<f4').reshape(-1,3).copy()
            arr*=np.array([-1,1,-1],dtype='<f4')
            mesh[field]=asbytes(arr,'<f4')
def main():
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--mods',type=Path,help='Directory containing the archives listed in 原始输入.json')
    cli.add_argument('--abdata',type=Path,required=True,help='KK/KKS abdata folder')
    cli.add_argument('--seed',type=Path,help='Existing mist-native-1/2/3 bank')
    cli.add_argument('--cards',nargs='+',type=Path,default=[ROOT/'示例'/name for name in ('KKS_晚霞.png','KK_青瓷.png')])
    cli.add_argument('--out',type=Path,default=ROOT/'原生资源/人物部件.mistassets');args=cli.parse_args()
    if bool(args.seed)==bool(args.mods):cli.error('Specify exactly one of --seed or --mods')
    builder=Builder();builder.shape_root=args.abdata.resolve()
    if builder.shape_root.name.lower()!='abdata':builder.shape_root=next(builder.shape_root.rglob('abdata'))
    if args.seed:
        with zipfile.ZipFile(args.seed) as z:
            seed=msgpack.unpackb(z.read('meshes.msgpack'),raw=False)
            fmt=seed.get('format')
            if fmt not in ('mist-native-1','mist-native-2','mist-native-3'):raise ValueError('未知种子部件包格式')
            if fmt in ('mist-native-1','mist-native-2'):
                for model in seed['models'].values():unflip_legacy_model(model)
                for k,p in list(seed['anchors'].items()):
                    if not k.startswith('head/'):seed['anchors'][k]=[-p[0],p[1],-p[2]]
            builder.models.update(seed['models']);builder.anchors.update(seed['anchors']);builder.sources.update(seed['sources'])
            builder.face_tex=seed.get('faceTex','');builder.face_detail=seed.get('faceDetail','');builder.face_line=seed.get('faceLine','')
            builder.body_tex=seed.get('bodyTex','');builder.body_detail=seed.get('bodyDetail','');builder.body_line=seed.get('bodyLine','')
            builder.textures.update({Path(info.filename).stem:z.read(info) for info in z.infolist() if info.filename.startswith('tex/') and info.filename.endswith('.png')})
    wanted=set().union(*(base_wanted(card) for card in args.cards))
    if args.mods:rebuild_mods(builder,args.mods,args.cards)
    add_base(builder,builder.shape_root,wanted)
    args.out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=args.out.parent,prefix=args.out.name+'.',suffix='.tmp',delete=False) as tmp:
        output=Path(tmp.name)
    try:
        builder.save(output)
        os.replace(output,args.out)
    finally:
        output.unlink(missing_ok=True)
    print('Built',len(builder.models),'records at',args.out)

def rebuild_mods(builder,mods,cards):
    inputs=json.loads((ROOT/'原生资源/原始输入.json').read_text(encoding='utf8'))
    for card in cards:
        expected_hash=inputs.get('cards',{}).get(card.name)
        if card.resolve().parent==ROOT/'示例' and expected_hash and hashlib.sha256(card.read_bytes()).hexdigest()!=expected_hash:
            raise ValueError(f'示例人物卡的指纹发生变化：{card.name}')
    refs=set().union(*(read_subject(card) for card in cards))
    if not refs:return
    requested={guid for guid,_,_ in refs}
    hashes={i['guid']:i['sha256'] for i in inputs['mods']}
    chosen={}
    for p in mods.rglob('*'):
        if not p.is_file() or p.suffix.lower() not in ('.zipmod','.zip'):continue
        try:
            with zipfile.ZipFile(p) as z:
                manifest=next((n for n in z.namelist() if n.lower()=='manifest.xml'),'manifest.xml')
                guid=(ET.fromstring(z.read(manifest)).findtext('guid') or '').strip().lower()
        except (KeyError,zipfile.BadZipFile,ET.ParseError):continue
        if guid in requested:
            with p.open('rb') as f:correct=guid not in hashes or hashlib.file_digest(f,'sha256').hexdigest()==hashes[guid]
            if correct:chosen[guid]=p
    if requested-chosen.keys():raise ValueError('缺少匹配版本：'+', '.join(sorted(requested-chosen.keys())))
    for guid in sorted(requested):builder.mod(chosen[guid],refs)
if __name__=='__main__':main()
