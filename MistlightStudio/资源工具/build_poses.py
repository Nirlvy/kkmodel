"""Bake KKS Maker and Studio poses and synthesize the offline PoseWear library."""
import argparse
from collections import defaultdict
import json
from pathlib import Path, PurePosixPath
import re
import struct
from urllib.request import urlopen
import zlib

import numpy as np
import UnityPy

GAME = Path('D:/H/kks/KoikatuSunshine')
OUTPUT = Path(__file__).resolve().parents[1] / 'source'
POSEWEAR_INDEX = 'https://raw.githubusercontent.com/atuizz/posewear/main/depth/packs/gia-depth/items.json'
POSEWEAR_SITE = 'https://ai-pose-depth-gallery.pages.dev/'
POSEWEAR_TRANSLATIONS = 'https://raw.githubusercontent.com/atuizz/posewear/main/tr_pose.txt'
JOINTS = ['腰', '胸', '头'] + [s + j for s in '左右' for j in '肩肘腕髋膝踝']
SOURCE_JOINTS = ['cf_j_waist01', 'cf_j_spine02', 'cf_j_head'] + [
    f'cf_j_{j}_{s}' for s in 'lr' for j in ('arm00', 'forearm01', 'hand', 'thigh00', 'leg01', 'leg03')
]
PARENTS = [-1, 0, 1, 1, 3, 4, 0, 6, 7, 1, 9, 10, 0, 12, 13]
SAMPLE_TIME = 0.0


def vector(v):
    return [v.x, v.y, v.z]


def rotation(q):
    x, y, z, w = q / np.linalg.norm(q)
    return np.array([[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)],
                     [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)],
                     [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)]])


def quaternion(m):
    # Choose the largest component to avoid division by a near-zero w at 180 degrees.
    x, y, z = np.diag(m)
    terms = [1+x-y-z, 1-x+y-z, 1-x-y+z, 1+x+y+z]
    i = int(np.argmax(terms))
    candidates = [
        [terms[0], m[0,1]+m[1,0], m[0,2]+m[2,0], m[2,1]-m[1,2]],
        [m[0,1]+m[1,0], terms[1], m[1,2]+m[2,1], m[0,2]-m[2,0]],
        [m[0,2]+m[2,0], m[1,2]+m[2,1], terms[2], m[1,0]-m[0,1]],
        [m[2,1]-m[1,2], m[0,2]-m[2,0], m[1,0]-m[0,1], terms[3]],
    ]
    q = np.array(candidates[i])
    return q * (-1 if q[3] < 0 else 1) / np.linalg.norm(q)


def load(root, bundle):
    return UnityPy.load(str(root / 'abdata' / bundle))


def skeleton(root):
    env = load(root, 'chara/oo_base.unity3d')
    body = next(p.read() for p in env.objects if p.type.name == 'GameObject' and p.read().m_Name == 'p_cf_body_bone')
    transform = next(c.component.read() for c in body.m_Component if c.component.type.name == 'Transform')
    bones = []

    def visit(t, parent, prefix):
        path = prefix + t.m_GameObject.read().m_Name
        q = t.m_LocalRotation
        index = len(bones)
        bones.append((path, parent, (vector(t.m_LocalPosition), vector(q)+[q.w], vector(t.m_LocalScale))))
        for child in t.m_Children:
            visit(child.read(), index, path + '/')

    for child in transform.m_Children:
        visit(child.read(), -1, '')
    return bones


def stream_values(clip, time, strict=True):
    stream = clip.m_StreamedClip
    data = struct.pack(f'<{len(stream.data)}I', *stream.data)
    values = np.full(stream.curveCount, np.nan)
    offset = 0
    while offset < len(data):
        frame, count = struct.unpack_from('<fi', data, offset)
        offset += 8
        if frame > time:
            break
        for _ in range(count):
            i, a, b, c, d = struct.unpack_from('<I4f', data, offset)
            dt = time - frame
            values[i] = d if frame < -1e30 else ((a*dt+b)*dt+c)*dt+d
            offset += 20
    dense = clip.m_DenseClip
    samples = []
    if dense.m_CurveCount:
        frame = np.clip((time-dense.m_BeginTime)*dense.m_SampleRate, 0, dense.m_FrameCount-1)
        lo, hi = int(frame), min(int(frame)+1, dense.m_FrameCount-1)
        data = np.array(dense.m_SampleArray).reshape(dense.m_FrameCount, dense.m_CurveCount)
        samples = data[lo] + (data[hi]-data[lo])*(frame-lo)
    scalars = np.concatenate((values, samples, clip.m_ConstantClip.data))
    if strict and (len(scalars) != 3430 or not np.isfinite(scalars).all()):
        raise ValueError('Invalid KKS stream/dense/constant sample')
    return scalars


def decode(clip, path_indices, bone_count):
    scalars = stream_values(clip.m_MuscleClip.m_Clip.data, SAMPLE_TIME)
    tracks = [dict() for _ in range(bone_count)]
    offset = 0
    for bind in clip.m_ClipBindingConstant.genericBindings:
        if bind.typeID != 4 or bind.customType != 0 or bind.attribute not in (1, 2, 3):
            raise ValueError(f'Unsupported binding in {clip.m_Name}: {bind}')
        size = 4 if bind.attribute == 2 else 3
        track = tracks[path_indices[bind.path]]
        if bind.attribute in track:
            raise ValueError(f'Duplicate binding in {clip.m_Name}')
        track[bind.attribute] = scalars[offset:offset+size]
        offset += size
    if offset != len(scalars) or sum(len(t) == 3 for t in tracks) != 343:
        raise ValueError(f'Expected 343 complete transform tracks in {clip.m_Name}')
    return tracks


def sample_studio(clip, path_indices, bone_count, time):
    """Sample transform bindings and leave missing channels at their bind values."""
    scalars = stream_values(clip.m_MuscleClip.m_Clip.data, time, strict=False)
    tracks = [dict() for _ in range(bone_count)]
    offset = 0
    for binding in clip.m_ClipBindingConstant.genericBindings:
        attribute = binding.attribute
        transform = binding.typeID == 4 and binding.customType == 0
        size = (4 if attribute == 2 else 3 if attribute in (1, 3, 4) else 1) if transform else 1
        values = scalars[offset:offset+size]
        offset += size
        index = path_indices.get(binding.path)
        if not transform or index is None or attribute not in (1, 2, 3, 4) or len(values) != size or not np.isfinite(values).all():
            continue
        if attribute == 2:
            norm = np.linalg.norm(values)
            if norm < .1:
                continue
            values = values / norm
        elif attribute == 4:
            x,y,z=values
            tracks[index].setdefault(2,quaternion(axis_turn(1,y)@axis_turn(0,x)@axis_turn(2,z)))
            continue
        tracks[index][attribute] = values
    if offset != len(scalars) or sum(bool(track) for track in tracks) < 15:
        raise ValueError(f'Unsupported Studio binding layout: {clip.m_Name} ({offset}/{len(scalars)})')
    return tracks


def world_transforms(bones, tracks=None):
    worlds, rotations = [], []
    for i, (_, parent, bind) in enumerate(bones):
        pos, q, scale = bind
        if tracks and tracks[i]:
            pos, q, scale = (tracks[i].get(j, default) for j, default in enumerate(bind, 1))
            if abs(np.linalg.norm(q)-1) > 1e-4:
                raise ValueError('Source quaternion is not unit length')
        r = rotation(np.array(q))
        m = np.eye(4)
        m[:3, :3], m[:3, 3] = r * scale, pos
        worlds.append(worlds[parent] @ m if parent >= 0 else m)
        rotations.append(rotations[parent] @ r if parent >= 0 else r)
    return np.array(worlds), np.array(rotations)


def compact(data, digits=6):
    return np.round(data, digits).tolist()


def reduce_pose(world, posed_rotations, bind_world, bind_rotations, joints):
    bind = bind_world[joints, :3, 3]
    pos = world[joints, :3, 3]
    stage = posed_rotations[joints] @ bind_rotations[joints].transpose(0, 2, 1)
    q, offsets, check_positions, check_rotations = [], [], [], []
    for i, p in enumerate(PARENTS):
        parent_frame = stage[p] if p >= 0 else np.eye(3)
        parent_pos = pos[p] if p >= 0 else np.zeros(3)
        parent_bind = bind[p] if p >= 0 else np.zeros(3)
        q.append(compact(quaternion(parent_frame.T @ stage[i])))
        offsets.append(compact(parent_frame.T @ (pos[i]-parent_pos) - (bind[i]-parent_bind)))

        # Reconstruct the exported reduced rig using the rounded payload, as the editor does.
        relative = bind[i]-parent_bind + offsets[-1]
        check_positions.append(check_positions[p] + check_rotations[p] @ relative if p >= 0 else relative)
        r = rotation(np.array(q[-1]))
        check_rotations.append(check_rotations[p] @ r if p >= 0 else r)
    error = float(np.linalg.norm(np.array(check_positions)-pos, axis=1).max())
    if error > 1e-5 or not np.isfinite(q).all() or np.max(np.abs(np.linalg.norm(q, axis=1)-1)) > 2e-6:
        raise ValueError(f'Reduced FK failed with maximum landmark error {error:.8f} m')
    return q, offsets, np.array(check_positions), np.array(check_rotations), error


def maker_rows(root):
    translation = root / 'BepInEx/Translation/zh-CN/RedirectedResources/assets/abdata/custom/customscenelist/00/cus_pose/translation.txt'
    labels = dict(line.split('=', 1) for line in translation.read_text(encoding='utf-8-sig').splitlines()
                  if '=' in line and not line.startswith('//'))
    for table in ('00','01','70'):
        env = load(root, f'custom/customscenelist/{table}.unity3d')
        asset = next(p for k,p in env.container.items() if k.endswith('/cus_pose.asset'))
        for record in asset.read_typetree()['list'][1:]:
            ident, bundle, controller, ja, state, *_ = record['list']
            label = labels.get(ja, ja)
            if state.startswith('Pose_H_') and label == ja:
                label = f'特殊姿势 {int(state[-2:])+1}'
            yield int(ident), bundle, controller, state, label, ja


def category_for(state):
    if state.startswith(('GSit','Stand_D_01')):
        return '坐姿'
    if state.startswith('GSleep'):
        return '躺姿'
    if state.startswith(('Mstand','Mmannequin')):
        return '男性'
    if state.startswith('Stand'):
        return '站姿'
    return '特殊'


def studio_rows(root):
    categories = {
        1: ('写真', 13), 2: ('表情动作', 7), 3: ('运动', 5), 4: ('站姿', 10), 5: ('日常', 6),
        6: ('坐姿', 10), 7: ('坐姿', 5), 8: ('地面姿势', 14), 10: ('运动', 6), 11: ('表情动作', 3),
        12: ('躺姿', 10), 14: ('男性', 12), 20: ('写真', 4), 60: ('写真', 6), 61: ('写真', 9),
        62: ('运动', 4), 63: ('运动', 3), 64: ('运动', 2), 65: ('写真', 7),
    }
    groups = {0: 0, 7: 1, 10: 2, 17: 3, 25: 4}
    by_category = defaultdict(list)
    for info in sorted((root/'abdata/studio/info').glob('*.unity3d')):
        env = UnityPy.load(str(info))
        for path, asset in sorted(env.container.items()):
            match = re.fullmatch(r'anime_\d+_(\d+)_(\d+)', Path(path).stem)
            if '/anime/' not in path or not match:
                continue
            group, category = map(int, match.groups())
            if group not in groups or category not in categories:
                continue
            for row in asset.read_typetree()['list'][2:]:
                fields = row['list']
                if len(fields) < 7 or not fields[0].isdigit():
                    continue
                _, _, _, label, bundle, controller, state = fields[:7]
                if re.fullmatch(r'studio/anime/\d+\.unity3d', bundle) and state:
                    by_category[category].append((groups[group], bundle, controller, state, label))
    for category, (label, limit) in categories.items():
        yield category, label, limit, sorted(dict.fromkeys(by_category[category]), key=lambda row:row[0])


def studio_states(controller):
    names = dict(controller.m_TOS)
    states = {}
    for machine in controller.m_Controller.m_StateMachineArray:
        for ptr in machine.data.m_StateConstantArray:
            state = ptr.data
            for tree in state.m_BlendTreeConstantArray:
                for node in tree.data.m_NodeArray:
                    index = node.data.m_ClipID
                    if 0 <= index < len(controller.m_AnimationClips):
                        clip = controller.m_AnimationClips[index]
                        if clip.path_id:
                            states.setdefault(names.get(state.m_NameID),clip)
    return states


def pose_fk(q, offsets, bind):
    points, frames = [], []
    for i, parent in enumerate(PARENTS):
        local = bind[i] + offsets[i]
        frame = rotation(np.asarray(q[i]))
        points.append(points[parent] + frames[parent] @ local if parent >= 0 else local)
        frames.append(frames[parent] @ frame if parent >= 0 else frame)
    return np.array(points), np.array(frames)


def floor_height(points, frames):
    feet = [points[i] + frames[i] @ np.array([0., -.082, .093]) for i in (8, 14)]
    heels = [points[i] + frames[i] @ np.array([0., -.082, -.039]) for i in (8, 14)]
    padding = {0:.105, 1:.105, 2:.08, 5:.035, 6:.07, 7:.052, 8:.044, 11:.035, 12:.07, 13:.052, 14:.044}
    return min(*(point[1] for point in feet+heels), *(points[i,1]-radius for i,radius in padding.items()))


def pose_support(points, name=''):
    hips, _, head = points[:3]
    if re.search('うつ伏|仰向|横寝|寝そべ|添い寝|躺|俯卧|仰卧|侧卧', name) or head[1]-hips[1] < .25 and hips[1] < .58:
        return 'lie'
    if re.search('四つん這|四肢着地|四点|猫式', name):
        return 'crawl'
    if re.search('膝立|片膝跪|跪立|单膝跪', name) or min(points[[7,13],1]) < .13 and hips[1] > .47:
        return 'kneel'
    if re.search('しゃが|蹲', name) or hips[1] < .66 and min(points[[7,13],1]) > hips[1]-.15:
        return 'squat'
    if re.search('座|坐|すわ|椅子', name) or hips[1] < .75:
        return 'sit'
    return 'stand'


def studio_poses(root,bones,path_indices,joints,bind_world,bind_rotations,bind,maker_items):
    envs,controllers={},{}
    fingerprints = [pose_fk(p['q'],p['offsets'],bind)[0] for p in maker_items]
    selected,errors,metrics = [],[],[]
    for category, group_label, limit, rows in studio_rows(root):
        count=0
        for _,bundle,controller_name,state,ja in rows:
            if count == limit:
                break
            if bundle not in envs:
                envs[bundle]=load(root,bundle)
            key=bundle,controller_name.casefold()
            if key not in controllers:
                ptr=next((ptr for path,ptr in envs[bundle].container.items() if Path(path).stem.casefold()==key[1]),None)
                if ptr is None:
                    continue
                controller=ptr.read()
                controllers[key]=controller,studio_states(controller)
            controller,named=controllers[key]
            if state in named:
                clip=named[state].read()
            else:
                clip=next((c for ptr in controller.m_AnimationClips if ptr.path_id and (c:=ptr.read()).m_Name==state),None)
            if clip is None or not clip.m_MuscleClip:
                continue
            try:
                start,stop=clip.m_MuscleClip.m_StartTime,clip.m_MuscleClip.m_StopTime
                time=start+(stop-start)*(.36 if stop-start>.25 else 0)
                tracks=sample_studio(clip,path_indices,len(bones),time)
                world,rotations=world_transforms(bones,tracks)
                q,offsets,points,frames,error=reduce_pose(world,rotations,bind_world,bind_rotations,joints)
                if np.max(np.abs(offsets)) > 4 or not np.isfinite(offsets).all():
                    continue
                shift=points[0].copy();shift[1]=floor_height(points,frames)
                offsets[0]=compact(np.array(offsets[0])-shift)
                points,frames=pose_fk(q,offsets,bind)
                if not np.isfinite(points).all() or any(np.linalg.norm(points-prior)/np.sqrt(15)<.045 for prior in fingerprints):
                    continue
            except ValueError as exc:
                errors.append(str(exc));continue
            support=pose_support(points,ja)
            label={'lie':'躺姿','kneel':'跪姿','crawl':'跪姿','sit':'坐姿','squat':'蹲姿'}.get(support,group_label)
            if category==14:
                label='男性'
            selected.append(dict(id=f'studio:{Path(bundle).stem}:{controller_name}:{state}',name=ja,ja=ja,category=label,
                                 tags=[group_label,state,controller_name,'Studio'],studio=True,support=support,
                                 t=round(time,6),duration=round(stop-start,6),q=q,offsets=offsets))
            fingerprints.append(points);count+=1
            metrics.append((error*1000,abs(floor_height(points,frames))*1000))
    if not 100<=len(selected)<=140:
        raise ValueError(f'Expected 100–140 distinct Studio poses, found {len(selected)}. Sample errors: {errors[:5]}')
    error,floor=np.max(metrics,axis=0)
    print(f'KKS Studio: {len(selected)} clips, max rounded FK error {error:.4f} mm, max floor error {floor:.4f} mm')
    return selected


def bake_poses(root):
    bones = skeleton(root)
    path_indices = {zlib.crc32(path.encode()):i for i,(path,_,_) in enumerate(bones)}
    if len(path_indices) != len(bones):
        raise ValueError('Ambiguous skeleton CRC32')
    indices = {path.rsplit('/',1)[-1].lower():i for i,(path,_,_) in enumerate(bones)}
    joints = [indices[j] for j in SOURCE_JOINTS]
    bind_world, bind_rotations = world_transforms(bones)
    states, physical = {}, {}
    for bn, expected in [('custom/custompose.unity3d',70),('custom/custompose_70.unity3d',4)]:
        env = load(root, bn)
        clips = {p.path_id:p.read() for p in env.objects if p.type.name == 'AnimationClip'}
        if len(clips) != expected:
            raise ValueError(f'{bn}: expected {expected} clips, got {len(clips)}')
        physical.update({(bn,ident):clip for ident,clip in clips.items()})
        controller = next(p.read() for p in env.objects if p.type.name == 'AnimatorController')
        names = dict(controller.m_TOS)
        for machine in controller.m_Controller.m_StateMachineArray:
            for ptr in machine.data.m_StateConstantArray:
                state = ptr.data
                node, = [n.data for tree in state.m_BlendTreeConstantArray for n in tree.data.m_NodeArray]
                clip_id = controller.m_AnimationClips[node.m_ClipID].path_id
                states[bn,controller.m_Name,names[state.m_NameID]] = (bn,clip_id)
    items, used = [], set()
    rows = [(states[b,ctrl,s], s, name, ja, ident) for ident,b,ctrl,s,name,ja in maker_rows(root)]
    if len(rows) != 71 or len({r[0] for r in rows}) != 71:
        raise ValueError('Expected 71 distinct Maker rows')
    for (bn,ctrl,state),key in states.items():
        if key not in {r[0] for r in rows}:
            label = {'Fmannequin_00':'女性人台姿势','Mmannequin_00':'男性人台姿势',
                     'Stand_D_00 0':'默认站姿 · 备用'}[state]
            rows.append((key,state,label,state,None))
    max_error = 0
    for key,state,name,ja,maker in rows:
        clip = physical[key]
        world, frames = world_transforms(bones, decode(clip,path_indices,len(bones)))
        q, offsets, points, rotations, error = reduce_pose(world,frames,bind_world,bind_rotations,joints)
        max_error = max(max_error,error)
        cat = category_for(state)
        is_low = cat in ('坐姿','躺姿') or world[indices['cf_j_hips'],1,3] < .75
        aliases = {'Stand_39_00':['挥手','举手','wave'],'Stand_27_00':['抱臂','交叉手臂','crossed arms']}
        if state == 'Stand_39_00':
            assert points[5,1] > points[2,1] and points[5,0] < points[2,0]
        elif state == 'Stand_27_00':
            assert points[5,0] > 0 and points[11,0] < 0
        if state in aliases:
            print(f'{state}: wrist positions {compact(points[[5,11]],4)}, landmark error {error*1000:.4f} mm')
        items.append(dict(id=f'{Path(key[0]).stem}:{key[1]}',maker=maker, name=name,category=cat,support=pose_support(points,ja),
                          tags=list(dict.fromkeys([ja,state,clip.m_Name,cat,*aliases.get(state,[])])), t=SAMPLE_TIME,
                          duration=round(clip.m_MuscleClip.m_StopTime-clip.m_MuscleClip.m_StartTime,6),
                          q=q, offsets=offsets, view='side' if is_low else 'diag'))
        if state in ('GSit_00','GSleep_00'):
            hip = world[indices['cf_j_hips'],1,3]
            if not np.isclose(hip, {'GSit_00':.40613,'GSleep_00':.25029}[state], atol=2e-4):
                raise ValueError(f'{state}: unexpected pelvis height {hip}')
            print(f'{state}: pelvis {hip:.5f} m, landmark error {error*1000:.4f} mm')
        used.add(key)
    if used != physical.keys() or len(items) != 74:
        raise ValueError(f'Expected all 74 physical clips, exported {len(items)}')
    print(f'KKS Maker: 74 clips, 343/343 paths per clip, max rounded FK error {max_error*1000:.4f} mm')
    positions=bind_world[joints,:3,3]
    bind=np.array([positions[i]-positions[p] if p>=0 else positions[i] for i,p in enumerate(PARENTS)])
    items.extend(studio_poses(root,bones,path_indices,joints,bind_world,bind_rotations,bind,items))
    return dict(version=3,joints=JOINTS,parents=PARENTS,bind=compact(bind),items=items)


SERIES = {'全身1人・セクシー系':'单人全身 · 性感', '全身1人・標準系':'单人全身 · 标准',
          '上半身1人':'单人半身', '2人絡み':'双人互动'}
CATEGORIES = {
    '寝そべり':'躺卧','セクシー・露骨寄り系':'性感','立ち':'站立','座り':'坐姿','かわいい系':'可爱',
    '胸寄せ・谷間強調系':'胸部强调','膝立ち・四つん這い':'跪姿与四点支撑','特殊':'特殊','正常位':'正面互动',
    '膝立ち':'跪姿','横座り・女の子座り':'侧坐','後背位':'背后互动','背面座位':'背向坐姿',
    'しゃがみ':'下蹲','前かがみ':'前倾','顔寄せ系':'贴脸','騎乗位':'跨坐','立位':'站姿',
    '立位密着':'站立贴近','のけぞり・反り':'后仰','ひねり':'扭转','側位':'侧卧互动','座位':'坐姿',
    '対面座位':'面对面坐姿','座位密着':'坐姿贴近','密着':'贴近',
}
ANGLES = {'正面':'正面','上から':'俯视','横':'侧面','斜め':'斜侧','下から':'仰视'}


def imported_posewear(source=None, translations=None):
    if source:
        data = json.loads(source.read_text(encoding='utf-8'))
    else:
        with urlopen(POSEWEAR_INDEX, timeout=30) as response:
            data = json.load(response)
    if translations:
        titles = translations.read_text(encoding='utf-8-sig')
    else:
        with urlopen(POSEWEAR_TRANSLATIONS,timeout=30) as response:
            titles = response.read().decode('utf-8-sig')
    localized = {}
    for line in titles.splitlines():
        fields = line.split('|',2)
        if len(fields)==3:localized[fields[0]] = fields[1]
    groups = defaultdict(list)
    for row in data['items']:
        for field, directory in [('サムネ','thumbs'),('原寸','img')]:
            path=PurePosixPath(row[field])
            if path.parts[:1]!=(directory,) or '..' in path.parts or '\\' in row[field]:
                raise ValueError(f'Invalid PoseWear image path: {row[field]}')
        groups[row['系統'],row['ポーズ番号']].append(row)
    if len(groups) != 288 or len(data['items']) != 1439:
        raise ValueError('Unexpected PoseWear index size')
    items = []
    for (series,number), angles in groups.items():
        first = angles[0]
        cat = CATEGORIES[first['分類']]
        ja = first['ポーズ名']
        fallback = '躺姿' if '躺' in cat or '卧' in cat else '坐姿' if any(x in cat for x in '坐跪蹲') else '站姿'
        cover = next((x for x in angles if x['アングル']=='斜め'),first)
        items.append(dict(id=first['id'].rsplit('_',1)[0], number=number, series=SERIES[series],
                          seriesJa=series, name=localized[ja], ja=ja,
                          category=cat, categoryJa=first['分類'], cover=cover['サムネ'], fallback=fallback,
                          views=[[ANGLES[x['アングル']],x['サムネ'],x['原寸']] for x in angles]))
    return dict(source=POSEWEAR_INDEX, translations=POSEWEAR_TRANSLATIONS, base=POSEWEAR_SITE,
                credit='ai-pose-depth-gallery · ギア / PoseWear', items=items)


def axis_turn(axis, degrees):
    axis=np.eye(3)[axis] if isinstance(axis,int) else np.asarray(axis)
    half=np.deg2rad(degrees)*.5
    return rotation(np.r_[axis*np.sin(half),np.cos(half)])


def turn(matrices, index, x=0, y=0, z=0):
    matrices[index]=matrices[index] @ axis_turn(1,y) @ axis_turn(0,x) @ axis_turn(2,z)


def matrix_fk(matrices, offsets, bind):
    points,frames=[],[]
    for i,parent in enumerate(PARENTS):
        delta=bind[i]+offsets[i]
        points.append(points[parent]+frames[parent]@delta if parent>=0 else delta)
        frames.append(frames[parent]@matrices[i] if parent>=0 else matrices[i])
    return np.array(points),np.array(frames)


def align_vectors(before, after):
    before=before/np.linalg.norm(before);after=after/np.linalg.norm(after)
    axis=np.cross(before,after)
    sine=np.linalg.norm(axis);cosine=np.clip(before@after,-1.,1.)
    if sine<1e-8:
        if cosine>0:
            return np.eye(3)
        axis=np.cross(before,np.eye(3)[np.argmin(abs(before))])
        return axis_turn(axis/np.linalg.norm(axis),180)
    return axis_turn(axis/sine,np.rad2deg(np.arctan2(sine,cosine)))


def aim_limb(matrices, offsets, bind, joints, target, pole):
    """Analytic two-bone IK: preserve lengths, clamp extension and put the joint on a bend plane."""
    a,b,c=joints
    points,frames=matrix_fk(matrices,offsets,bind)
    start,middle,end=points[[a,b,c]]
    upper,lower=np.linalg.norm(middle-start),np.linalg.norm(end-middle)
    direction=target-start
    distance=max(1e-6,np.linalg.norm(direction))
    if distance<1e-5:
        direction=end-start;distance=np.linalg.norm(direction)
    direction=direction/distance
    distance=np.clip(distance,max(abs(upper-lower)+.015,(upper+lower)*.26),(upper+lower)*.995)
    bend=pole-direction*(pole@direction)
    if np.linalg.norm(bend)<.02:
        bend=np.cross(direction,np.eye(3)[np.argmin(abs(direction))])
    bend=bend/np.linalg.norm(bend)
    reach=(distance**2+upper**2-lower**2)/(2*distance)
    next_mid=direction*reach+bend*np.sqrt(max(0,upper**2-reach**2))
    frame_a=align_vectors(middle-start,next_mid) @ frames[a]
    frame_b=align_vectors(frame_a @ matrices[b] @ (bind[c]+offsets[c]),direction*distance-next_mid) @ frame_a @ matrices[b]
    matrices[a]=frames[PARENTS[a]].T @ frame_a
    matrices[b]=frame_a.T @ frame_b


def action_profile(text, category, partner):
    if partner:
        if re.search('侧卧|躺卧|跨坐|寝|座る相手',category):
            support='lie'
        elif re.search('坐|座|贴脸',category):
            support='sit'
        elif re.search('站|立位',category):
            support='stand'
        else:
            support='kneel'
        return support,'reach'
    if re.search('四肢着地|四点|四つん這|猫式|女豹',text):
        support='crawl'
    elif re.search('俯卧|仰卧|侧卧|躺|うつ伏|仰向|横寝|肩倒立|桥式|ブリッジ',text+' '+category):
        support='lie'
    elif re.search('跪立|单膝跪|膝立ち',text):
        support='kneel'
    elif re.search('蹲|しゃが',text+' '+category):
        support='squat'
    elif re.search('坐|座|跪坐|すわり|跨坐',text+' '+category):
        support='sit'
    elif '跪' in category:
        support='kneel'
    else:
        support='stand'
    actions=[
        ('overhead','头顶|頭上|上伸|伸懒腰|背伸び|上举|両腕を上|兔耳|うさみみ'),
        ('hair','撩发|抚发|髪|抱头|后脑|後頭|後ろ.*頭|头的后|后颈|うなじ'),
        ('cheek','托腮|頬杖|脸颊|頬|捧脸|剪刀手|ピース|猫爪|爪手|敬礼|歪头'),
        ('mouth','掩嘴|掩口|飞吻|キッス|抵唇|唇|口元|哈欠'),
        ('heart','比心|ハート|合十|合わせる'),
        ('waist','叉腰|腰に手|くびれ|扶住.*腰'),
        ('back','后撑|後ろに手|背手|后手|後ろ手|后撑肘'),
        ('floor','触地|撑地|手を床|手をつ|手前撑|手前推'),
        ('knees','扶膝|膝に手|膝上|脚踝|足首|腿上|大腿|抱腿|抱膝'),
        ('cross','环抱|双臂.*交叉|抱臂|クロス|腕組み|自抱|抱きしめ'),
        ('reach','伸手|展臂|指差|指向|手扶墙|前伸|ささやき|相拥|抱き合'),
        ('chest','胸前|胸元|挤胸|托胸|捂胸|抚胸|放胸|遮挡|バスト|胸部强调'),
    ]
    return support,next((name for name,pattern in actions if re.search(pattern,text+' '+category)),None)


def base_pool(poses, bind):
    pools=defaultdict(list)
    for row in poses:
        points,frames=pose_fk(row['q'],row['offsets'],bind)
        pools[row['support']].append((row,points,frames))
    return pools


def choose_base(pools, support, action, text, rng):
    candidates=pools[support] or pools['kneel']
    def cost(entry):
        _,p,f=entry
        forward=f[1,2,2]
        head,waist,chest=p[2],p[0],p[1]
        hands=p[[5,11]]
        score=0.
        if support=='stand':
            score+=abs(p[8,1]-p[14,1])*.5+max(0,1.03-waist[1])*2
        if support=='lie':
            goal=-1 if re.search('仰卧|仰向|桥式',text) else 0 if re.search('侧卧|横寝|横向',text) else 1 if re.search('俯卧|うつ伏',text) else None
            if goal is not None:score+=abs(f[1,1,2]+goal)*1.5
        if action in ('overhead','hair','cheek','mouth'):
            score+=float(np.min(np.linalg.norm(hands-head,axis=1)))*.6
        if action in ('heart','chest','cross'):
            score+=float(np.mean(np.linalg.norm(hands-chest,axis=1)))*.65
        if action=='waist':
            score+=float(np.min(np.linalg.norm(hands-waist,axis=1)))*.65
        if action=='floor':
            score+=float(max(0,np.min(hands[:,1])))*.7
        if action=='back':
            score+=float(np.mean(hands[:,2]-waist[2]))*.5
        if action=='reach':
            score-=forward*.2
        return score+rng.uniform(0,.32)
    return min(candidates,key=cost)[0]


def fit_support(matrices, offsets, bind, support, text, side, rng):
    if support=='crawl':
        matrices[0]=axis_turn(0,53+rng.uniform(-9,12))
        matrices[1]=axis_turn(0,23)
        matrices[2]=axis_turn(0,-35)
    elif re.search('前倾|前屈|前かが|前屈み',text) and support!='lie':
        turn(matrices,0,x=24);turn(matrices,1,x=18);turn(matrices,2,x=-11)
    elif re.search('后仰|反ら|のけぞり|胸を張|挺胸',text) and support!='lie':
        turn(matrices,1,x=-16);turn(matrices,2,x=8)
    if re.search('回眸|回头|扭|振り|ひね',text):
        turn(matrices,0,y=side*13);turn(matrices,1,y=side*25);turn(matrices,2,y=side*29)
    if re.search('歪头|侧倾|しなら|横に傾',text):
        turn(matrices,1,z=side*13);turn(matrices,2,z=-side*17)
    if re.search('仰视|見上|上目',text):
        turn(matrices,2,x=-13)
    if re.search('低头|俯视|見下',text):
        turn(matrices,2,x=13)
    for i,span in [(0,6),(1,9),(2,17)]:
        turn(matrices,i,*rng.uniform(-span,span,3))
    for ordinal,(a,b,c) in enumerate([(6,7,8),(12,13,14)]):
        sign=2*ordinal-1
        points,frames=matrix_fk(matrices,offsets,bind)
        hip,knee,ankle=points[[a,b,c]]
        pole=frames[0]@np.array([sign*.21,0,1.])
        target=ankle+rng.uniform(-.045,.045,3)
        if support=='crawl':
            target=hip+np.array([sign*.15,-.45,-.49+rng.uniform(-.06,.06)])
            pole=np.array([sign*.19,-1.,.18])
        elif re.search('鸭子坐|ぺたん|女の子座り|正座|跪坐',text):
            target=hip+np.array([sign*(.31 if '正座' not in text else .07),-.02,-.42])
            pole=np.array([sign*.3,-.97,.65])
        elif re.search('伸腿|脚を伸ば|双腿前伸',text) and support=='sit':
            target=hip+np.array([sign*.09,-.14,.80])
            pole=np.array([sign*.25,.8,.55])
        elif re.search('开腿|开脚|開脚|开膝|膝を開|V字|M字',text):
            target+=frames[0]@np.array([sign*(.28 if support=='stand' else .38),.07,.08])
        elif (sign==side or '双腿' in text) and re.search('抬腿|抬一腿|一腿|单腿|高抬|片脚|片足|片膝を|一脚',text):
            rear=bool(re.search('后抬|向后|後ろ',text))
            target=hip+np.array([sign*.19,-.23 if rear else -.28,-.63 if rear else .59])
            if re.search('过头|至肩|垂直|I字|高く伸ば',text):
                target=hip+np.array([sign*.32,.46,.31])
            pole=np.array([sign*.31,-.18 if rear else .7,.85])
        elif (sign==side or re.search('双脚|両足',text)) and re.search('上翘|足を上げ',text) and support=='lie':
            target=ankle+np.array([0,.28,-.14]);pole=np.array([sign*.22,-.9,.1])
        aim_limb(matrices,offsets,bind,(a,b,c),target,pole)


def fit_hands(matrices, offsets, bind, support, action, text, side, rng):
    one=bool(re.search('单手|一手|一臂|片手|片腕|片肘|一肩|单臂|手指',text))
    for ordinal,(a,b,c,knee) in enumerate([(3,4,5,7),(9,10,11,13)]):
        sign=2*ordinal-1
        points,frames=matrix_fk(matrices,offsets,bind)
        head,chest,waist=points[2],points[1],points[0]
        shoulder,elbow,wrist=points[[a,b,c]]
        cur=action if not one or side==sign else 'waist' if '叉腰' in text else None
        if cur is None and support=='crawl':cur='floor'
        basis=frames[1]
        def at(origin,x,y,z):return origin+basis@np.array([sign*x,y,z])
        targets={
            'overhead':at(head,.18,.25,.065), 'hair':at(head,.09,.09,.005),
            'cheek':at(head,.105,.065,.145), 'mouth':at(head,.039,.023,.17),
            'heart':at(chest,.055,.115,.25), 'waist':at(waist,.17,-.035,.075),
            'back':at(waist,.22,-.23,-.24), 'knees':points[knee]+np.array([sign*.025,.065,.075]),
            'cross':at(chest,-.09,.001,.23), 'chest':at(chest,.085,.025,.255),
            'reach':at(shoulder,.105,-.15,.42), 'floor':np.array([shoulder[0]+sign*.075,.045,shoulder[2]+.22]),
        }
        if cur=='overhead' and ('心' in text or 'ハート' in text):
            targets[cur]=at(head,.035,.26,.095)
        if cur=='hair' and re.search('抱头|后脑|後頭|後ろ',text):
            targets[cur]=at(head,.09,.09,-.09)
        if cur=='cheek' and re.search('剪刀手|ピース|敬礼',text):
            targets[cur]=at(head,.19 if '敬礼' in text else .138,.095,.18)
        target=targets.get(cur,wrist)+basis@rng.uniform(-.035,.035,3)
        pole=basis@np.array([sign*.95,-.30,-.11 if cur in ('hair','waist','cross','back') else .27])
        if cur is None:
            pole=elbow-shoulder
        aim_limb(matrices,offsets,bind,(a,b,c),target,pole)
        turn(matrices,c,*rng.uniform(-16,16,3))


def synthesize(base, bind, support, action, text, rng, partner=False):
    matrices=[rotation(np.array(q)) for q in base['q']]
    offsets=np.array(base['offsets'])
    side=-1 if re.search('左|左側',text) else 1 if re.search('向右|右へ|右側',text) else rng.choice([-1,1])
    offsets[0,[0,2]]=-bind[0,[0,2]]
    fit_support(matrices,offsets,bind,support,text,side,rng)
    fit_hands(matrices,offsets,bind,support,action,text,side,rng)
    if partner:
        matrices[0]=axis_turn(1,145+rng.uniform(-19,35)) @ matrices[0]
    points,frames=matrix_fk(matrices,offsets,bind)
    offsets[0,1]-=floor_height(points,frames)
    q=compact([quaternion(m) for m in matrices]);offsets=compact(offsets)
    points,frames=pose_fk(q,offsets,bind)
    if not np.isfinite(offsets).all() or np.max(np.abs(np.linalg.norm(q,axis=1)-1))>2e-6:
        raise ValueError('Invalid synthesized joint data')
    return q,offsets,points,abs(floor_height(points,frames))


def bake_posewear(poses, source=None, translations=None):
    if source or translations:
        catalog=imported_posewear(source,translations)
    else:
        catalog=json.loads((OUTPUT/'posewear-catalog.json').read_text(encoding='utf-8'))
    catalog.pop('fallback',None)
    catalog['version']=2
    bind=np.array(poses['bind'])
    pools=base_pool(poses['items'],bind)
    fingerprints=[]; max_floor=0; pairs=0
    limbs=[4,5,7,8,10,11,13,14]
    bind_lengths=np.linalg.norm(bind[limbs],axis=1)
    for row in catalog['items']:
        row.pop('fallback',None)
        rng=np.random.default_rng(zlib.crc32(row['id'].encode()))
        text=row['name']+' '+row['ja']
        support,action=action_profile(text,row['category'],False)
        best=None
        for _ in range(8):
            base=choose_base(pools,support,action,text,rng)
            shot=synthesize(base,bind,support,action,text,rng)
            points=shot[2]
            distance=min((np.linalg.norm(points-prior)/np.sqrt(15) for prior in fingerprints),default=1.)
            if best is None or distance>best[0]:
                best=distance,base,shot
            if distance>.10:
                break
        distance,base,(q,offsets,points,error)=best
        row.update(q=q,offsets=offsets,synthesized=True,support=support,basePose=base['id'])
        fingerprints.append(points);max_floor=max(max_floor,error)
        if row['seriesJa']=='2人絡み':
            support,action=action_profile(text,row['category'],True)
            base=choose_base(pools,support,action,text,rng)
            q,offsets,_,error=synthesize(base,bind,support,action,text,rng,True)
            row.update(qB=q,offsetsB=offsets,supportB=support)
            max_floor=max(max_floor,error);pairs+=1
    ratios=np.array([np.linalg.norm((bind+row[key])[limbs],axis=1)/bind_lengths
                     for row in catalog['items'] for key in ('offsets','offsetsB') if key in row])
    if not np.isfinite(ratios).all() or ratios.min()<.85 or ratios.max()>1.15:
        raise ValueError('PoseWear limb lengths exceed the bound skeleton range')
    if len(fingerprints)!=288:
        raise ValueError(f'Expected 288 PoseWear poses, found {len(fingerprints)}')
    landmarks=np.array(fingerprints)
    nearest=min(np.linalg.norm(landmarks[i+1:]-p,axis=(1,2)).min()/np.sqrt(15) for i,p in enumerate(landmarks[:-1]))
    if nearest<.035 or max_floor>2e-5:
        raise ValueError(f'PoseWear validation: nearest landmarks {nearest:.5f} m, floor {max_floor:.6f} m')
    print(f'PoseWear: 288 poses, {pairs} partners, {sum(len(x["views"]) for x in catalog["items"])} online views; '
          f'minimum landmark RMS distance {nearest*1000:.1f} mm, max floor error {max_floor*1000:.4f} mm, '
          f'limb length ratios {ratios.min():.3f}–{ratios.max():.3f}')
    return catalog


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--game', type=Path, default=GAME)
    parser.add_argument('--output', type=Path, default=OUTPUT)
    parser.add_argument('--posewear-index', type=Path, help='Use an already downloaded items.json')
    parser.add_argument('--posewear-translations', type=Path, help='Use an already downloaded tr_pose.txt')
    args = parser.parse_args()
    output = args.output.resolve()
    if output.is_relative_to(args.game.resolve()):
        parser.error('Output must be outside the read-only game installation')
    poses = bake_poses(args.game)
    references = bake_posewear(poses, args.posewear_index, args.posewear_translations)
    output.mkdir(parents=True,exist_ok=True)
    for name,data in [('kks-poses.json',poses),('posewear-catalog.json',references)]:
        file = output / name
        file.write_text(json.dumps(data,ensure_ascii=False,separators=(',',':'))+'\n',encoding='utf-8')
        print(f'{name}: {file.stat().st_size:,} bytes')


if __name__ == '__main__':
    main()
