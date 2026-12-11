"""Bake the active KKS Maker lists into two seekable mist-native-4 ZIPs."""

import argparse
from functools import lru_cache
import hashlib
import io
import os
from pathlib import Path
import struct
import sys
import tempfile
import zipfile

import msgpack
from PIL import Image
import UnityPy

# The bundled Windows Python uses an isolated ._pth and omits the script directory.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_assets import Builder, JOINTS
from native_base import IMAGE_FIELDS, LIST_MAPS, add_bodies, raw, shape_table, unpack


ROOT = Path(__file__).resolve().parents[1]
BASE = 'KKS_全量基础与服发.mistassets'
ACCESSORIES = 'KKS_全量配件.mistassets'
PREFIXES = {
    2: 'cha_eyeset', 3: 'bodypaint_layout', 4: 'cha_default_cos_f', 5: 'cha_default_cos_m',
    7: 'facepaint_layout', 8: 'mole_layout', 100: 'bo_head', 120: 'ao_none',
    416: 'face_preset',
}
for start, prefix, suffixes in (
    (101, 'bo_hair_', 'b f s o'),
    (105, 'co_', 'top bot bra shorts gloves panst socks shoes'),
    (121, 'ao_', 'hair head face neck body waist leg arm hand kokan'),
    (200, 'cpo_sailor_', 'a b c'), (210, 'cpo_jacket_', 'a b c'),
    (400, 'mt_', 'face_detail eyeshadow cheek lip lipline face_paint eyebrow eye_white eye eye_gradation eye_hi_up eye_hi_down eyeline_up eyeline_down nose mole'),
    (420, 'mt_', 'body_detail body_paint sunburn nip underhair'),
    (430, 'mt_', 'pattern emblem ramp hairgloss'),
):
    PREFIXES.update((start + i, prefix + suffix) for i, suffix in enumerate(suffixes.split()))

TEXTURES = {**IMAGE_FIELDS, 405: 'PaintTex', 415: 'MoleTex',
            **dict.fromkeys(range(430, 434), 'MainTex')}
MAPS = {**LIST_MAPS, 'OverBraMask': 'OverBraMaskAB', 'OverInnerMask': 'OverInnerMaskAB'}


def load_lists(root):
    active = {}
    for path in sorted((root / 'list/characustom').glob('*.unity3d')):
        for name, ptr in UnityPy.load(str(path)).container.items():
            if ptr.type.name != 'TextAsset':
                continue
            table = unpack(raw(ptr))
            cat = table['categoryNo']
            stem = Path(name).stem
            prefix = PREFIXES.get(cat)
            if not prefix or not stem.startswith(prefix + '_'):
                continue
            if not stem[len(prefix) + 1:].split('_', 1)[0].isdigit():
                continue
            for ident, fields in table['dictList'].items():
                key = cat, int(ident)
                if key not in active or 101 <= cat <= 104:
                    active[key] = (dict(zip(table['lstKey'], fields)), path.name, stem, table['distributionNo'])
    if not active:
        raise ValueError(f'No active KKS Maker tables in {root}')
    return active


def short_hash(data):
    return hashlib.sha256(data).hexdigest()[:24]


class Archive:
    def __init__(self, zip_file, stream):
        self.zip = zip_file
        self.stream = stream
        self.index = {}
        self.catalog = []
        self.model_entries = {}
        self.provenance = {}
        self.missing = {}
        self.revision = hashlib.sha256()

    def entry(self, name, data, method=zipfile.ZIP_STORED):
        if name in self.index:
            return self.index[name]
        self.zip.writestr(name, data, compress_type=method)
        info = self.zip.getinfo(name)
        position = self.stream.tell()
        self.stream.seek(info.header_offset + 26)
        name_size, extra_size = struct.unpack('<HH', self.stream.read(4))
        self.stream.seek(position)
        location = [info.header_offset + 30 + name_size + extra_size, info.compress_size, info.file_size, method]
        self.index[name] = location
        self.revision.update(struct.pack('<I', info.CRC))
        return location

    def model(self, key, record):
        ident = short_hash(key.encode())
        self.entry(f'models/{ident}.msgpack', msgpack.packb(record, use_bin_type=True), zipfile.ZIP_DEFLATED)
        self.model_entries[key] = ident

    def finish(self, builder):
        self.revision.update(msgpack.packb(self.catalog, use_bin_type=True))
        self.revision.update(msgpack.packb(self.model_entries, use_bin_type=True))
        manifest = dict(
            format='mist-native-4', joints=JOINTS, anchors=builder.anchors,
            sources={'base': ['Koikatu Sunshine abdata', 'ILLUSION', '', '']},
            bodyTex=builder.body_tex, bodyDetail=builder.body_detail, bodyLine=builder.body_line,
            faceTex=builder.face_tex, faceDetail=builder.face_detail, faceLine=builder.face_line,
            catalog=self.catalog, index=dict(self.index), models=self.model_entries,
            provenance=self.provenance, missing=self.missing, revision=self.revision.hexdigest(),
            categories=sorted({row[1] for row in self.catalog if isinstance(row[1], int)}),
        )
        payload = msgpack.packb(manifest, use_bin_type=True)
        location = self.entry('manifest.msgpack', payload)
        # The EOCD comment locates the root manifest without reading the central directory.
        self.zip.comment = ('mist-native-4:' + ':'.join(map(str, location))).encode('ascii')
        return len(payload) + sum(
            entry[1] for name, entry in self.index.items() if name.startswith('thumb/')
        )


class TextureEntries(dict):
    def __init__(self, archive):
        self.archive = archive

    def __setitem__(self, ident, png):
        self.archive.entry(f'tex/{ident}.png', png)


def bake(root, dest, rows, include_bodies):
    def safe_path(name):
        path = (root / name).resolve()
        return path if path.is_relative_to(root) and path.is_file() else None

    @lru_cache(maxsize=6)
    def bundle(name):
        path = safe_path(name) if name and name != '0' else None
        return UnityPy.load(str(path)) if path else None

    def find(env, name, asset_type):
        if not env or not name or name == '0':
            return None
        stem = Path(name).stem.lower()
        return next((ptr for key, ptr in env.container.items()
                     if ptr.type.name == asset_type and Path(key).stem.lower() == stem), None)

    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=dest.parent, suffix='.tmp', delete=False) as stream:
            temporary = Path(stream.name)
            with zipfile.ZipFile(stream, 'w') as zip_file:
                archive = Archive(zip_file, stream)
                builder = Builder()
                builder.textures = TextureEntries(archive)

                def image(env, name, mask=False):
                    return builder.image(find(env, name, 'Texture2D'), mask)

                @lru_cache(maxsize=None)
                def listed_image(ab, name, mask=False):
                    return image(bundle(ab), name, mask)

                @lru_cache(maxsize=None)
                def thumbnail(ab, name):
                    ptr = find(bundle(ab), name, 'Texture2D')
                    if not ptr:
                        return ''
                    stream = io.BytesIO()
                    ptr.read().image.convert('RGBA').resize((80, 80), Image.Resampling.LANCZOS).save(
                        stream, 'WEBP', quality=75)
                    data = stream.getvalue()
                    ident = short_hash(data)
                    archive.entry(f'thumb/{ident}.webp', data)
                    return ident

                if include_bodies:
                    add_bodies(builder, root, bundle, image)
                    for cat, sex in (('body', 1), ('mbody', 0)):
                        key = f'base|{cat}|1'
                        record = builder.models.pop(key)
                        archive.model(key, record)
                        archive.catalog.append([key, cat, 1, record['name'], sex, '', True, '', [], 0, False])
                anchors = dict(builder.anchors)

                def extract(key, cat, row, label, empty):
                    ab = row.get('MainAB') or row.get('ColorMaskAB') or row.get('MainTexAB')
                    if empty:
                        return {'name': label, 'cat': cat, 'empty': True, 'meshes': []}
                    if cat in (400, 420):
                        return dict(name=label, cat=cat, kind='texture', meshes=[],
                                    normal=listed_image(ab, row['NormallMapDetail'], True),
                                    line=listed_image(ab, row['LineMask'], True))
                    if cat in TEXTURES:
                        return dict(name=label, cat=cat, kind='texture', meshes=[],
                                    image=listed_image(ab, row.get(TEXTURES[cat]), cat == 409),
                                    shadow=listed_image(ab, row.get('EyelineShadowTex')))
                    if cat in (2, 3, 4, 5, 7, 8, 416):
                        kind = 'layout' if cat in (3, 7, 8) else 'preset'
                        record = dict(name=label, cat=cat, kind=kind, meshes=[], data=row)
                        if cat == 416:
                            ptr = find(bundle(ab), row.get('MainData'), 'TextAsset')
                            if ptr:record['preset'] = raw(ptr)
                        if cat == 2:
                            record['image'] = listed_image(row.get('MainTexAB'), row.get('MainTex'))
                            record['effectImage'] = listed_image(row.get('EpsTexAB'), row.get('EpsTex'))
                        if cat in (4, 5):
                            record['coordinates'] = [raw(ptr) for i in range(1, 8)
                                if (ptr := find(bundle(ab), row.get(f'DefCoorde{i:02d}'), 'TextAsset'))]
                        return record
                    env = bundle(ab)
                    prefab = row.get('MainData')
                    if not env or not prefab:
                        return None
                    maps = {}
                    for field, ab_field in MAPS.items():
                        name = row.get(field)
                        if name and name != '0':
                            source = row.get(ab_field)
                            ref = listed_image(source if source and source != '0' else ab, name, 'Mask' in field)
                            if ref:maps[field] = ref
                            else:archive.missing.setdefault(key, []).append(field)
                    if maps.get('MainTex'):maps['listTex'] = maps['MainTex']
                    if maps.get('ColorMaskTex'):maps['listMask'] = maps['ColorMaskTex']
                    if not builder.build(key, cat, prefab, label, env, maps, authored=True):
                        return None
                    record = builder.models.pop(key)
                    if cat == 100:
                        record['shapes'] = shape_table(root, env, animation=row.get('ShapeAnime'))
                    record.update({field: int(row[field]) for field in ('NotBra', 'HideShorts', 'HideHair', 'StateType', 'KokanHide')
                                   if row.get(field, '').lstrip('-').isdigit()})
                    return record

                for (cat, ident), (row, table_bundle, table_name, distribution) in rows:
                    builder.images.clear()
                    key = f'base|{cat}|{ident}'
                    label = row.get('Name') or f'{table_name} {ident}'
                    empty = (row.get('MainData') == 'p_dummy' or cat == 120 or
                             (cat in TEXTURES and row.get(TEXTURES[cat]) in ('0', '')))
                    thumb_ab, thumb_name = row.get('ThumbAB'), row.get('ThumbTex')
                    if empty and (thumb_ab in (None, '', '0') or thumb_name in (None, '', '0')):
                        thumb_ab, thumb_name = 'chara/etc.unity3d', 'thumb_none'
                    thumb = thumbnail(thumb_ab, thumb_name)
                    record = extract(key, cat, row, label, empty)
                    if not thumb and thumb_name not in (None, '', '0'):
                        archive.missing.setdefault(key, []).append('thumbnail')
                    if record is None:
                        archive.missing.setdefault(key, []).append('prefab')
                    elif record.get('kind') == 'texture' and not any(record.get(k) for k in ('image', 'normal', 'line')):
                        archive.missing.setdefault(key, []).append('texture')
                    elif record.get('kind') == 'preset' and cat == 416 and 'preset' not in record:
                        archive.missing.setdefault(key, []).append('preset')
                    if record is not None and not empty:archive.model(key, record)
                    if cat == 100 and ident == 0 and record:
                        builder.face_tex = record.get('listTex', '')
                    if cat == 400 and ident == 0 and record:
                        builder.face_line = record.get('line', '')
                    prefab = row.get('MainData', '')
                    sex = 0 if prefab.startswith('p_cm_') else 1 if 105 <= cat <= 112 and prefab.startswith('p_cf_') else -1
                    archive.catalog.append([key, cat, ident, label, sex, thumb, bool(record and record['meshes']),
                                            row.get('Parent', ''), (record or {}).get('defaultColors', []),
                                            (record or {}).get('colorFlags', 0), empty])
                    archive.provenance[key] = [table_bundle, table_name, distribution, row.get('MainManifest', '')]
                builder.anchors = anchors
                catalog_bytes = archive.finish(builder)
        os.replace(temporary, dest)
        print(f'{dest.name}: {len(archive.catalog)} styles, {len(archive.model_entries)} records, '
              f'{catalog_bytes:,} catalog + thumbnail bytes, {len(archive.missing)} rows with missing dependencies')
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--abdata', type=Path, default=Path(r'D:\H\kks\KoikatuSunshine\abdata'))
    cli.add_argument('--out-dir', type=Path, default=ROOT / '原生资源')
    cli.add_argument('--limit', type=int, help='Limit list rows per output archive for smoke testing')
    cli.add_argument('--skip-accessories', action='store_true')
    args = cli.parse_args()
    if args.limit is not None and args.limit < 1:cli.error('--limit must be positive')
    root = args.abdata.resolve()
    dest = args.out_dir.resolve()
    if dest.is_relative_to(root) or dest.is_relative_to(Path(r'D:\H\kks\KoikatuSunshine').resolve()):
        cli.error('--out-dir must be outside the game installation')
    active = load_lists(root)
    counts = {cat: sum(key[0] == cat for key in active) for cat in sorted(PREFIXES)}
    print('Active lists:', counts, flush=True)
    dest.mkdir(parents=True, exist_ok=True)
    for filename, acc in ((BASE, False), (ACCESSORIES, True)):
        if acc and args.skip_accessories:continue
        rows = sorted((k, row) for k, row in active.items() if (120 <= k[0] <= 130) == acc)
        if args.limit is not None:
            # Sample distinct categories first so the smoke test covers meshes and appearance textures.
            first = {}
            for key, row in rows:
                if (row[0].get('MainData') != 'p_dummy' and row[0].get('ThumbTex') not in ('0', '', None) and
                    (key[0] not in TEXTURES or row[0].get(TEXTURES[key[0]]) not in ('0', '', None))):
                    first.setdefault(key[0], (key, row))
            priority = (100, 101, 102, 105, 106, 200, 210, 408, 422, 423, 424, 433)
            samples = [first[cat] for cat in priority if cat in first] if not acc else list(first.values())
            chosen = {key for key, _ in samples}
            rows = (samples + [(key, row) for key, row in rows if key not in chosen])[:args.limit]
        bake(root, dest / filename, rows, not acc)


if __name__ == '__main__':
    main()
