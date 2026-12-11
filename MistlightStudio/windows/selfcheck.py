"""Report the desktop prerequisites and verify Python/native importer modules on Windows."""
import importlib
import json
from pathlib import Path
import struct
import sys

def run():
    failures=0
    for name in ('numpy','msgpack','PIL.Image','UnityPy','build_assets','webview','clr'):
        try:importlib.import_module(name);print('[OK]',name)
        except Exception as e:failures+=1;print('[FAIL]',name,str(e))
    try:
        import webview,clr
        for lib in ['Microsoft.Web.WebView2.Core','Microsoft.Web.WebView2.WinForms']:
            clr.AddReference(str(Path(webview.__file__).parent/'lib'/(lib+'.dll')))
        from Microsoft.Web.WebView2.Core import CoreWebView2Environment
        version=CoreWebView2Environment.GetAvailableBrowserVersionString(None)
        if not version:raise ValueError('WebView2 Runtime missing')
        print('[OK] Microsoft WebView2',version)
    except Exception as e:failures+=1;print('[FAIL] WebView2',str(e))
    print('Python',sys.version.split()[0],struct.calcsize('P')*8,'bit');return bool(failures)
if __name__=='__main__':raise SystemExit(run())
