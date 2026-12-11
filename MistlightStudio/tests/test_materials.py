import base64
import io
from pathlib import Path
import struct
import sys
import tempfile
import unittest
import zipfile
import msgpack

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'windows'))
from materials import MaterialStore

def test_card():
    mp=lambda obj:msgpack.packb(obj,use_bin_type=True)
    field=lambda b:struct.pack('<I',len(b))+b
    ref=mp(dict(ModID='mistlight.test',CategoryNo=122,Slot=77))
    data=mp({'com.bepis.sideloader.universalautoresolver':[0,{'info':[ref]}]})
    index=mp({'lstInfo':[{'name':'KKEx','pos':0,'size':len(data)}]})
    magic='【KoiKatuChara】'.encode()
    return b'\x89PNG\r\n\x1a\n'+b'\0\0\0\0IEND\xaeB\x60\x82'+bytes(4)+bytes([len(magic)])+magic+b'\x011'+field(b'')+field(index)+struct.pack('<Q',len(data))+data

class MaterialsTest(unittest.TestCase):
    def test_import_offline_then_remove_original(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);source=root/'test.zipmod'
            with zipfile.ZipFile(source,'w') as z:
                z.writestr('manifest.xml','<manifest><guid>mistlight.test</guid><name>fixture</name></manifest>')
                z.writestr('abdata/list/test.csv','122\ntest\n0\nID,Name,MainAB,MainData\n77,Fixture,none.unity3d,p_dummy\n')
            store=MaterialStore(root/'data',ROOT/'windows/convert.py')
            store.register([source]);source.unlink()
            card=base64.b64encode(test_card()).decode();first=store.prepare(card)
            self.assertTrue(first);self.assertEqual(first,store.prepare(card))
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(first))) as z:
                data=msgpack.unpackb(z.read('meshes.msgpack'),raw=False)
            self.assertTrue(data['models']['mistlight.test|122|77']['empty'])
            with self.assertRaises(ValueError):store.register([],root/'missing')
            self.assertEqual(1,len(store.read()['mods']))
if __name__=='__main__':unittest.main()
