# 아이콘·매니페스트를 Go 가 링크할 수 있는 COFF .syso 로 만듦
import struct, sys
ico = open(sys.argv[1], 'rb').read()
_, _, n = struct.unpack('<HHH', ico[:6])
icons, grp = [], struct.pack('<HHH', 0, 1, n)
for i in range(n):
    w, h, cc, r, pl, bc, sz, off = struct.unpack('<BBBBHHII', ico[6+16*i:22+16*i])
    icons.append((i+1, ico[off:off+sz]))
    grp += struct.pack('<BBBBHHIH', w, h, cc, r, pl, bc, sz, i+1)
man = b'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
<assemblyIdentity version="1.5.1.0" processorArchitecture="*" name="IUX.ScanQC.Setup" type="win32"/>
<description>ScanQC Setup</description>
<dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/></dependentAssembly></dependency>
<trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security></trustInfo>
<compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1"><application><supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/><supportedOS Id="{1f676c76-80e1-4239-95bb-83d0f6d0da78}"/><supportedOS Id="{4a2f28e3-53b9-4441-ba9c-d69d4a4a6e38}"/><supportedOS Id="{35138b9a-5d96-4fbd-8e2d-a2440225f93a}"/></application></compatibility>
<application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings><dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware><dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness></windowsSettings></application>
</assembly>'''
types = [(3, icons), (14, [(1, grp)]), (24, [(1, man)])]
LANG = 0x0409
# 크기 계산: root + type dirs + lang dirs
def dsize(k): return 16 + 8*k
off = dsize(len(types))
type_off = []
for t, items in types:
    type_off.append(off); off += dsize(len(items))
lang_off = []
for t, items in types:
    lo = []
    for _ in items: lo.append(off); off += dsize(1)
    lang_off.append(lo)
de_off = []
for t, items in types:
    d = []
    for _ in items: d.append(off); off += 16
    de_off.append(d)
off = (off + 7) & ~7
data_off = []
for t, items in types:
    d = []
    for _, b in items:
        d.append(off); off += len(b); off = (off + 7) & ~7
    data_off.append(d)
buf = bytearray(off)
def dirhdr(at, k): struct.pack_into('<IIHHHH', buf, at, 0, 0, 0, 0, 0, k)
dirhdr(0, len(types))
for i, (t, items) in enumerate(types):
    struct.pack_into('<II', buf, 16+8*i, t, 0x80000000 | type_off[i])
    dirhdr(type_off[i], len(items))
    for j, (rid, b) in enumerate(items):
        struct.pack_into('<II', buf, type_off[i]+16+8*j, rid, 0x80000000 | lang_off[i][j])
        dirhdr(lang_off[i][j], 1)
        struct.pack_into('<II', buf, lang_off[i][j]+16, LANG, de_off[i][j])
        struct.pack_into('<IIII', buf, de_off[i][j], data_off[i][j], len(b), 0, 0)
        buf[data_off[i][j]:data_off[i][j]+len(b)] = b
relocs = [de_off[i][j] for i in range(len(types)) for j in range(len(types[i][1]))]
raw_ptr = 20 + 40
rel_ptr = raw_ptr + len(buf)
sym_ptr = rel_ptr + 10*len(relocs)
out = bytearray()
out += struct.pack('<HHIIIHH', 0x8664, 1, 0, sym_ptr, 1, 0, 0)
out += struct.pack('<8sIIIIIIHHI', b'.rsrc', 0, 0, len(buf), raw_ptr, rel_ptr, 0, len(relocs), 0, 0x40000040)
out += buf
for r in relocs: out += struct.pack('<IIH', r, 0, 3)
out += struct.pack('<8sIhHBB', b'.rsrc', 0, 1, 0, 3, 0)
out += struct.pack('<I', 4)
open(sys.argv[2], 'wb').write(out)
print('ok', len(out))
