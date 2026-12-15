"""Read-only doctor check: the host is built, running, and its page reported ready.

  python scripts/verify/host_ready.py           status file says ready and that process is alive
  python scripts/verify/host_ready.py --built   out/host/avtryon.exe and its bundled UI exist
"""
from __future__ import annotations

import ctypes
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STATUS = ROOT / ".kh" / "tmp" / "host-status.json"
BUILT = [ROOT / "out" / "host" / "avtryon.exe", ROOT / "out" / "host" / "ui" / "index.html"]


def alive(pid: int) -> bool:
    # os.kill(pid, 0) terminates the process on Windows; ask the kernel instead.
    k32 = ctypes.windll.kernel32
    handle = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return False
    code = ctypes.c_ulong()
    ok = k32.GetExitCodeProcess(handle, ctypes.byref(code))
    k32.CloseHandle(handle)
    return bool(ok) and code.value == 259  # STILL_ACTIVE


def main() -> int:
    if "--built" in sys.argv:
        missing = [str(p.relative_to(ROOT)) for p in BUILT if not p.exists()]
        if missing:
            print("missing " + ", ".join(missing) + ": run powershell -File build.ps1")
            return 1
        return 0
    if not STATUS.exists():
        print(f"no {STATUS.relative_to(ROOT)}: start the host with `python scripts/dev/verify.py up`")
        return 1
    status = json.loads(STATUS.read_text(encoding="utf-8"))
    if status.get("state") != "ready":
        print(f"host state {status.get('state')}: {status.get('error')}")
        return 1
    if not alive(int(status["pid"])):
        print(f"host pid {status['pid']} is gone (status from {status.get('at')})")
        return 1
    print(f"ready pid={status['pid']} ui={status.get('ui')} webview2={status.get('webview2')} url={status.get('url')}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
