"""Package a tested static build. Run from code/. No network or signing."""
from pathlib import Path
from hashlib import sha256
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import json

root = Path("dist-static")
target = Path("../materials/VaultVeil_Static_HTTPS.zip")
evidence = target.parent / "evidence" / "round5"
evidence.mkdir(parents=True, exist_ok=True)
files = {}
for path in sorted(root.rglob("*")):
    if path.is_symlink():
        raise ValueError("No symlink assets")
    if not path.is_file():
        continue
    name = path.relative_to(root).as_posix()
    if name not in {"index.html", "_headers"} and not name.startswith(("assets/", "tfhe/")):
        raise ValueError("Unexpected file. This packager is for the session-only release.")
    files[name] = path.read_bytes()
assert {"index.html", "_headers", "tfhe/tfhe_bg.wasm", "tfhe/tfhe.js"} <= files.keys()
tmp = target.with_suffix(".zip.part")
with ZipFile(tmp, "w") as z:
    for name, data in files.items():
        info = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
        info.external_attr = 0o100644 << 16
        z.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
with ZipFile(tmp) as z:
    assert z.testzip() is None and z.namelist() == list(files)
    for name in files:
        assert z.read(name) == (root / name).read_bytes()
digest = sha256(tmp.read_bytes()).hexdigest()
tmp.replace(target)
target.with_suffix(".sha256").write_text(f"{digest}  {target.name}\n")
(evidence / "static-files.json").write_text(json.dumps({
    "archive":target.name,"sha256":digest,"files":len(files),"bytes":target.stat().st_size,
    "entries":{name:sha256(data).hexdigest() for name,data in files.items()}
},indent=2)+"\n")
print(len(files), "files matched, CRC verified", digest)
