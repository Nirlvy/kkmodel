import ctypes
import os
from pathlib import Path
import sys
import traceback

if __name__=='__main__':
    app_dir=Path(sys.argv[0]).resolve().parent/'app'
    sys.path.insert(0,str(app_dir))
    try:
        from desktop import run
        run(app_dir)
    except Exception:
        target=Path(os.environ['LOCALAPPDATA'])/'MistlightAtelier'/'startup.log'
        target.parent.mkdir(parents=True,exist_ok=True);target.write_text(traceback.format_exc(),encoding='utf-8')
        ctypes.windll.user32.MessageBoxW(None,'无法启动雾灯工作室。\n'+str(target),'雾灯工作室',16)
