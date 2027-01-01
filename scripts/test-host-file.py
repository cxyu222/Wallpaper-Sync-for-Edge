import json
import os
import struct
import subprocess
import sys
from pathlib import Path

host = Path(__file__).resolve().parent.parent / "native" / "WallpaperSyncHost.exe"
request_path = Path(__file__).resolve().parent.parent / ".host-request.bin"
response_path = Path(__file__).resolve().parent.parent / ".host-response.bin"

def frame(obj):
    data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    return struct.pack("<I", len(data)) + data

request_path.write_bytes(frame({"cmd": "init"}) + frame({"cmd": "shutdown"}))
env = os.environ.copy()
if len(sys.argv) > 1:
    env["WE_SYNC_DEBUG_MEDIA"] = sys.argv[1]

with request_path.open("rb") as source, response_path.open("wb") as sink:
    result = subprocess.run([str(host)], stdin=source, stdout=sink, stderr=subprocess.PIPE, env=env)
print("exit:", result.returncode)
if result.stderr:
    print("stderr:", result.stderr.decode("utf-8", "replace"))

data = response_path.read_bytes()
offset = 0
messages = []
while offset + 4 <= len(data):
    size = struct.unpack_from("<I", data, offset)[0]
    offset += 4
    messages.append(json.loads(data[offset:offset + size].decode("utf-8")))
    offset += size
print(json.dumps(messages, ensure_ascii=False, indent=2))
