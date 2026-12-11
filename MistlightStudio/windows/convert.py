import json
from pathlib import Path
import sys

def convert(job):
    from build_assets import Builder,read_subject
    from native_base import base_wanted,add_base
    if hasattr(sys.stdout,'reconfigure'):sys.stdout.reconfigure(encoding='utf-8')
    if hasattr(sys.stderr,'reconfigure'):sys.stderr.reconfigure(encoding='utf-8')
    spec=json.loads(Path(job).read_text(encoding='utf-8'));card=Path(spec['card'])
    refs=read_subject(card); builder=Builder()
    root=Path(spec['base']) if spec['base'] else None
    if root and root.is_dir():
        builder.shape_root=root;add_base(builder,root,base_wanted(card));builder.sources['base']=['本机导入的原版素材','','','']
    for guid in sorted({g for g,_,_ in refs} & spec['mods'].keys()):
        builder.mod(Path(spec['mods'][guid]),refs)
    if builder.models:builder.save(spec['out'])

if __name__=='__main__':
    tools=Path(__file__).resolve().parent/'converter'
    if not tools.is_dir():tools=Path(__file__).resolve().parent.parent/'资源工具'
    sys.path.insert(0,str(tools))
    convert(sys.argv[1])
